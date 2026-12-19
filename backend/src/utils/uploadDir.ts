// Before UPLOADS_DIR is read below, whichever module is imported first: a .env file may set it.
import 'dotenv/config';
import path from 'path';
import { config } from '../config.js';
import { getDirname } from './esm-compat.js';

/**
 * The uploads directory, in its one definition: UPLOADS_DIR, else `<backend>/uploads`
 * (/app/uploads in the production image, /app/backend/uploads in the dev compose: what the
 * compose files mount). Attachments are written, served and deleted there, backups archive it
 * and a restore replaces its files, so nothing else works out where it is. Read once, as this
 * module loads.
 */
export const UPLOAD_DIR = path.resolve(config().UPLOADS_DIR || path.join(getDirname(import.meta.url), '../../uploads'));
