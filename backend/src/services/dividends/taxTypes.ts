import { TAX_TYPES, taxType, type TransactionTaxTypeResponse, type TransactionTaxTypeSetInput } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { numericToCents } from '../../utils/money.js';
import { lockTransactionsForReference } from '../transactions/locks.js';
import { notFound } from '../transactions/refusal.js';
import { dividendNameless, invalidSecurityReference, notTaxTypeTransaction } from './dividendErrors.js';
import { dividendsIn, investmentAccounts, nameKeyOf, payingSecurities } from './found.js';

const logger = createLogger({ service: 'TransactionTaxTypes' });

const NONE: TransactionTaxTypeResponse = { tax_type: null, tax_type_source: null, tax_type_unsure: false, dividend_pair_uuid: null, dividend_ticker: null, takes_tax_type: false };

/** The tax type of each transaction in the investment accounts of `accountIds`, by transaction id; the others have none. */
async function taxTypesIn(accountIds: readonly number[]): Promise<Map<number, TransactionTaxTypeResponse>> {
  const answers = new Map<number, TransactionTaxTypeResponse>();
  const accounts = await investmentAccounts(accountIds);
  if (accounts.length === 0) return answers;
  const securities = await payingSecurities();
  for (const { transactions, dividends, possible } of await dividendsIn(accounts, securities)) {
    for (const transaction of transactions.values()) {
      const refused = transaction.choice === false;
      answers.set(transaction.id, { ...NONE, takes_tax_type: transaction.cents > 0, ...(refused ? { tax_type: taxType.enum.none, tax_type_source: 'manual' as const } : {}) });
    }
    for (const { transactionId, purchaseId, securityId } of dividends) {
      const transaction = transactions.get(transactionId);
      if (!transaction) continue;
      const purchase = purchaseId === null ? undefined : transactions.get(purchaseId);
      const ticker = securityId === null ? null : (securities.get(securityId)?.ticker ?? null);
      answers.set(transactionId, {
        tax_type: taxType.enum.dividend,
        tax_type_source: transaction.choice === null ? 'found' : 'manual',
        tax_type_unsure: false,
        dividend_pair_uuid: purchase?.uuid ?? null,
        dividend_ticker: ticker,
        takes_tax_type: true,
      });
      if (purchase) answers.set(purchase.id, { ...NONE, dividend_pair_uuid: transaction.uuid, dividend_ticker: ticker });
    }
    for (const { transactionId, securityId } of possible) {
      answers.set(transactionId, { ...NONE, tax_type_unsure: true, takes_tax_type: true, dividend_ticker: securityId === null ? null : (securities.get(securityId)?.ticker ?? null) });
    }
  }
  return answers;
}

/** A list's rows, each with its tax type fields. */
export async function withTaxTypes<T extends { id: number }>(rows: readonly T[]): Promise<(T & TransactionTaxTypeResponse)[]> {
  if (rows.length === 0) return [];
  const accounts = await getDb().selectFrom('transactions').select('account_id').distinct().where('id', 'in', rows.map((row) => row.id)).execute();
  const answers = await taxTypesIn(accounts.map((row) => row.account_id));
  return rows.map((row) => ({ ...row, ...(answers.get(row.id) ?? NONE) }));
}

/** The transactions a list's tax_type filter keeps: those with the type, or `unsure`, those a person is asked about. */
export async function transactionIdsOfTaxType(wanted: string): Promise<number[]> {
  const known = (TAX_TYPES as readonly string[]).includes(wanted);
  if (!known && wanted !== 'unsure') return [];
  const answers = await taxTypesIn((await investmentAccounts()).map((account) => account.id));
  return [...answers].filter(([, answer]) => (known ? answer.tax_type === wanted : answer.tax_type_unsure)).map(([id]) => id);
}

/** A person says what the transaction `uuid` is for taxes, or with null takes that back. Answers its fields as they then are. */
export async function setTransactionTaxType(uuid: string, input: TransactionTaxTypeSetInput, userId: number): Promise<TransactionTaxTypeResponse> {
  const [transactionId] = await lockTransactionsForReference((eb) => eb('uuid', '=', uuid));
  if (!transactionId) throw notFound('Transaction not found');
  if (input.tax_type === null) {
    await getDb().deleteFrom('transaction_tax_types').where('transaction_id', '=', transactionId).execute();
  } else {
    const transaction = await getDb()
      .selectFrom('transactions')
      .select(['account_id', 'amount', 'parent_transaction_id', 'description', 'import_description'])
      .where('id', '=', transactionId)
      .executeTakeFirstOrThrow();
    const [account] = await investmentAccounts([transaction.account_id]);
    if (!account || transaction.parent_transaction_id !== null || numericToCents(transaction.amount) <= 0) throw notTaxTypeTransaction();
    await getDb()
      .insertInto('transaction_tax_types')
      .values({ transaction_id: transactionId, tax_type: input.tax_type, user_id: userId })
      .onConflict((oc) => oc.columns(['tenant_id', 'transaction_id']).doUpdateSet({ tax_type: input.tax_type ?? taxType.enum.none, user_id: userId }))
      .execute();
    if (input.security_uuid !== undefined) {
      await nameSecurity(account.id, transaction.import_description || transaction.description || '', input.security_uuid, userId);
    }
  }
  logger.info({ transactionId, taxType: input.tax_type }, 'Tax type set on transaction');
  const [answer = { id: transactionId, ...NONE }] = await withTaxTypes([{ id: transactionId }]);
  const { id: _id, ...fields } = answer;
  return fields;
}

/** Which security `text` is in the account from now on, or with null no longer. */
async function nameSecurity(accountId: number, text: string, securityUuid: string | null, userId: number): Promise<void> {
  const key = nameKeyOf(text);
  if (key === '') throw dividendNameless();
  if (securityUuid === null) {
    await getDb().deleteFrom('dividend_fund_names').where('account_id', '=', accountId).where('name_key', '=', key).execute();
    return;
  }
  const security = await getDb().selectFrom('securities').select('id').where('uuid', '=', securityUuid).forKeyShare().executeTakeFirst();
  if (!security) throw invalidSecurityReference();
  await getDb()
    .insertInto('dividend_fund_names')
    .values({ account_id: accountId, name_key: key, security_id: security.id, user_id: userId })
    .onConflict((oc) => oc.columns(['tenant_id', 'account_id', 'name_key']).doUpdateSet({ security_id: security.id, user_id: userId }))
    .execute();
}
