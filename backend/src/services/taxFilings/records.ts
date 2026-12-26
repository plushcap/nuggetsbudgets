import { sql } from 'kysely';
import { accountType, isTaxAdvantaged, loanKind, loanTermsOf, loanYears, paycheckCountsAs, projectLoan, type TaxForm } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { PER_SHARE, SHARES, numericUnits, shareValueToCents } from '../../utils/decimal.js';
import { numericToCents, toCents } from '../../utils/money.js';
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
}

/** The accounts whose dividends and sales are taxed as they happen. */
async function taxableAccountIds(): Promise<number[]> {
  const accounts = await getDb().selectFrom('accounts').select(['id', 'type', 'account_type', 'subtype', 'tax_treatment']).execute();
  return accounts.filter((account) => !isTaxAdvantaged(account)).map((account) => account.id);
}

async function investmentLines(year: number): Promise<RecordedLines> {
  const accounts = await taxableAccountIds();
  const [from, to] = [`${year}-01-01`, `${year}-12-31`];
  const { rows: dividends } = await sql<{ total: string | null; qualified: string | null }>`
    SELECT sum(d.total_amount) AS total, sum(d.total_amount) FILTER (WHERE d.is_qualified) AS qualified
      FROM dividend_records d
      JOIN holding_events e ON e.id = d.event_id
     WHERE d.account_id = ANY (${accounts}::int[]) AND COALESCE(d.pay_date, e.event_date) BETWEEN ${from}::date AND ${to}::date
  `.execute(getDb());
  // A wash sale's loss counts later, with the shares bought back.
  const { rows: sales } = await sql<{ long: boolean; gain: string }>`
    SELECT c.is_long_term AS long, sum(c.realized_gain_loss + c.disallowed_loss) AS gain
      FROM lot_consumptions c
      JOIN holding_events e ON e.id = c.sell_event_id
     WHERE e.account_id = ANY (${accounts}::int[]) AND e.event_date BETWEEN ${from}::date AND ${to}::date
     GROUP BY c.is_long_term
  `.execute(getDb());
  const lines: RecordedLines = {};
  const paid = dividends[0];
  if (paid?.total != null) {
    lines.dividends = numericToCents(paid.total);
    lines.qualified_dividends = numericToCents(paid.qualified);
  }
  for (const sale of sales) lines[sale.long ? 'long_term_gains' : 'short_term_gains'] = numericToCents(sale.gain);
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
  return { ...(await investmentLines(year)), ...(interest === undefined ? {} : { mortgage_interest: interest }) };
}

/** How long before and after a vest the paystub that pays it is dated; one entered ahead of a vest to come is dated on its day or after. */
const VEST_STUB_DAYS = { before: 7, after: 45 };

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
  const { rows } = await sql<{ person_id: number; person_uuid: string; person_name: string; employer_uuid: string; employer_name: string; security_id: number; vest_date: string; shares: string; price_per_share: string | null }>`
    WITH vests AS (
      SELECT v.id, v.vest_date, v.shares, v.price_per_share, v.paycheck_id, g.person_id, g.employer_id, g.security_id,
             v.vest_date - CASE WHEN v.vest_date > ${today}::date THEN 0 ELSE ${VEST_STUB_DAYS.before}::int END AS stub_from,
             v.vest_date + ${VEST_STUB_DAYS.after}::int AS stub_to
        FROM stock_vests v
        JOIN stock_grants g ON g.id = v.grant_id
       WHERE v.forfeited_on IS NULL
    ), paid AS (
      -- The days whose vests have a paystub: one linked, else the nearest to a stub of vest pay that names none.
      SELECT person_id, employer_id, vest_date FROM vests WHERE paycheck_id IS NOT NULL
      UNION
      SELECT p.person_id, p.employer_id,
             (SELECT v.vest_date FROM vests v
               WHERE v.person_id = p.person_id AND v.employer_id = p.employer_id AND v.paycheck_id IS NULL AND p.pay_date BETWEEN v.stub_from AND v.stub_to
               ORDER BY abs(p.pay_date - v.vest_date), v.vest_date LIMIT 1)
        FROM paychecks p
       WHERE NOT EXISTS (SELECT 1 FROM vests v WHERE v.paycheck_id = p.id)
         AND EXISTS (SELECT 1 FROM paycheck_line_items l JOIN paycheck_categories c ON c.id = l.category_id
                      WHERE l.paycheck_id = p.id AND c.counts_as = ${paycheckCountsAs.enum.stock_vest_pay})
    )
    SELECT h.id AS person_id, h.uuid AS person_uuid, h.name AS person_name, e.uuid AS employer_uuid, e.name AS employer_name,
           v.security_id, v.vest_date, v.shares, v.price_per_share
      FROM vests v
      JOIN household_people h ON h.id = v.person_id
      JOIN employers e ON e.id = v.employer_id
     WHERE v.vest_date BETWEEN ${`${year}-01-01`}::date AND ${`${year}-12-31`}::date
       AND NOT EXISTS (SELECT 1 FROM paid d WHERE d.person_id = v.person_id AND d.employer_id = v.employer_id AND d.vest_date = v.vest_date)
       AND (v.vest_date > ${today}::date
            OR NOT EXISTS (SELECT 1 FROM w2s w WHERE w.person_id = v.person_id AND w.employer_id = v.employer_id AND w.tax_year = ${year}))
     ORDER BY v.vest_date, v.id
  `.execute(getDb());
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

