import { EXPORT_ROWS_HEADER, exportDateRangeQuery, queryString } from '@nuggets/shared';
import { API_BASE_URL, assertOk, getAuthHeaders } from './base';

export interface ExportParams {
  start_date?: string;
  end_date?: string;
}

/** How far a download has got: rows and bytes received, and the rows the server said it holds. */
export interface ExportProgress {
  /** Whole rows received (the header line not counted). */
  rows: number;
  bytes: number;
  /** The rows the export holds (the X-Export-Rows header), or null when the server didn't say. */
  total: number | null;
}

/**
 * How to take a download: `signal` aborts it (the promise then rejects with an AbortError and no
 * file), and `onProgress` hears each piece as it arrives.
 */
export interface ExportDownloadOptions {
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
}

const LF = 0x0a;
const QUOTE = 0x22;

/**
 * Counts a CSV's rows as its bytes arrive: line breaks outside quotes (a quoted cell may hold
 * one). Both are ASCII, so a UTF-8 character split across two pieces never looks like either.
 * The export writes the header and a newline, then its rows separated, not ended, by newlines.
 */
export function csvRowCounter() {
  let breaks = 0;
  let quoted = false;
  let afterLastBreak = false;
  return {
    /** Add a piece; answers the whole rows received so far. */
    add(chunk: Uint8Array): number {
      for (const byte of chunk) {
        if (byte === QUOTE) quoted = !quoted;
        else if (byte === LF && !quoted) {
          breaks += 1;
          afterLastBreak = false;
          continue;
        }
        afterLastBreak = true;
      }
      return Math.max(0, breaks - 1);
    },
    /** Once the body has ended: every row, the last one (with no newline after it) included. */
    finish(): number {
      return Math.max(0, breaks - 1) + (breaks > 0 && afterLastBreak ? 1 : 0);
    },
  };
}

const abortError = (): DOMException => new DOMException('The export was cancelled.', 'AbortError');

/**
 * Read a CSV download's answer into a file. A refusal rejects as the shared helpers do
 * (assertOk). With `onProgress`, the body is read piece by piece and counted; a body that
 * breaks off (the server cuts the connection when it fails part-way) or a cancel rejects, so
 * a cut-short file is never handed back as if whole.
 */
export async function readCsvDownload(response: Response, options: ExportDownloadOptions = {}): Promise<Blob> {
  const { signal, onProgress } = options;
  await assertOk(response);
  if (!onProgress || !response.body) {
    const blob = await response.blob();
    if (signal?.aborted) throw abortError();
    return blob;
  }
  const announced = Number(response.headers.get(EXPORT_ROWS_HEADER));
  const total = response.headers.has(EXPORT_ROWS_HEADER) && Number.isSafeInteger(announced) && announced >= 0 ? announced : null;
  const reader = response.body.getReader();
  const counter = csvRowCounter();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  onProgress({ rows: 0, bytes, total });
  try {
    for (;;) {
      // Rejects when the connection breaks, or (with `signal` given to fetch) on a cancel.
      const { done, value } = await reader.read();
      if (signal?.aborted) throw abortError();
      if (done) break;
      chunks.push(value);
      bytes += value.byteLength;
      onProgress({ rows: counter.add(value), bytes, total });
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  }
  onProgress({ rows: counter.finish(), bytes, total });
  return new Blob(chunks, { type: response.headers.get('content-type') ?? 'text/csv' });
}

// The range's query string comes from the export routes' own query schema. The options'
// signal goes to fetch, so a cancel stops the request itself.

export const exportTransactions = async (params?: ExportParams, options?: ExportDownloadOptions): Promise<Blob> =>
  readCsvDownload(
    await fetch(
      `${API_BASE_URL}/export/transactions${queryString(exportDateRangeQuery, { start_date: params?.start_date, end_date: params?.end_date })}`,
      { method: 'GET', headers: getAuthHeaders(), signal: options?.signal ?? null }
    ),
    options
  );

export const exportAccountTransactions = async (accountUuid: string, params?: ExportParams, options?: ExportDownloadOptions): Promise<Blob> =>
  readCsvDownload(
    await fetch(
      `${API_BASE_URL}/export/account-transactions/${accountUuid}${queryString(exportDateRangeQuery, { start_date: params?.start_date, end_date: params?.end_date })}`,
      { method: 'GET', headers: getAuthHeaders(), signal: options?.signal ?? null }
    ),
    options
  );

export const exportBudgetItems = async (options?: ExportDownloadOptions): Promise<Blob> =>
  readCsvDownload(await fetch(`${API_BASE_URL}/export/budget-items`, { method: 'GET', headers: getAuthHeaders(), signal: options?.signal ?? null }), options);

/** Every savings goal (archived ones too), with its target and the accounts it counts. */
export const exportGoals = async (options?: ExportDownloadOptions): Promise<Blob> =>
  readCsvDownload(await fetch(`${API_BASE_URL}/export/goals`, { method: 'GET', headers: getAuthHeaders(), signal: options?.signal ?? null }), options);

/** Every loan (archived ones too), with its terms and what is owed today. */
export const exportLoans = async (options?: ExportDownloadOptions): Promise<Blob> =>
  readCsvDownload(await fetch(`${API_BASE_URL}/export/loans`, { method: 'GET', headers: getAuthHeaders(), signal: options?.signal ?? null }), options);

export const exportAccounts = async (options?: ExportDownloadOptions): Promise<Blob> =>
  readCsvDownload(await fetch(`${API_BASE_URL}/export/accounts`, { method: 'GET', headers: getAuthHeaders(), signal: options?.signal ?? null }), options);

export const exportMerchants = async (options?: ExportDownloadOptions): Promise<Blob> =>
  readCsvDownload(await fetch(`${API_BASE_URL}/export/merchants`, { method: 'GET', headers: getAuthHeaders(), signal: options?.signal ?? null }), options);
