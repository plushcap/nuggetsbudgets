#!/usr/bin/env node

/**
 * One-time backfill: move on-disk image files into the database: a ledger's
 * images into `stored_images`, profile pictures into `user_profile_images`.
 *
 * Account / goal / merchant / profile images used to be written under uploads/
 * and referenced by a `/uploads/...` path column. This reads each such file and
 * stores its bytes in the DB, then rewrites the column to `/api/images/<uuid>`
 * (served by GET /api/images/:uuid). After this, images ride the DB
 * backup/restore instead of the filesystem.
 *
 * The backend's entrypoint runs it at every start, after the migrations: the server no
 * longer serves the old files under /uploads (it served them to any signed-in user, whatever
 * their ledger), so a row still naming one shows no image until this has moved it. It can
 * also be run by hand, with the old image files present on the box (rsync them over from
 * the previous host first if migrating):
 *
 *   docker exec nuggets_backend node dist/scripts/migrate-images-to-db.js
 *
 * Idempotent: it only touches rows whose column still starts with `/uploads/`, so
 * re-running is safe (already-migrated `/api/images/...` rows are skipped). A file
 * that's missing on disk is logged and left as-is (rerun after restoring it). It reads
 * only the files the old route served (`<kind>-images/<name>.<image extension>` or
 * `user-profiles/…`: a regular file inside the uploads directory, never through a link)
 * and stores each as an upload is stored: its type from its bytes, its metadata stripped
 * (readLegacyImage, utils/legacyImageFile.ts). A file it can't read or that isn't an image
 * is logged and left, and the others still move.
 *
 * Runs as the schema owner (createMigrationPool), which bypasses RLS, so it can
 * read every tenant's rows and set tenant_id explicitly.
 */

import dotenv from 'dotenv';
import * as path from 'path';
import { createMigrationPool } from '../db/migrationPool.js';
import { createLogger } from '../utils/logger.js';
import { config } from '../config.js';
import { secretsInEnvironment } from '../utils/docker-secrets.js';
import { getDirname } from '../utils/esm-compat.js';
import { readLegacyImage } from '../utils/legacyImageFile.js';

dotenv.config();

const logger = createLogger({ service: 'migrate-images-to-db' });

// The uploads directory, as BackupService resolves it: UPLOADS_DIR, else `<backend>/uploads`
// (/app/uploads in the production image, /app/backend/uploads in the dev compose).
const UPLOADS_ROOT = config().UPLOADS_DIR || path.join(getDirname(import.meta.url), '../../uploads');

// The four columns that hold small identity images. `global` = a non-tenant
// (users) table → a profile picture, stored in user_profile_images by user id.
// Table/column names are hardcoded constants here (never user input), so
// interpolating them into SQL is safe.
const TARGETS: Array<{ table: string; column: string; global: boolean }> = [
  { table: 'accounts', column: 'account_image', global: false },
  { table: 'goals', column: 'image_path', global: false },
  { table: 'merchants', column: 'merchant_image', global: false },
  { table: 'users', column: 'profile_image', global: true },
];

async function main(): Promise<void> {
  // As the server does, refuse a secret in the environment in production.
  const refused = secretsInEnvironment();
  if (refused.length > 0) {
    process.stderr.write(`Fix the configuration first:\n${refused.map((p) => `  - ${p}`).join('\n')}\n`);
    process.exit(1);
  }
  const pool = createMigrationPool();

  let migrated = 0;
  let skippedMissing = 0;
  let failed = 0;

  try {
    for (const target of TARGETS) {
      const tenantSelect = target.global ? 'NULL::int AS tenant_id' : 'tenant_id';
      const { rows } = await pool.query(
        `SELECT id, ${target.column} AS val, ${tenantSelect} FROM ${target.table} WHERE ${target.column} LIKE '/uploads/%'`
      );

      if (rows.length === 0) continue;
      logger.info({ table: target.table, column: target.column, candidates: rows.length }, 'Scanning for on-disk images');

      for (const row of rows) {
        const columnValue: string = row.val;
        const where = { table: target.table, id: row.id, columnValue };
        // Never throws: a file that can't be read is counted, and the rest still move.
        const image = readLegacyImage(columnValue, UPLOADS_ROOT);
        if (image.kind === 'missing') {
          logger.warn(where, 'Image file missing on disk; leaving column unchanged (rerun after restoring it)');
          skippedMissing++;
          continue;
        }
        if (image.kind !== 'image') {
          if (image.kind === 'unreadable') logger.warn({ ...where, err: image.error }, 'Image file could not be read; leaving column unchanged');
          else if (image.kind === 'refused') logger.warn({ ...where, reason: image.reason }, 'Not moving this image file; leaving column unchanged');
          else logger.warn(where, 'Not an image path the old uploads route served; leaving column unchanged');
          failed++;
          continue;
        }

        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const inserted = target.global
            ? await client.query(
                `INSERT INTO user_profile_images (user_id, mime_type, byte_size, data)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (user_id) DO UPDATE
                   SET mime_type = EXCLUDED.mime_type, byte_size = EXCLUDED.byte_size, data = EXCLUDED.data, uuid = uuidv7()
                 RETURNING uuid`,
                [row.id, image.mimeType, image.data.length, image.data]
              )
            : await client.query(
                'INSERT INTO stored_images (tenant_id, mime_type, byte_size, data, created_by_user_id) VALUES ($1, $2, $3, $4, NULL) RETURNING uuid',
                [row.tenant_id, image.mimeType, image.data.length, image.data]
              );
          const uuid = inserted.rows[0].uuid;
          // Only while the column still names the file it read (nothing changed it meanwhile).
          const updated = await client.query(
            `UPDATE ${target.table} SET ${target.column} = $1 WHERE id = $2 AND ${target.column} = $3`,
            [`/api/images/${uuid}`, row.id, columnValue]
          );
          if (updated.rowCount !== 1) {
            await client.query('ROLLBACK');
            continue;
          }
          await client.query('COMMIT');
          migrated++;
        } catch (error) {
          await client.query('ROLLBACK');
          logger.error({ err: error, table: target.table, id: row.id }, 'Failed to migrate image');
          failed++;
        } finally {
          client.release();
        }
      }
    }

    if (migrated + skippedMissing + failed > 0) logger.info({ migrated, skippedMissing, failed }, 'Image backfill complete');
  } finally {
    await pool.end();
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    logger.error({ err: error }, 'Image backfill failed');
    process.exit(1);
  });
