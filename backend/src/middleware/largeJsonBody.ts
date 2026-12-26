import express, { type RequestHandler } from 'express';
import { refuseNulText } from './nulText.js';

/**
 * The JSON bodies larger than the app's 1 MB: a document as base64 (an upload's 5 MB is
 * about 6.7 MB of text), on the library's route or a record's (addDocumentRoutes, routes/documents.ts),
 * and on the MCP endpoint, whose tools send it there.
 * The app's parser leaves these paths alone (app.ts); their routes parse the body with
 * {@link largeJsonBody} after their guards, so nobody who isn't signed in has 8 MB read.
 */
export const LARGE_JSON_LIMIT = '8mb';

/** The paths, as Express routes them: case-insensitively, with or without a trailing slash. */
const LARGE_JSON_PATHS: readonly RegExp[] = [
  /^\/api\/(?:accounts|budget-items|loans|paychecks|stock-grants|stock-vests|tax-filings|transactions|w2s)\/[^/]+\/attachments\/base64\/?$/i,
  /^\/api\/documents\/base64\/?$/i,
  /^\/api\/mcp(?:\/|$)/i,
];

/** Whether the app's 1 MB parser leaves `path`'s body to its route. */
export const takesLargeJsonBody = (path: string): boolean => LARGE_JSON_PATHS.some((pattern) => pattern.test(path));

/** The parser alone: what the MCP endpoint takes, which answers a NUL in JSON-RPC itself (and its tools' calls back are checked as any request). */
export const largeJsonParser: RequestHandler = express.json({ limit: LARGE_JSON_LIMIT });

/** A route's parser, after its guards: JSON of at most 8 MB, and no NUL in its text (as the app checks every other body). */
export const largeJsonBody: RequestHandler[] = [largeJsonParser, refuseNulText];
