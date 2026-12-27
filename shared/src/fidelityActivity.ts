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

/** The cells of each line of `text` (RFC 4180: a quoted cell may have commas, line breaks and doubled quotes), with its line number. */
function csvLines(text: string): { line: number; cells: string[] }[] {
  const lines: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let started = 1;
  const endCell = () => {
    cells.push(cell.trim());
    cell = '';
  };
  const endLine = () => {
    endCell();
    if (cells.some((one) => one !== '')) lines.push({ line: started, cells });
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
      cell = '';
    } else if (char === ',') endCell();
    else if (char === '\n') {
      endLine();
      started = line;
    } else if (char !== '\r') cell += char;
  }
  endLine();
  return lines;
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
  const plain = (bracketed ?? text).replace(/[$,\s]/g, '');
  const signed = bracketed === undefined ? plain : `-${plain}`;
  if ('problem' in readDecimal(signed, scale, precision)) return null;
  // The API counts the places written, trailing zeros too.
  const [whole = '', places] = signed.split('.');
  const kept = trimTrailingZeros(places ?? '');
  return kept === '' ? whole : `${whole}.${kept}`;
}

export function parseFidelityActivity(text: string): ActivityFile {
  const lines = csvLines(text.replace(/^\uFEFF/, ''));
  const at = lines.findIndex(({ cells }) => COLUMNS.every((column) => cells.some((cell) => cell.toLowerCase() === column)));
  const header = lines[at]?.cells.map((cell) => cell.toLowerCase());
  if (!header) return { rows: [], plans: [], problems: [{ line: 1, message: `This isn’t a Fidelity transaction history: it needs the columns ${COLUMNS.join(', ')}.` }] };

  const problems: ActivityFile['problems'] = [];
  const plans = new Set<string>();
  const rows: ImportRow[] = [];
  /** The days money went into the plan's Roth conversion pot: that day's transfers are the conversion. */
  const conversions = new Set<string>();
  for (const { line, cells } of lines.slice(at + 1)) {
    const cellOf = (column: string) => cells[header.indexOf(column)] ?? '';
    const type = cellOf('transaction type');
    const kind = KINDS[type.toUpperCase()];
    const date = dayOf(cellOf('date'));
    // The file ends with notes, which have no date.
    if (!date && !kind) continue;
    const sourceText = cellOf('source');
    const source = sourceText === '' ? null : SOURCES[sourceText.toUpperCase()];
    const amount = decimalOf(cellOf('amount') || '0', 2, 12);
    const shares = decimalOf(cellOf('shares/units') || '0', 6, 18);
    const leftOut = (why: string) => problems.push({ line, message: `Line ${line} is left out: ${why}.` });
    if (!date) { leftOut('its date isn’t month/day/year'); continue; }
    if (!kind) { leftOut(`Nuggets doesn’t know the type “${type}”`); continue; }
    if (source === undefined) { leftOut(`Nuggets doesn’t know the source “${sourceText}”`); continue; }
    if (amount === null) { leftOut('its amount isn’t a number it can keep'); continue; }
    if (shares === null) { leftOut('its shares aren’t a number it can keep'); continue; }
    if (cellOf('plan name')) plans.add(cellOf('plan name'));
    if (kind === 'transfer' && source === 'roth_in_plan_conversion') conversions.add(date);
    const investment = cellOf('investment') || null;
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
