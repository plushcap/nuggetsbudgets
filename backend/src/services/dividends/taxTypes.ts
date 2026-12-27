import { sql } from 'kysely';
import { assetType, fundNameKey, isTaxAdvantaged, namesPayer, taxType, transactionType, type TaxType, type TransactionTaxTypeResponse, type TransactionTaxTypeSetInput } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { numericToCents } from '../../utils/money.js';
import { lockTransactionsForReference } from '../transactions/locks.js';
import { notFound } from '../transactions/refusal.js';
import { dividendNameless, invalidSecurityReference, notTaxTypeTransaction } from './dividendErrors.js';
import { dividendText, dividendsIn, investmentAccounts, payingSecurities, type AccountDividends, type DividendAccount, type PayingSecurity } from './found.js';

const logger = createLogger({ service: 'TransactionTaxTypes' });

type DividendFacts = Omit<TransactionTaxTypeResponse, 'tax_type_options'>;
const NONE: DividendFacts = { tax_type: null, tax_type_source: null, tax_type_unsure: false, dividend_pair_uuid: null, dividend_ticker: null, dividend_security_uuid: null };

/** What the dividends found say of each transaction, by id; one with nothing to say is left out. */
function dividendFacts(found: readonly AccountDividends[], securities: ReadonlyMap<number, PayingSecurity>): Map<number, DividendFacts> {
  const answers = new Map<number, DividendFacts>();
  const payerOf = (securityId: number | null) => {
    const security = securityId === null ? undefined : securities.get(securityId);
    return { dividend_ticker: security?.ticker ?? null, dividend_security_uuid: security?.uuid ?? null };
  };
  for (const { transactions, dividends, possible } of found) {
    for (const { transactionId, purchaseId, securityId } of dividends) {
      const transaction = transactions.get(transactionId);
      if (!transaction) continue;
      const purchase = purchaseId === null ? undefined : transactions.get(purchaseId);
      const payer = payerOf(securityId);
      answers.set(transactionId, {
        ...NONE,
        ...payer,
        tax_type: taxType.enum.dividend,
        tax_type_source: transaction.taxType === null ? 'found' : 'manual',
        dividend_pair_uuid: purchase?.uuid ?? null,
      });
      if (purchase) answers.set(purchase.id, { ...NONE, ...payer, dividend_pair_uuid: transaction.uuid });
    }
    for (const { transactionId, securityId } of possible) {
      answers.set(transactionId, { ...NONE, ...payerOf(securityId), tax_type_unsure: true });
    }
  }
  return answers;
}

const { dividend, interest, charitable_gift, property_tax, none } = taxType.enum;
/** Transactions that move money between accounts, or none: nothing a tax return asks about. */
const MOVES: ReadonlySet<string> = new Set([transactionType.enum['starting balance'], transactionType.enum['balance adjustment'], transactionType.enum['savings move'], transactionType.enum.transfer, transactionType.enum.payment]);

/** The tax type each transaction of `ids` has from a person, and the ones it may have. */
async function taxChoices(ids: readonly number[], accounts: readonly DividendAccount[]): Promise<Map<number, { given: TaxType | null; options: TaxType[] }>> {
  const { rows } = await sql<{ id: number; account_id: number; amount: string; type: string; is_part: boolean; is_split: boolean; moved: boolean; given: TaxType | null; account_class: string; account_type: string | null; subtype: string | null; tax_treatment: string | null }>`
    SELECT t.id, t.account_id, COALESCE(whole.amount, t.amount) AS amount, t.type, t.parent_transaction_id IS NOT NULL AS is_part, t.is_split_parent IS TRUE AS is_split,
           (pair.id IS NOT NULL AND pair.account_id <> t.account_id) AS moved, x.tax_type AS given,
           a.type AS account_class, a.account_type, a.subtype, a.tax_treatment
      FROM transactions t
      JOIN accounts a ON a.id = t.account_id
      LEFT JOIN transactions pair ON pair.id = t.transfer_transaction_id
      -- A split goes the way of its whole: one the other way takes from the others.
      LEFT JOIN transactions whole ON whole.id = t.parent_transaction_id
      LEFT JOIN transaction_tax_types x ON x.transaction_id = t.id
     WHERE t.id = ANY (${[...ids]}::int[])
  `.execute(getDb());
  const investment = new Set(accounts.map((account) => account.id));
  const optionsOf = (row: (typeof rows)[number]): TaxType[] => {
    const cents = numericToCents(row.amount);
    const taxable = !isTaxAdvantaged({ type: row.account_class, account_type: row.account_type, subtype: row.subtype, tax_treatment: row.tax_treatment });
    if (row.moved || cents === 0) return [];
    if (investment.has(row.account_id)) {
      const opening = row.type === transactionType.enum['starting balance'] || row.type === transactionType.enum['balance adjustment'];
      return cents < 0 || row.is_part || opening ? [] : taxable ? [dividend, interest, none] : [dividend, none];
    }
    if (row.is_split || MOVES.has(row.type)) return [];
    if (cents < 0) return [charitable_gift, property_tax];
    return row.account_class === assetType.enum.Asset && taxable ? [interest] : [];
  };
  return new Map(rows.map((row) => [row.id, { given: row.given, options: optionsOf(row) }]));
}

/** Whether a mark still means something: a transaction marked as interest, a gift or a tax that is a side of a transfer since is none. */
const stillMarked = (given: TaxType, options: readonly TaxType[]): boolean => given === dividend || given === none || options.includes(given);

/** The tax type fields of the transactions `ids`, by id. */
export async function taxTypesOf(ids: readonly number[], found: readonly AccountDividends[], securities: ReadonlyMap<number, PayingSecurity>): Promise<(id: number) => TransactionTaxTypeResponse> {
  const facts = dividendFacts(found, securities);
  const choices = await taxChoices(ids, found.map(({ account }) => account));
  return (id) => {
    const choice = choices.get(id);
    const given = choice?.given != null && stillMarked(choice.given, choice.options) ? choice.given : null;
    const answer = facts.get(id) ?? NONE;
    return {
      ...answer,
      ...(given !== null && given !== answer.tax_type ? { tax_type: given, tax_type_source: 'manual' as const } : {}),
      tax_type_options: choice?.options ?? [],
    };
  };
}

/** The transactions a list's tax_type filter keeps: those with the type, or `unsure`, those a person is asked about. */
export async function transactionIdsOfTaxType(wanted: string): Promise<number[]> {
  if (wanted !== dividend && wanted !== 'unsure') {
    const rows = await getDb().selectFrom('transaction_tax_types').select('transaction_id').where('tax_type', '=', wanted).execute();
    const ids = rows.map((row) => row.transaction_id);
    const choices = await taxChoices(ids, await investmentAccounts());
    return [...choices].flatMap(([id, { given, options }]) => (given !== null && stillMarked(given, options) ? [id] : []));
  }
  const securities = await payingSecurities();
  const facts = dividendFacts(await dividendsIn(await investmentAccounts(), securities), securities);
  return [...facts].filter(([, answer]) => (wanted === dividend ? answer.tax_type === dividend : answer.tax_type_unsure)).map(([id]) => id);
}

async function taxTypeOf(transactionId: number, accountId: number): Promise<TransactionTaxTypeResponse> {
  const accounts = await investmentAccounts([accountId]);
  const securities = await payingSecurities();
  return (await taxTypesOf([transactionId], await dividendsIn(accounts, securities), securities))(transactionId);
}

/** A person says what the transaction `uuid` is for taxes, or with null takes that back. Answers its fields as they then are. */
export async function setTransactionTaxType(uuid: string, input: TransactionTaxTypeSetInput, userId: number): Promise<TransactionTaxTypeResponse> {
  const [transactionId] = await lockTransactionsForReference((eb) => eb('uuid', '=', uuid));
  if (!transactionId) throw notFound('Transaction not found');
  const transaction = await getDb()
    .selectFrom('transactions as t')
    .select(['t.account_id', dividendText.as('text')])
    .where('t.id', '=', transactionId)
    .executeTakeFirstOrThrow();
  if (input.tax_type === null) {
    await getDb().deleteFrom('transaction_tax_types').where('transaction_id', '=', transactionId).execute();
  } else {
    const options = (await taxChoices([transactionId], await investmentAccounts([transaction.account_id]))).get(transactionId)?.options ?? [];
    if (!options.includes(input.tax_type)) throw notTaxTypeTransaction(options);
    const answer = { tax_type: input.tax_type, user_id: userId };
    await getDb()
      .insertInto('transaction_tax_types')
      .values({ transaction_id: transactionId, ...answer })
      .onConflict((oc) => oc.columns(['tenant_id', 'transaction_id']).doUpdateSet(answer))
      .execute();
    if (input.security_uuid !== undefined) await nameSecurity(transaction.account_id, transaction.text, input.security_uuid, userId);
  }
  logger.info({ transactionId, taxType: input.tax_type }, 'Tax type set on transaction');
  return taxTypeOf(transactionId, transaction.account_id);
}

/** What the transactions a person marked add up to in the year, in cents, for the tax estimate's lines; one with none is left out. One that may no longer have its type, as a side of a transfer, isn't counted. */
export async function markedTaxLines(year: number): Promise<{ interest?: number; charitable_gifts?: number; property_taxes?: number }> {
  const { rows } = await sql<{ id: number; tax_type: TaxType; amount: string }>`
    SELECT t.id, x.tax_type, t.amount
      FROM transaction_tax_types x
      JOIN transactions t ON t.id = x.transaction_id
     WHERE x.tax_type = ANY (${[interest, charitable_gift, property_tax]}::text[])
       AND t.transaction_date BETWEEN ${`${year}-01-01`}::date AND ${`${year}-12-31`}::date
  `.execute(getDb());
  if (rows.length === 0) return {};
  const choices = await taxChoices(rows.map((row) => row.id), await investmentAccounts());
  const lines: { interest?: number; charitable_gifts?: number; property_taxes?: number } = {};
  for (const row of rows) {
    if (!choices.get(row.id)?.options.includes(row.tax_type)) continue;
    const cents = numericToCents(row.amount);
    if (row.tax_type === interest) lines.interest = (lines.interest ?? 0) + cents;
    else {
      const line = row.tax_type === charitable_gift ? 'charitable_gifts' : 'property_taxes';
      lines[line] = (lines[line] ?? 0) - cents;
    }
  }
  return lines;
}

/** After a split of `parentId` that made the splits `made`: they take its tax type, since they count now and not it. An investment account's keeps its own, since its splits take none. */
export async function giveSplitsTaxType(parentId: number, made: readonly number[]): Promise<void> {
  const given = await getDb().selectFrom('transaction_tax_types').select(['tax_type', 'user_id']).where('transaction_id', '=', parentId).executeTakeFirst();
  if (!given) return;
  const choices = await taxChoices([parentId, ...made], await investmentAccounts());
  const takes = (id: number) => choices.get(id)?.options.some((option) => option === given.tax_type) ?? false;
  if (takes(parentId)) return;
  await getDb().deleteFrom('transaction_tax_types').where('transaction_id', '=', parentId).execute();
  const taking = made.filter(takes);
  if (taking.length > 0) await getDb().insertInto('transaction_tax_types').values(taking.map((id) => ({ transaction_id: id, ...given }))).execute();
}

/** Before splits of `parentId` are deleted: the tax type every one of its splits has is its own again, for it or the splits made next. */
export async function takeSplitsTaxType(parentId: number): Promise<void> {
  await sql`
    INSERT INTO transaction_tax_types (transaction_id, tax_type, user_id)
    SELECT ${parentId}, MIN(x.tax_type), MIN(x.user_id)
      FROM transactions t
      LEFT JOIN transaction_tax_types x ON x.transaction_id = t.id
     WHERE t.parent_transaction_id = ${parentId}
    HAVING COUNT(*) = COUNT(x.id) AND MIN(x.tax_type) = MAX(x.tax_type)
    ON CONFLICT (tenant_id, transaction_id) DO NOTHING
  `.execute(getDb());
}

/** Which security `text` is in the account from now on, or with null no longer. */
async function nameSecurity(accountId: number, text: string, securityUuid: string | null, userId: number): Promise<void> {
  const key = fundNameKey(text);
  if (securityUuid === null) {
    await getDb().deleteFrom('dividend_fund_names').where('account_id', '=', accountId).where('name_key', '=', key).execute();
    return;
  }
  if (!namesPayer(text)) throw dividendNameless();
  const security = await getDb().selectFrom('securities').select('id').where('uuid', '=', securityUuid).forKeyShare().executeTakeFirst();
  if (!security) throw invalidSecurityReference();
  await getDb()
    .insertInto('dividend_fund_names')
    .values({ account_id: accountId, name_key: key, security_id: security.id, user_id: userId })
    .onConflict((oc) => oc.columns(['tenant_id', 'account_id', 'name_key']).doUpdateSet({ security_id: security.id, user_id: userId }))
    .execute();
}
