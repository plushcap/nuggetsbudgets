import { fundNameKey, namesPayer, type DividendHistory, type DividendQuestion, type DividendStatementInput, type DividendYear } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { accountIdByUuid } from '../accounts/AccountQueries.js';
import { statementAccountMissing } from './dividendErrors.js';
import { dividendsIn, investmentAccounts, paidDividends, payingSecurities, qualifiedPercentOf, type AccountDividends, type PaidDividend, type PayingSecurity } from './found.js';

const logger = createLogger({ service: 'DividendYear' });

/** A year's boxes, in cents. */
interface Counted {
  ordinary: number;
  qualified: number;
  gains: number;
}

const boxesOf = ({ ordinary, qualified, gains }: Counted) => ({
  ordinary_dividends: centsToNumber(ordinary),
  qualified_dividends: centsToNumber(qualified),
  capital_gain_distributions: centsToNumber(gains),
});
const sum = (paid: readonly PaidDividend[], of: 'cents' | 'qualifiedCents'): number => paid.reduce((total, one) => total + one[of], 0);
const refOf = (security: PayingSecurity | undefined) => (security ? { uuid: security.uuid, ticker: security.ticker, name: security.name } : null);

async function statementsOf(year: number): Promise<Map<number, Counted>> {
  const rows = await getDb()
    .selectFrom('dividend_statements')
    .select(['account_id', 'ordinary_dividends', 'qualified_dividends', 'capital_gain_distributions'])
    .where('tax_year', '=', year)
    .execute();
  return new Map(
    rows.map((row) => [
      row.account_id,
      { ordinary: numericToCents(row.ordinary_dividends), qualified: numericToCents(row.qualified_dividends), gains: numericToCents(row.capital_gain_distributions) },
    ])
  );
}

async function read(only: 'all' | 'taxable' = 'all') {
  const accounts = (await investmentAccounts()).filter((account) => only === 'all' || account.taxable);
  const securities = await payingSecurities();
  const found = await dividendsIn(accounts, securities);
  return { accounts, securities, found, paid: await paidDividends(found, securities) };
}

/** What the tax estimate counts for the year: each taxable account's 1099-DIV, or else what was found there. Null with neither. */
export async function countedDividends(year: number): Promise<Counted | null> {
  const { accounts, paid } = await read('taxable');
  return countedOf(accounts.map((account) => account.id), inYear(paid, year), await statementsOf(year));
}

const inYear = (paid: readonly PaidDividend[], year: number): PaidDividend[] => paid.filter((one) => one.date.startsWith(`${year}-`));

function countedOf(taxableIds: readonly number[], paid: readonly PaidDividend[], statements: ReadonlyMap<number, Counted>): Counted | null {
  let any = false;
  const counted: Counted = { ordinary: 0, qualified: 0, gains: 0 };
  for (const id of taxableIds) {
    const own = paid.filter((one) => one.account.id === id);
    const statement = statements.get(id);
    if (!statement && own.length === 0) continue;
    any = true;
    counted.ordinary += statement?.ordinary ?? sum(own, 'cents');
    counted.qualified += statement?.qualified ?? sum(own, 'qualifiedCents');
    counted.gains += statement?.gains ?? 0;
  }
  return any ? counted : null;
}

/** What a person is asked about an account's year: each name once, by its largest payment, whose answer settles the smaller ones. */
function questionsOf({ account, transactions, dividends, possible }: AccountDividends, year: number, securities: ReadonlyMap<number, PayingSecurity>): DividendQuestion[] {
  const asked = new Map<string, DividendQuestion>();
  const ask = (kind: DividendQuestion['kind'], transactionId: number, securityId: number | null) => {
    const transaction = transactions.get(transactionId);
    if (!transaction?.date.startsWith(`${year}-`)) return;
    const key = `${kind}|${fundNameKey(transaction.text)}`;
    const before = asked.get(key);
    const count = (before?.count ?? 0) + 1;
    const amount = centsToNumber(transaction.cents);
    if (before && before.amount >= amount) {
      before.count = count;
      return;
    }
    asked.set(key, {
      kind,
      transaction_uuid: transaction.uuid,
      account_uuid: account.uuid,
      account_name: account.name,
      name: transaction.text,
      date: transaction.date,
      amount,
      count,
      security: refOf(securityId === null ? undefined : securities.get(securityId)),
    });
  };
  for (const { transactionId, securityId } of possible) ask('dividend', transactionId, securityId);
  // Text that only says "dividend" names no fund to ask about, whoever said it is one.
  for (const { transactionId, securityId, reason } of dividends) {
    if (securityId === null && reason !== 'text' && namesPayer(transactions.get(transactionId)?.text ?? '')) ask('security', transactionId, null);
  }
  return [...asked.values()];
}

/** GET /api/dividends/:year. */
export async function dividendYear(year: number): Promise<DividendYear> {
  const { accounts, securities, found, paid: everyYear } = await read();
  const paid = inYear(everyYear, year);
  const statements = await statementsOf(year);
  const taxable = accounts.filter((account) => account.taxable);

  const byFund = new Map<number | null, PaidDividend[]>();
  for (const one of paid) {
    if (!one.account.taxable) continue;
    const key = one.security?.id ?? null;
    const list = byFund.get(key);
    if (list) list.push(one);
    else byFund.set(key, [one]);
  }
  return {
    tax_year: year,
    counted: boxesOf(countedOf(taxable.map((account) => account.id), paid, statements) ?? { ordinary: 0, qualified: 0, gains: 0 }),
    accounts: accounts.flatMap((account) => {
      const own = paid.filter((one) => one.account.id === account.id);
      const statement = statements.get(account.id);
      // A taxable one with nothing found is listed: its 1099-DIV may say otherwise.
      if (own.length === 0 && !statement && !account.taxable) return [];
      return [
        {
          uuid: account.uuid,
          name: account.name,
          taxable: account.taxable,
          payments: own.length,
          found: {
            ordinary_dividends: centsToNumber(sum(own, 'cents')),
            qualified_dividends: centsToNumber(sum(own, 'qualifiedCents')),
            reinvested: centsToNumber(sum(own.filter((one) => one.reinvested), 'cents')),
          },
          statement: statement ? boxesOf(statement) : null,
        },
      ];
    }),
    funds: [...byFund]
      .map(([, list]) => ({ security: list[0]?.security, cents: sum(list, 'cents'), qualified: sum(list, 'qualifiedCents') }))
      .sort((a, b) => b.cents - a.cents)
      .map(({ security, cents, qualified }) => ({
        security: refOf(security),
        ordinary_dividends: centsToNumber(cents),
        qualified_dividends: centsToNumber(qualified),
        qualified_percent: security?.qualifiedPercent ?? null,
        counted_percent: qualifiedPercentOf(security),
      })),
    questions: found.flatMap((one) => questionsOf(one, year, securities)).sort((a, b) => b.amount - a.amount),
  };
}

async function statementAccount(uuid: string): Promise<number> {
  const [account] = (await investmentAccounts()).filter((one) => one.uuid === uuid.toLowerCase());
  if (!account) throw statementAccountMissing();
  return account.id;
}

/** An account's 1099-DIV for the year, in place of any it had. */
export async function setDividendStatement(year: number, accountUuid: string, input: DividendStatementInput, userId: number): Promise<DividendYear> {
  const accountId = await statementAccount(accountUuid);
  const boxes = {
    ordinary_dividends: String(input.ordinary_dividends),
    qualified_dividends: String(input.qualified_dividends),
    capital_gain_distributions: String(input.capital_gain_distributions ?? 0),
    user_id: userId,
  };
  await getDb()
    .insertInto('dividend_statements')
    .values({ account_id: accountId, tax_year: year, ...boxes })
    .onConflict((oc) => oc.columns(['tenant_id', 'account_id', 'tax_year']).doUpdateSet(boxes))
    .execute();
  logger.info({ accountId, year }, '1099-DIV recorded');
  return dividendYear(year);
}

/** Takes the account's 1099-DIV for the year off: what was found there counts again. */
export async function deleteDividendStatement(year: number, accountUuid: string): Promise<DividendYear> {
  const accountId = await statementAccount(accountUuid);
  await getDb().deleteFrom('dividend_statements').where('account_id', '=', accountId).where('tax_year', '=', year).execute();
  logger.info({ accountId, year }, '1099-DIV taken off');
  return dividendYear(year);
}

/** GET /api/investments/reports/dividend-history: every payout of the range, newest first, from every account. */
export async function dividendHistory(opts: { startDate?: string; endDate?: string; accountUuid?: string } = {}): Promise<DividendHistory> {
  if (opts.accountUuid) await accountIdByUuid(opts.accountUuid);
  const { paid: every } = await read();
  const paid = every.filter(
    (one) => (!opts.startDate || one.date >= opts.startDate) && (!opts.endDate || one.date <= opts.endDate) && (!opts.accountUuid || one.account.uuid === opts.accountUuid.toLowerCase())
  );
  const [total, qualified] = [sum(paid, 'cents'), sum(paid, 'qualifiedCents')];
  return {
    records: paid.reverse().map((one) => ({
      ticker: one.security?.ticker ?? null,
      account_name: one.account.name,
      pay_date: one.date,
      total_amount: centsToNumber(one.cents),
      qualified_amount: centsToNumber(one.qualifiedCents),
      is_reinvested: one.reinvested,
      transaction_uuid: one.transactionUuid,
    })),
    total: centsToNumber(total),
    qualified: centsToNumber(qualified),
    ordinary: centsToNumber(total - qualified),
  };
}
