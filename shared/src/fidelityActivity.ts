import { isFeeKind, suggestActivity, type ActivityKind, type ActivitySource } from './investmentActivity.js';
import type { ActivityImportInput } from './investmentActivityApi.js';
import { isCalendarDay, readDecimal, trimTrailingZeros } from './primitives.js';

/** Reading the transaction history Fidelity NetBenefits exports for a workplace plan, as rows to import. */

type ImportRow = ActivityImportInput['rows'][number];

export interface ActivityFile {
  rows: ImportRow[];
  /** What couldn't be read, by the file's line (the header is line 1). */
  problems: { line: number; message: string }[];
  /** The plans the file has rows of. */
  plans: string[];
}

interface CsvLine {
  line: number;
  /** The line it ends on, after `line` when a quoted cell runs over several. */
  last: number;
  cells: string[];
}

/** The cells of each line of `text` (RFC 4180: a quoted cell may have commas, line breaks and doubled quotes), and the line of a quote that is never closed. */
function csvLines(text: string): { lines: CsvLine[]; unclosed: number | null } {
  const lines: CsvLine[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let started = 1;
  let opened = 1;
  const endCell = () => {
    cells.push(cell.trim());
    cell = '';
  };
  const endLine = (last: number) => {
    endCell();
    if (cells.some((one) => one !== '')) lines.push({ line: started, last, cells });
    cells = [];
  };
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (char === '\n') line += 1;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[at + 1] === '"') {
        cell += '"';
        at += 1;
      } else quoted = false;
    } else if (char === '"' && cell.trim() === '') {
      quoted = true;
      opened = line;
      cell = '';
    } else if (char === ',') endCell();
    else if (char === '\n') {
      endLine(line - 1);
      started = line;
    } else cell += char;
  }
  endLine(line);
  return { lines, unclosed: quoted ? opened : null };
}

const COLUMNS = ['date', 'transaction type', 'investment', 'source', 'shares/units', 'amount'] as const;

const SOURCES: Readonly<Record<string, ActivitySource>> = {
  'PRE-TAX': 'pre_tax',
  PRETAX: 'pre_tax',
  ROTH: 'roth',
  'AFTER-TAX': 'after_tax',
  'ROTH IN-PLAN CONVERSION': 'roth_in_plan_conversion',
  'COMPANY MATCH': 'employer_match',
  'EMPLOYER MATCH': 'employer_match',
  'ROTH COMPANY MATCH': 'roth_employer_match',
  'ROTH EMPLOYER MATCH': 'roth_employer_match',
  ROLLOVER: 'rollover',
  'ROTH ROLLOVER': 'roth_rollover',
  'PROFIT SHARING': 'profit_sharing',
};

const KINDS: Readonly<Record<string, ActivityKind>> = {
  CONTRIBUTION: 'contribution',
  CONTRIBUTIONS: 'contribution',
  TRANSFER: 'transfer',
  TRANSFERS: 'transfer',
  'EXCHANGE IN': 'exchange',
  'EXCHANGE OUT': 'exchange',
  FEE: 'fee',
  FEES: 'fee',
  INTEREST: 'interest',
  DIVIDEND: 'dividend',
  'BALANCE FORWARD': 'opening_balance',
  'REALIZED GAIN/LOSS': 'realized_gain',
  WITHDRAWAL: 'withdrawal',
  WITHDRAWALS: 'withdrawal',
  ROLLOVER: 'rollover',
};

/** '6/5/2022' as '2022-06-05', or null. */
function dayOf(text: string): string | null {
  const [, month, day, year] = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text) ?? [];
  if (!month || !day || !year) return null;
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return isCalendarDay(date) ? date : null;
}

/** '-1,234.50', '$12' or '(12.00)' as the decimal text a NUMERIC(precision, scale) column takes, or null. */
function decimalOf(text: string, scale: number, precision: number): string | null {
  const bracketed = /^\((.*)\)$/.exec(text)?.[1];
  const written = (bracketed ?? text).replace(/[$\s]/g, '');
  // A comma only between thousands: '12,34' is another way to write a number.
  if (written.includes(',') && !/^[-+]?\d{1,3}(,\d{3})+(\.\d*)?$/.test(written)) return null;
  const plain = written.replaceAll(',', '');
  const signed = bracketed === undefined ? plain : `-${plain}`;
  if ('problem' in readDecimal(signed, scale, precision)) return null;
  // The API counts the places written, trailing zeros too.
  const [whole = '', places] = signed.split('.');
  const kept = trimTrailingZeros(places ?? '');
  return kept === '' ? whole : `${whole}.${kept}`;
}

export function parseFidelityActivity(text: string): ActivityFile {
  const { lines, unclosed } = csvLines(text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
  const at = lines.findIndex(({ cells }) => COLUMNS.every((column) => cells.some((cell) => cell.toLowerCase() === column)));
  const header = lines[at]?.cells.map((cell) => cell.toLowerCase());
  if (!header) return { rows: [], plans: [], problems: [{ line: 1, message: `This isn’t a Fidelity transaction history: it needs the columns ${COLUMNS.join(', ')}.` }] };

  const refused = (line: number, message: string): ActivityFile => ({ rows: [], plans: [], problems: [{ line, message }] });
  if (unclosed !== null) return refused(unclosed, `Line ${unclosed} opens a quote that is never closed, so the rows after it can’t be told apart.`);
  const dayFirst = lines.slice(at + 1).find(({ cells }) => {
    const [, first, second] = /^(\d{1,2})\/(\d{1,2})\/\d{4}$/.exec(cells[header.indexOf('date')] ?? '') ?? [];
    return Number(first) > 12 && Number(second) <= 12;
  });
  if (dayFirst) return refused(dayFirst.line, `Line ${dayFirst.line} has its day before its month. Nuggets reads the dates as month/day/year, so it would misread the others.`);

  const problems: ActivityFile['problems'] = [];
  const plans = new Set<string>();
  const rows: ImportRow[] = [];
  /** The days money went into the plan's Roth conversion pot: that day's transfers are the conversion. */
  const conversions = new Set<string>();
  for (const { line, last, cells } of lines.slice(at + 1)) {
    const cellOf = (column: string) => cells[header.indexOf(column)] ?? '';
    const type = cellOf('transaction type');
    const kind = KINDS[type.toUpperCase()];
    const date = dayOf(cellOf('date'));
    const written = { amount: cellOf('amount'), shares: cellOf('shares/units') };
    // The file ends with notes, which have no date and no figures.
    if (!date && !kind && !/\d/.test(written.amount + written.shares)) continue;
    const sourceText = cellOf('source');
    const source = sourceText === '' ? null : SOURCES[sourceText.toUpperCase()];
    const amount = decimalOf(written.amount, 2, 12);
    const shares = decimalOf(written.shares || '0', 6, 18);
    const leftOut = (why: string) => problems.push({ line, message: last > line ? `Lines ${line} to ${last} are left out: ${why}.` : `Line ${line} is left out: ${why}.` });
    // '1,234.50' without quotes reads as 1 and 234.50.
    const cut = /^-?\$?\d{1,3}$/.test(written.amount) && /^\d{3}(\.\d+)?$/.test(cells[header.indexOf('amount') + 1] ?? '');
    if (cut || cells.slice(header.length).some((cell) => cell !== '')) { leftOut('it has more values than the file has columns, as when a number has a comma and no quotes'); continue; }
    if (cells.some((cell) => cell.includes('\n'))) { leftOut('a quote opened in the first runs over the others'); continue; }
    if (!date) { leftOut('its date isn’t month/day/year'); continue; }
    if (!kind) { leftOut(`Nuggets doesn’t know the type “${type}”`); continue; }
    if (source === undefined) { leftOut(`Nuggets doesn’t know the source “${sourceText}”`); continue; }
    if (written.amount === '') { leftOut('it has no amount'); continue; }
    if (amount === null) { leftOut('its amount isn’t a number it can keep'); continue; }
    if (shares === null) { leftOut('its shares aren’t a number it can keep'); continue; }
    const investment = cellOf('investment') || null;
    if (investment && investment.length > 200) { leftOut('its investment’s name is longer than 200 characters'); continue; }
    if (cellOf('plan name')) plans.add(cellOf('plan name'));
    if (kind === 'transfer' && source === 'roth_in_plan_conversion') conversions.add(date);
    const said = cellOf('transaction description');
    rows.push({
      date,
      // A dividend of no money that adds shares is a stock split, as Fidelity writes one.
      kind: kind === 'dividend' && Number(amount) === 0 && Number(shares) !== 0 ? 'stock_split' : kind === 'fee' ? feeKind(said) : kind,
      source,
      investment,
      shares: Number(shares) === 0 ? null : shares,
      amount,
      description: [type, said && said.toUpperCase() !== type.toUpperCase() ? said : null, sourceText || null, investment].filter(Boolean).join(' · ').slice(0, 200),
    });
  }
  return { rows: rows.map((row) => (row.kind === 'transfer' && conversions.has(row.date) ? { ...row, kind: 'roth_conversion' as const } : row)), problems, plans: [...plans] };
}

const feeKind = (text: string): ActivityKind => {
  const kind = suggestActivity({ text, cents: -1, type: 'expense', dividend: null, pairedWithInvestment: null });
  return isFeeKind(kind) ? kind : 'fee';
};
