import { readFileSync, readdirSync } from 'fs';
import path from 'path';
import type { PoolClient } from 'pg';
import { getDirname } from '../utils/esm-compat.js';

const MIGRATIONS = path.join(getDirname(import.meta.url), '../../migrations');

/**
 * Runs, newest first, the DOWN part of every migration newer than `version` (a file's 14-digit
 * prefix), on `client`'s open transaction as the owner: a migration's test then starts from the
 * schema its migration was the newest of, whatever came after it. The caller rolls the
 * transaction back.
 */
export async function rollBackMigrationsAfter(client: PoolClient, version: string): Promise<void> {
  const newer = readdirSync(MIGRATIONS)
    .filter((file) => /^\d{14}_.*\.sql$/.test(file) && file.slice(0, 14) > version)
    .sort()
    .reverse();
  for (const file of newer) {
    const [, down] = readFileSync(path.join(MIGRATIONS, file), 'utf8').split('-- === DOWN ===');
    if (down === undefined) throw new Error(`${file} has no DOWN part`);
    await client.query(down);
  }
}

/**
 * Runs the DOWN part of the one migration `version` names, on `client`'s open transaction: for a
 * test of an older migration whose own DOWN meets what that newer one changed, when the
 * migrations between can't all be rolled back in a transaction (a `nuggets:no-transaction` one).
 */
export async function rollBackMigration(client: PoolClient, version: string): Promise<void> {
  const file = readdirSync(MIGRATIONS).find((name) => name.startsWith(`${version}_`));
  if (!file) throw new Error(`No migration ${version}`);
  const [, down] = readFileSync(path.join(MIGRATIONS, file), 'utf8').split('-- === DOWN ===');
  if (down === undefined) throw new Error(`${file} has no DOWN part`);
  await client.query(down);
}
