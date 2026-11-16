import { rowsToCsv } from '@nuggets/shared';
import { centsOf } from './currency';
import { saveBlob } from './saveBlob';

/**
 * A report's CSV, written in the browser from the answer the page shows, so the file holds the
 * page's own figures for its current settings: no second query that could come out otherwise.
 * Every cell goes through `@nuggets/shared`'s escapeCsvValue (rowsToCsv), the server exports'
 * writer, which quotes what needs it and puts a `'` before text a spreadsheet would run as a
 * formula (a merchant named `=HYPERLINK(…)`). Amounts are plain and pre-signed ('-42.50'), as
 * the ledger exports write them; a column's name is its key.
 */

/** A column: its name (the header) and what each row puts in it. */
export interface CsvColumn<Row> {
  name: string;
  value: (row: Row) => string | number | null | undefined;
}

/** The rows under the columns' names, each cell escaped. */
export function csvOf<Row>(columns: readonly CsvColumn<Row>[], rows: readonly Row[]): string {
  return rowsToCsv(
    rows.map((row) => Object.fromEntries(columns.map((column) => [column.name, column.value(row)]))),
    columns.map((column) => column.name),
  );
}

/**
 * An amount as a CSV writes it: plain decimal text with two places, pre-signed ('-1234.50'),
 * written from whole cents (no currency or grouping: a spreadsheet reads it as a number);
 * empty for none.
 */
export function csvAmount(value: number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const cents = centsOf(value);
  const size = Math.abs(cents);
  return `${cents < 0 ? '-' : ''}${Math.floor(size / 100)}.${String(size % 100).padStart(2, '0')}`;
}

/** Hand the CSV to the browser to save. */
export function saveCsv(csv: string, fileName: string): void {
  saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), fileName);
}

/** A file name's part from a name: lower case, words joined by hyphens, nothing else ("Work A" → "work-a"). */
export const fileNamePart = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'report';

/**
 * Every row of a paged report, for its CSV: page after page of the largest size the route
 * takes, until the rows it says there are have come (or a page comes back short).
 */
export async function everyPage<Row>(fetchPage: (page: number, limit: number) => Promise<{ rows: readonly Row[]; total: number }>, limit: number): Promise<Row[]> {
  const rows: Row[] = [];
  for (let page = 1; ; page += 1) {
    const answer = await fetchPage(page, limit);
    rows.push(...answer.rows);
    if (answer.rows.length < limit || rows.length >= answer.total) return rows;
  }
}
