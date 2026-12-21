import { Worker } from 'node:worker_threads';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger({ service: 'PdfText' });

/**
 * A PDF's text, page by page: what an agent reads of a document (library.ts, documentContent).
 * A PDF is the uploader's, and a crafted one can take the parser a long time or a lot of memory,
 * so it is parsed in a worker thread of its own, with a memory limit, and stopped after
 * {@link PDF_TEXT_TIMEOUT_MS}: never on the main thread, which answers every request.
 */

/** How long a PDF may take to read. */
export const PDF_TEXT_TIMEOUT_MS = 15_000;

/** The worker: unpdf (pdf.js), loaded from the URL it is given, reading the bytes it is given. */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  try {
    const { extractText, getDocumentProxy } = await import(workerData.unpdf);
    const pdf = await getDocumentProxy(new Uint8Array(workerData.bytes));
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    parentPort.postMessage({ ok: true, pages: totalPages, text: text.map((page, i) => '--- Page ' + (i + 1) + ' ---\\n' + page).join('\\n\\n') });
  } catch (err) {
    parentPort.postMessage({ ok: false });
  }
})();
`;

/** The text of the PDF `bytes`, and its pages; null when it can't be read (damaged, encrypted, too slow). */
export async function pdfText(bytes: Buffer): Promise<{ text: string; pages: number } | null> {
  const unpdf = import.meta.resolve('unpdf');
  // A copy of its own (a Buffer can share a pool with others), handed over rather than cloned.
  const own = new Uint8Array(bytes);
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: { unpdf, bytes: own },
    transferList: [own.buffer],
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  });
  try {
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        logger.warn('A PDF took too long to read; stopped');
        resolve(null);
      }, PDF_TEXT_TIMEOUT_MS);
      worker.once('message', (message: { ok: boolean; pages?: number; text?: string }) => {
        clearTimeout(timer);
        resolve(message.ok && typeof message.text === 'string' ? { text: message.text, pages: message.pages ?? 0 } : null);
      });
      worker.once('error', (err) => {
        clearTimeout(timer);
        logger.warn({ err }, 'A PDF could not be read');
        resolve(null);
      });
      worker.once('exit', () => {
        clearTimeout(timer);
        resolve(null);
      });
    });
  } finally {
    await worker.terminate();
  }
}
