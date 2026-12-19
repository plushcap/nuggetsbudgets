import path from 'path';
import { config } from '../config.js';
import { getDirname } from './esm-compat.js';

/**
 * The uploads directory, in its one definition: UPLOADS_DIR, else `<backend>/uploads`
 * (/app/uploads in the production image, /app/backend/uploads in the dev compose: what the
 * compose files mount). Attachments are written, served and deleted there, backups archive it
 * and a restore replaces its files, so nothing else works out where it is.
 *
 * Read once, when the process loads this module, so nothing can see it change. A variable set
 * in a `.env` file counts only if the file was loaded before that: db.ts loads it for the
 * server, and a script that doesn't import db.ts imports 'dotenv/config' first.
 */
export const UPLOAD_DIR = path.resolve(config().UPLOADS_DIR || path.join(getDirname(import.meta.url), '../../uploads'));
