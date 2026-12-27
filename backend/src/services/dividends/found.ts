import { sql, type RawBuilder } from 'kysely';
import { accountGroup, accountType, activityKind, findDividends, hasActivitySources, isTaxAdvantaged, securityType, taxType, type DividendMatches, type DividendSecurity } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { numericToCents } from '../../utils/money.js';
import { daysBetween } from '../../utils/calendarDate.js';
import { activityWordings } from '../activity/wordings.js';

/**
 * The dividends in the ledger's investment accounts: found in their transactions when read
 * (@nuggets/shared dividends.ts), with a person's answers, and the ones entered by hand
 * (dividend_records). Nothing found is stored, so a new rule or a corrected name restates every year.
 */

/** A transaction as the dividends read it. */
export interface DividendTransaction {
  id: number;
  uuid: string;
  account_id: number;
  date: string;
  cents: number;
  text: string;
  /** Whether a person said it is a dividend, by its tax type or else its activity type; null when nobody has. */
  choice: boolean | null;
  /** The tax type a person gave it. */
  taxType: string | null;
}

export interface DividendAccount {
  id: number;
  uuid: string;
  name: string;
  taxable: boolean;
  /** Whether its rows have a source (pre-tax, Roth, …): a retirement account's do. */
  takesSource: boolean;
}

export interface PayingSecurity extends DividendSecurity {
  uuid: string;
  isStock: boolean;
  /** What a person set, in percent; null when nobody has. */
  qualifiedPercent: number | null;
}

/** An account's transactions and what was found among them. */
export interface AccountDividends extends DividendMatches {
  account: DividendAccount;
  transactions: Map<number, DividendTransaction>;
  /** What was found for the account's activity: a tax type says how a payment is taxed, not what it is. */
  whateverTaxed(): DividendMatches;
}

const FUND_TYPES: ReadonlySet<string> = new Set([securityType.enum.etf, securityType.enum.mutual_fund, securityType.enum.money_market]);

/** Whether the account `a` is an investment one: by its type or group, or a dividend entered by hand. */
export const isInvestmentAccount = (a: string): RawBuilder<boolean> => {
  const column = (name: string) => sql.ref(`${a}.${name}`);
  return sql<boolean>`(${column('account_type')} = ${sql.lit(accountType.enum.investment)} OR ${column('account_group')} = ${sql.lit(accountGroup.enum.investments)}
    OR ${column('id')} IN (SELECT account_id FROM dividend_records))`;
};

/** The accounts that may be paid dividends, or those of `ids`: the investment ones, and any with a dividend entered by hand. */
export async function investmentAccounts(ids?: readonly number[]): Promise<DividendAccount[]> {
  if (ids?.length === 0) return [];
  const rows = await getDb()
    .selectFrom('accounts')
    .select(['id', 'uuid', 'name', 'type', 'account_type', 'subtype', 'tax_treatment'])
    .where(isInvestmentAccount('accounts'))
    .$if(ids !== undefined, (query) => query.where('id', 'in', [...(ids ?? [])]))
    .orderBy('name')
    .orderBy('id')
    .execute();
  return rows.map((row) => ({ id: row.id, uuid: row.uuid, name: row.name, taxable: !isTaxAdvantaged(row), takesSource: hasActivitySources(row) }));
}

/** The securities, by id. */
export async function payingSecurities(): Promise<Map<number, PayingSecurity>> {
  const rows = await getDb().selectFrom('securities').select(['id', 'uuid', 'ticker', 'name', 'security_type', 'qualified_dividend_percent']).execute();
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        uuid: row.uuid,
        ticker: row.ticker,
        name: row.name,
        isFund: FUND_TYPES.has(row.security_type),
        isStock: row.security_type === securityType.enum.stock,
        qualifiedPercent: row.qualified_dividend_percent === null ? null : Number(row.qualified_dividend_percent),
      },
    ])
  );
}

/**
 * How much of a security's dividends counts as qualified, in percent: what a person set, else all of
 * a company's stock's and none of a fund's or an unknown payer's, so a guess never lowers the tax.
 */
export const qualifiedPercentOf = (security: PayingSecurity | undefined): number => security?.qualifiedPercent ?? (security?.isStock ? 100 : 0);

export const qualifiedCents = (cents: number, security: PayingSecurity | undefined): number => Math.round((cents * qualifiedPercentOf(security)) / 100);

/** What a transaction (`t`) is called: the bank's own words before an edited description. */
export const dividendText = sql<string>`COALESCE(NULLIF(t.import_description, ''), t.description, '')`;

/** What was found in each of `accounts`. Every year is read: what a fund paid before is what its next payment is compared with. */
export async function dividendsIn(accounts: readonly DividendAccount[], securities: ReadonlyMap<number, PayingSecurity>): Promise<AccountDividends[]> {
  if (accounts.length === 0) return [];
  const ids = accounts.map((account) => account.id);
  // Money moved to or from another account is no dividend.
  const { rows } = await sql<{ id: number; uuid: string; account_id: number; date: string; amount: string; text: string; tax_type: string | null; activity_kind: string | null }>`
    SELECT t.id, t.uuid, t.account_id, t.transaction_date AS date, t.amount,
           ${dividendText} AS text, x.tax_type, act.kind AS activity_kind
      FROM transactions t
      LEFT JOIN transaction_tax_types x ON x.transaction_id = t.id
      LEFT JOIN transaction_activities act ON act.transaction_id = t.id
      LEFT JOIN transactions pair ON pair.id = t.transfer_transaction_id
     WHERE t.account_id = ANY (${ids}::int[])
       AND t.parent_transaction_id IS NULL
       AND t.type NOT IN ('starting balance', 'balance adjustment')
       AND (pair.id IS NULL OR pair.account_id = t.account_id)
  `.execute(getDb());
  const { rows: held } = await sql<{ account_id: number; security_id: number }>`
    SELECT account_id, security_id FROM holding_events WHERE account_id = ANY (${ids}::int[]) AND security_id IS NOT NULL
    UNION
    SELECT account_id, security_id FROM tax_lots WHERE account_id = ANY (${ids}::int[])
  `.execute(getDb());
  const named = await getDb().selectFrom('dividend_fund_names').select(['account_id', 'name_key', 'security_id']).where('account_id', 'in', ids).execute();

  const transactionsOf = new Map(ids.map((id) => [id, new Map<number, DividendTransaction>()]));
  const wordings = await activityWordings(ids);
  const isDividend = (kind: string | null) => (kind === null ? null : kind === activityKind.enum.dividend);
  /** What a person says of the payments they gave another tax type: their activity type. */
  const otherwiseTaxed = new Map<number, boolean | null>();
  for (const { tax_type, activity_kind, amount, ...row } of rows) {
    const cents = numericToCents(amount);
    const kind = activity_kind ?? wordings.of(row.account_id, row.text, cents)?.kind ?? null;
    const choice = tax_type === null ? isDividend(kind) : tax_type === taxType.enum.dividend;
    if (tax_type !== null && !choice) otherwiseTaxed.set(row.id, isDividend(kind));
    transactionsOf.get(row.account_id)?.set(row.id, { ...row, cents, choice, taxType: tax_type });
  }
  return accounts.map((account) => {
    const transactions = transactionsOf.get(account.id) ?? new Map<number, DividendTransaction>();
    const own = named.filter((name) => name.account_id === account.id);
    const inAccount = new Set([...held.filter((one) => one.account_id === account.id), ...own].map((one) => one.security_id));
    const accountSecurities = [...securities.values()].filter((security) => inAccount.has(security.id));
    const names = new Map(own.map((name) => [name.name_key, name.security_id]));
    const all = [...transactions.values()];
    const matches = findDividends(all, accountSecurities, names);
    return {
      account,
      transactions,
      ...matches,
      whateverTaxed: () =>
        all.some((one) => otherwiseTaxed.has(one.id)) ? findDividends(all.map((one) => ({ ...one, choice: otherwiseTaxed.get(one.id) ?? (otherwiseTaxed.has(one.id) ? null : one.choice) })), accountSecurities, names) : matches,
    };
  });
}

/** A dividend as the reports count it. */
export interface PaidDividend {
  account: DividendAccount;
  date: string;
  cents: number;
  qualifiedCents: number;
  reinvested: boolean;
  security: PayingSecurity | undefined;
  transactionUuid: string | null;
}

/** How many days apart a dividend entered by hand and its transaction may be: a weekend and a holiday. */
const SAME_DIVIDEND_DAYS = 5;

/**
 * Every dividend of `found`'s accounts, oldest first. One entered by hand stands for the
 * transaction of its account and amount within a few days, so it isn't counted twice.
 */
export async function paidDividends(found: readonly AccountDividends[], securities: ReadonlyMap<number, PayingSecurity>): Promise<PaidDividend[]> {
  if (found.length === 0) return [];
  const { rows: records } = await sql<{ account_id: number; security_id: number; date: string; amount: string; is_qualified: boolean; is_reinvested: boolean }>`
    SELECT d.account_id, d.security_id, COALESCE(d.pay_date, e.event_date) AS date, d.total_amount AS amount, d.is_qualified, d.is_reinvested
      FROM dividend_records d
      JOIN holding_events e ON e.id = d.event_id
     WHERE d.account_id = ANY (${found.map(({ account }) => account.id)}::int[])
     ORDER BY date, d.id
  `.execute(getDb());
  const paid: PaidDividend[] = [];
  for (const { account, transactions, dividends } of found) {
    const left = dividends.flatMap((dividend) => {
      const transaction = transactions.get(dividend.transactionId);
      return transaction ? [{ dividend, transaction }] : [];
    }).sort((a, b) => (a.transaction.date < b.transaction.date ? -1 : a.transaction.date > b.transaction.date ? 1 : 0));
    for (const record of records) {
      if (record.account_id !== account.id) continue;
      const cents = numericToCents(record.amount);
      const same = left
        .map(({ dividend, transaction }, at) => ({ at, days: Math.abs(daysBetween(transaction.date, record.date)), fits: transaction.cents === cents && (dividend.securityId === null || dividend.securityId === record.security_id), named: dividend.securityId !== null }))
        // The earliest that fits: taking the nearest could leave a later record without its own.
        .filter(({ days, fits }) => fits && days <= SAME_DIVIDEND_DAYS)
        // One that names the security before one that names none.
        .sort((a, b) => Number(b.named) - Number(a.named))[0];
      const [matched] = same ? left.splice(same.at, 1) : [];
      paid.push({
        account,
        date: record.date,
        cents,
        qualifiedCents: record.is_qualified ? cents : 0,
        reinvested: record.is_reinvested,
        security: securities.get(record.security_id),
        transactionUuid: matched?.transaction.uuid ?? null,
      });
    }
    for (const { dividend, transaction } of left) {
      const security = dividend.securityId === null ? undefined : securities.get(dividend.securityId);
      paid.push({
        account,
        date: transaction.date,
        cents: transaction.cents,
        qualifiedCents: qualifiedCents(transaction.cents, security),
        reinvested: dividend.purchaseId !== null,
        security,
        transactionUuid: transaction.uuid,
      });
    }
  }
  return paid.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** The purchases the ledger's dividends, and its funds' other payments, were reinvested in, by id: money that never left the account. */
async function reinvestmentIds(): Promise<number[]> {
  const found = await dividendsIn(await investmentAccounts(), await payingSecurities());
  return found.flatMap(({ dividends, otherPurchases }) => [...otherPurchases, ...dividends.flatMap(({ purchaseId }) => (purchaseId === null ? [] : [purchaseId]))]);
}

/**
 * Leaves the reinvested dividends' purchases out of a money report, as a condition on `t`
 * (transactions): the money never left the account. One that a person filed as spending (a budget
 * item, a category by hand) counts, and so does such a split of one.
 */
export async function notReinvestment(): Promise<RawBuilder<boolean>> {
  return sql<boolean>`(COALESCE(t.parent_transaction_id, t.id) <> ALL (${await reinvestmentIds()}::int[]) OR t.budget_item_id IS NOT NULL
    OR EXISTS (SELECT 1 FROM transaction_categories filed WHERE filed.transaction_id = t.id AND filed.type = 'manual'))`;
}
