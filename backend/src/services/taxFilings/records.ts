import { sql } from 'kysely';
import { accountType, isTaxAdvantaged, loanKind, loanTermsOf, loanYears, paycheckCountsAs, projectLoan, type TaxForm } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { addDays } from '../../utils/calendarDate.js';
import { PER_SHARE, SHARES, numericUnits, shareValueToCents } from '../../utils/decimal.js';
import { numericToCents, toCents } from '../../utils/money.js';
import { countedDividends } from '../dividends/dividendYear.js';
import { markedTaxLines } from '../dividends/taxTypes.js';
import { LoanService } from '../loans/LoanService.js';
import { stockPricesOf } from '../stockGrants/stockPrices.js';

/**
 * What the ledger's own records say of a tax year, besides pay (pay.ts): dividends and sales in
 * taxable accounts, mortgage interest, the vests its pay doesn't have, and the accounts that send a form.
 */

/** The estimate's lines the investment records and the loans have a figure for, in cents; one with none is left out. */
export interface RecordedLines {
  dividends?: number;
  qualified_dividends?: number;
  short_term_gains?: number;
  long_term_gains?: number;
  mortgage_interest?: number;
  /** What a person marked with a tax type. */
  interest?: number;
  charitable_gifts?: number;
  property_taxes?: number;
}

/** The accounts whose dividends and sales are taxed as they happen. */
async function taxableAccountIds(): Promise<number[]> {
  const accounts = await getDb().selectFrom('accounts').select(['id', 'type', 'account_type', 'subtype', 'tax_treatment']).execute();
  return accounts.filter((account) => !isTaxAdvantaged(account)).map((account) => account.id);
}

async function investmentLines(year: number): Promise<RecordedLines> {
  const accounts = await taxableAccountIds();
  const [from, to] = [`${year}-01-01`, `${year}-12-31`];
  // A wash sale's loss counts later, with the shares bought back.
  const { rows: sales } = await sql<{ long: boolean; gain: string }>`
    SELECT c.is_long_term AS long, sum(c.realized_gain_loss + c.disallowed_loss) AS gain
      FROM lot_consumptions c
      JOIN holding_events e ON e.id = c.sell_event_id
     WHERE e.account_id = ANY (${accounts}::int[]) AND e.event_date BETWEEN ${from}::date AND ${to}::date
     GROUP BY c.is_long_term
  `.execute(getDb());
  const lines: RecordedLines = {};
  for (const sale of sales) lines[sale.long ? 'long_term_gains' : 'short_term_gains'] = numericToCents(sale.gain);
  const paid = await countedDividends(year);
  if (paid) {
    lines.dividends = paid.ordinary;
    lines.qualified_dividends = paid.qualified;
    // A fund's capital gain distributions are long-term gains, however long it was held.
    if (paid.gains !== 0) lines.long_term_gains = (lines.long_term_gains ?? 0) + paid.gains;
  }
  return lines;
}

/** The most payments of a mortgage read back: ten years of them, two a month. */
const MORTGAGE_PAYMENTS = 240;

/** The interest paid on the household's mortgages in the year, and in one not over, the rest of its payments' too. */
async function mortgageInterest(year: number, today: string): Promise<number | undefined> {
  const loans = new LoanService();
  const mortgages = (await loans.list()).loans.filter((loan) => loan.kind === loanKind.enum.mortgage);
  let interest: number | undefined;
  for (const loan of mortgages) {
    const paid = (await loans.payments(loan.uuid, MORTGAGE_PAYMENTS)).payments.filter((payment) => payment.date.startsWith(`${year}-`) && payment.interest !== null);
    const terms = year >= Number(today.slice(0, 4)) && !loan.paid_off ? loanTermsOf(loan, today) : null;
    const toCome = terms ? loanYears(projectLoan(terms).months).find((one) => one.year === String(year)) : undefined;
    if (paid.length === 0 && !toCome) continue;
    interest = (interest ?? 0) + paid.reduce((sum, payment) => sum + (toCents(payment.interest) ?? 0), 0) + (toCome?.interestCents ?? 0);
  }
  return interest;
}

export async function recordedLines(year: number, today: string): Promise<RecordedLines> {
  const interest = await mortgageInterest(year, today);
  return { ...(await investmentLines(year)), ...(await markedTaxLines(year)), ...(interest === undefined ? {} : { mortgage_interest: interest }) };
}

/** How long before and after a vest the paystub that pays it is dated. */
const VEST_STUB_DAYS = { before: 7, after: 45 };
/** Vests this close together may be paid by one paystub. */
const SAME_STUB_DAYS = 7;

/** A vest day of one job, and the days its paystubs of vest pay that name no vest are dated. */
interface JobVests {
  vestDays: ReadonlySet<string>;
  /** Those with a vest that names its paystub. */
  linkedDays: ReadonlySet<string>;
  stubDays: readonly string[];
  today: string;
}

/**
 * The vest days of a job that a paystub on file pays: those linked to one, and for each other stub of
 * vest pay the latest day before it no stub has yet, with any just before that; with none, one that
 * has happened just after it.
 */
export function paidVestDays({ vestDays, linkedDays, stubDays, today }: JobVests): Set<string> {
  const days = [...vestDays].sort();
  const paid = new Set(linkedDays);
  for (const stub of [...stubDays].sort()) {
    const open = days.filter((day) => !paid.has(day) && day >= addDays(stub, -VEST_STUB_DAYS.after));
    const latest = open.filter((day) => day <= stub).pop();
    const after = open.find((day) => day > stub && day <= today && day <= addDays(stub, VEST_STUB_DAYS.before));
    const pays = latest === undefined ? open.filter((day) => day === after) : open.filter((day) => day <= latest && day >= addDays(latest, -SAME_STUB_DAYS));
    for (const day of pays) paid.add(day);
  }
  return paid;
}

/**
 * A year's vest that its pay on file doesn't have: one still to come, or one that has happened, with no
 * paystub (nor, once it has, a W-2) in yet. At its own price once recorded, else at the lower of the stock's latest
 * price and its year's median; no value without a price.
 */
export interface VestOutsidePay {
  person: { id: number; uuid: string; name: string };
  employer: { uuid: string; name: string };
  happened: boolean;
  cents: number | null;
}

export async function vestsOutsidePay(year: number, today: string): Promise<VestOutsidePay[]> {
  // Every year's: a vest in December may be paid in January.
  const { rows: all } = await sql<{ person_id: number; person_uuid: string; person_name: string; employer_id: number; employer_uuid: string; employer_name: string; security_id: number; vest_date: string; shares: string; price_per_share: string | null; linked: boolean; has_w2: boolean }>`
    SELECT h.id AS person_id, h.uuid AS person_uuid, h.name AS person_name, e.id AS employer_id, e.uuid AS employer_uuid, e.name AS employer_name,
           g.security_id, v.vest_date, v.shares, v.price_per_share, v.paycheck_id IS NOT NULL AS linked,
           EXISTS (SELECT 1 FROM w2s w WHERE w.person_id = g.person_id AND w.employer_id = g.employer_id AND w.tax_year = ${year}) AS has_w2
      FROM stock_vests v
      JOIN stock_grants g ON g.id = v.grant_id
      JOIN household_people h ON h.id = g.person_id
      JOIN employers e ON e.id = g.employer_id
     WHERE v.forfeited_on IS NULL
     ORDER BY v.vest_date, v.id
  `.execute(getDb());
  const inYear = all.filter((row) => row.vest_date.startsWith(`${year}-`) && !(row.has_w2 && row.vest_date <= today));
  if (inYear.length === 0) return [];
  const { rows: stubs } = await sql<{ person_id: number; employer_id: number; pay_date: string }>`
    SELECT p.person_id, p.employer_id, p.pay_date
      FROM paychecks p
     WHERE NOT EXISTS (SELECT 1 FROM stock_vests v WHERE v.paycheck_id = p.id)
       AND EXISTS (SELECT 1 FROM paycheck_line_items l JOIN paycheck_categories c ON c.id = l.category_id
                    WHERE l.paycheck_id = p.id AND c.counts_as = ${paycheckCountsAs.enum.stock_vest_pay})
  `.execute(getDb());
  const jobOf = (row: { person_id: number; employer_id: number }) => `${row.person_id}:${row.employer_id}`;
  const paid = new Map(
    [...new Set(inYear.map(jobOf))].map((job) => {
      const vests = all.filter((row) => jobOf(row) === job);
      const linked = vests.filter((row) => row.linked);
      return [job, paidVestDays({ vestDays: new Set(vests.map((row) => row.vest_date)), linkedDays: new Set(linked.map((row) => row.vest_date)), stubDays: stubs.filter((row) => jobOf(row) === job).map((row) => row.pay_date), today })];
    }),
  );
  const rows = inYear.filter((row) => !paid.get(jobOf(row))?.has(row.vest_date));
  const prices = await stockPricesOf([...new Set(rows.map((row) => row.security_id))], today);
  return rows.map((row) => {
    const price = prices.get(row.security_id);
    const share = row.price_per_share ?? (price ? Math.min(price.latest, price.median) : null);
    return {
      person: { id: row.person_id, uuid: row.person_uuid, name: row.person_name },
      employer: { uuid: row.employer_uuid, name: row.employer_name },
      happened: row.vest_date <= today,
      cents: share === null ? null : Number(shareValueToCents(numericUnits(row.shares, SHARES.scale) * numericUnits(share, PER_SHARE.scale))),
    };
  });
}

/** An account that sends a form for a year. */
export interface FormSender {
  tax_year: number;
  form: TaxForm;
  account: { id: number; uuid: string; name: string };
}

/**
 * The forms the ledger's accounts send for `years`: interest from savings, dividends and sales from
 * taxable investments, interest paid from a mortgage; each only for a year the account was used in.
 */
export async function formSenders(years: readonly number[]): Promise<FormSender[]> {
  if (years.length === 0) return [];
  const { rows } = await sql<{ tax_year: number; id: number; uuid: string; name: string; type: string; account_type: string; subtype: string | null; tax_treatment: string | null; sold: boolean }>`
    SELECT y.tax_year, a.id, a.uuid, a.name, a.type, a.account_type, a.subtype, a.tax_treatment,
           EXISTS (SELECT 1 FROM holding_events e WHERE e.account_id = a.id AND e.event_type = 'sell'
                      AND e.event_date BETWEEN make_date(y.tax_year, 1, 1) AND make_date(y.tax_year, 12, 31)) AS sold
      FROM unnest(${[...years]}::int[]) AS y (tax_year)
      CROSS JOIN accounts a
     WHERE a.account_type IN ('savings', 'investment', 'mortgage')
       AND (EXISTS (SELECT 1 FROM transactions t WHERE t.account_id = a.id AND t.transaction_date BETWEEN make_date(y.tax_year, 1, 1) AND make_date(y.tax_year, 12, 31))
         OR EXISTS (SELECT 1 FROM holding_events e WHERE e.account_id = a.id AND e.event_date BETWEEN make_date(y.tax_year, 1, 1) AND make_date(y.tax_year, 12, 31)))
     ORDER BY y.tax_year, a.account_type, a.name, a.id
  `.execute(getDb());
  return rows.flatMap((row) => {
    if (isTaxAdvantaged(row)) return [];
    const forms: TaxForm[] = row.account_type === accountType.enum.mortgage ? ['1098'] : row.account_type === accountType.enum.savings ? ['1099-INT'] : row.sold ? ['1099-DIV', '1099-B'] : ['1099-DIV'];
    return forms.map((form) => ({ tax_year: row.tax_year, form, account: { id: row.id, uuid: row.uuid, name: row.name } }));
  });
}

/** Words a tax office's transactions have: the IRS's payment and refund codes, and the states' departments. */
const TAX_OFFICE = String.raw`\m(irs|usataxpymt|internal revenue|franchise tax|tax ref|tax refund|tax pmt|tax payment|tax pymt|treas 310|taxation)\M|\m(dept|department|dep) (of )?(rev|revenue|tax)|\m[a-z]{0,2}dor\M`;

/** The transactions a filing's payments and refunds may be: a tax office's, from the year's start to the end of the next, no filing's yet. */
export async function paymentCandidates(year: number, limit: number) {
  const { rows } = await sql<{ uuid: string; transaction_date: string; amount: string; name: string | null; account_name: string }>`
    SELECT t.uuid, t.transaction_date, t.amount, COALESCE(m.name, t.description) AS name, a.name AS account_name
      FROM transactions t
      JOIN accounts a ON a.id = t.account_id
      LEFT JOIN merchants m ON m.id = t.merchant_id
     WHERE t.transaction_date BETWEEN ${`${year}-01-01`}::date AND ${`${year + 1}-12-31`}::date
       AND t.parent_transaction_id IS NULL
       AND concat_ws(' ', m.name, t.description, t.import_payee) ~* ${TAX_OFFICE}
       AND NOT EXISTS (SELECT 1 FROM tax_payments p WHERE p.transaction_id = t.id)
     ORDER BY t.transaction_date DESC, t.id DESC
     LIMIT ${limit}
  `.execute(getDb());
  return rows;
}

