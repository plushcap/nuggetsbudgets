import { describe, it, expect, vi, afterEach } from 'vitest';
import { csvRowCounter, exportTransactions, readCsvDownload, type ExportProgress } from '../export';

/**
 * A CSV export read as it streams: its rows counted as they arrive (a quoted cell may hold a
 * line break), the total the server names, and a body that breaks off or a cancel rejecting,
 * never resolving with a file cut short.
 */

const encoder = new TextEncoder();

/** A response whose body is `pieces`, then (with `breakOff`) an error in place of its end. */
function streamed(pieces: string[], { headers = {}, breakOff }: { headers?: Record<string, string>; breakOff?: Error } = {}): Response {
  let next = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const piece = pieces[next++];
      if (piece !== undefined) controller.enqueue(encoder.encode(piece));
      else if (breakOff) controller.error(breakOff);
      else controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/csv', ...headers } });
}

describe('csvRowCounter', () => {
  const count = (pieces: string[]) => {
    const counter = csvRowCounter();
    const along = pieces.map((piece) => counter.add(encoder.encode(piece)));
    return { along, total: counter.finish() };
  };

  it('counts rows separated by newlines after the header, the last with none after it', () => {
    expect(count(['uuid,amount\n', 'a,1\nb,2\nc,3'])).toEqual({ along: [0, 2], total: 3 });
  });

  it('counts an export with no rows as none', () => {
    expect(count(['uuid,amount\n'])).toEqual({ along: [0], total: 0 });
    expect(count([])).toEqual({ along: [], total: 0 });
  });

  it('leaves out a line break inside a quoted cell, a doubled quote included, split across pieces', () => {
    const csv = 'uuid,notes\na,"two\nlines"\nb,"say ""hi""\nthere"\nc,plain';
    expect(count([csv]).total).toBe(3);
    // Split at every byte: the count is the same.
    expect(count(csv.split('')).total).toBe(3);
  });

  it('counts a UTF-8 character split across two pieces as one', () => {
    const bytes = encoder.encode('h\nCafé ☕\nnext');
    const counter = csvRowCounter();
    for (const byte of bytes) counter.add(Uint8Array.of(byte));
    expect(counter.finish()).toBe(2);
  });
});

describe('readCsvDownload', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reports the rows and bytes as they arrive, with the total the server names, and resolves with the whole file', async () => {
    const seen: ExportProgress[] = [];
    const pieces = ['uuid,amount\n', 'a,1\nb,2\n', 'c,"3\n"'];
    const blob = await readCsvDownload(streamed(pieces, { headers: { 'X-Export-Rows': '3' } }), { onProgress: (p) => seen.push(p) });
    expect(await blob.text()).toBe(pieces.join(''));
    expect(blob.type).toBe('text/csv');
    expect(seen).toEqual([
      { rows: 0, bytes: 0, total: 3 },
      { rows: 0, bytes: 12, total: 3 },
      { rows: 2, bytes: 20, total: 3 },
      { rows: 2, bytes: 26, total: 3 },
      { rows: 3, bytes: 26, total: 3 },
    ]);
  });

  it('names no total when the header is missing or not a count', async () => {
    for (const headers of [{}, { 'X-Export-Rows': 'lots' }, { 'X-Export-Rows': '-1' }] as Record<string, string>[]) {
      const seen: ExportProgress[] = [];
      await readCsvDownload(streamed(['h\nr'], { headers }), { onProgress: (p) => seen.push(p) });
      expect(seen.every((p) => p.total === null)).toBe(true);
    }
  });

  it('rejects, with no file, when the body breaks off part-way', async () => {
    const seen: ExportProgress[] = [];
    const response = streamed(['uuid,amount\n', 'a,1\nb,'], { headers: { 'X-Export-Rows': '5' }, breakOff: new TypeError('network error') });
    await expect(readCsvDownload(response, { onProgress: (p) => seen.push(p) })).rejects.toThrow('network error');
    // It got some of the way, and never reported the end.
    expect(seen[seen.length - 1]).toEqual({ rows: 1, bytes: 18, total: 5 });
  });

  it('rejects with an AbortError, with no file, when cancelled while it streams', async () => {
    const controller = new AbortController();
    const response = streamed(['uuid\n', 'a\n', 'b\n', 'c']);
    const reading = readCsvDownload(response, {
      signal: controller.signal,
      onProgress: (p) => {
        if (p.rows === 1) controller.abort();
      },
    });
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects with an AbortError when cancelled after the last piece arrived', async () => {
    const controller = new AbortController();
    const response = new Response('uuid\na', { status: 200 });
    controller.abort();
    await expect(readCsvDownload(response, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it("rejects a refusal with the server's reason", async () => {
    const response = new Response(JSON.stringify({ error: 'Account not found', code: 'NOT_FOUND', requestId: 'req-1' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
    await expect(readCsvDownload(response, { onProgress: () => undefined })).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('passes the signal to fetch, so a cancel stops the request itself', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal?.aborted).toBe(false);
      return streamed(['uuid\n', 'a']);
    });
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    const blob = await exportTransactions({ start_date: '2026-01-01' }, { signal: controller.signal, onProgress: () => undefined });
    expect(await blob.text()).toBe('uuid\na');
    expect(fetchMock).toHaveBeenCalledWith('/api/export/transactions?start_date=2026-01-01', expect.objectContaining({ method: 'GET', signal: controller.signal }));
  });
});
