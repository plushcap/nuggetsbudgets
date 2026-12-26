import { TAX_TYPES, fundNameKey, taxType, type TransactionTaxTypeResponse, type TransactionTaxTypeSetInput } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { numericToCents } from '../../utils/money.js';
import { lockTransactionsForReference } from '../transactions/locks.js';
import { notFound } from '../transactions/refusal.js';
import { dividendNameless, invalidSecurityReference, notTaxTypeTransaction } from './dividendErrors.js';
import { dividendText, dividendsIn, investmentAccounts, payingSecurities, type DividendAccount } from './found.js';

const logger = createLogger({ service: 'TransactionTaxTypes' });

const NONE: TransactionTaxTypeResponse = { tax_type: null, tax_type_source: null, tax_type_unsure: false, dividend_pair_uuid: null, dividend_ticker: null, dividend_security_uuid: null, takes_tax_type: false };

/** The tax type of each transaction in `accounts`, by transaction id. */
async function taxTypesIn(accounts: readonly DividendAccount[]): Promise<Map<number, TransactionTaxTypeResponse>> {
  const answers = new Map<number, TransactionTaxTypeResponse>();
  if (accounts.length === 0) return answers;
  const securities = await payingSecurities();
  const payerOf = (securityId: number | null) => {
    const security = securityId === null ? undefined : securities.get(securityId);
    return { dividend_ticker: security?.ticker ?? null, dividend_security_uuid: security?.uuid ?? null };
  };
  for (const { transactions, dividends, possible } of await dividendsIn(accounts, securities)) {
    for (const transaction of transactions.values()) {
      const refused = transaction.choice === false;
      answers.set(transaction.id, { ...NONE, takes_tax_type: transaction.cents > 0, ...(refused ? { tax_type: taxType.enum.none, tax_type_source: 'manual' as const } : {}) });
    }
    for (const { transactionId, purchaseId, securityId } of dividends) {
      const transaction = transactions.get(transactionId);
      if (!transaction) continue;
      const purchase = purchaseId === null ? undefined : transactions.get(purchaseId);
      const payer = payerOf(securityId);
      answers.set(transactionId, {
        ...NONE,
        ...payer,
        tax_type: taxType.enum.dividend,
        tax_type_source: transaction.choice === null ? 'found' : 'manual',
        dividend_pair_uuid: purchase?.uuid ?? null,
        takes_tax_type: true,
      });
      if (purchase) answers.set(purchase.id, { ...NONE, ...payer, dividend_pair_uuid: transaction.uuid });
    }
    for (const { transactionId, securityId } of possible) {
      answers.set(transactionId, { ...NONE, ...payerOf(securityId), tax_type_unsure: true, takes_tax_type: true });
    }
  }
  return answers;
}

/** A list's rows, each with its tax type fields. */
export async function withTaxTypes<T extends { id: number }>(rows: readonly T[]): Promise<(T & TransactionTaxTypeResponse)[]> {
  if (rows.length === 0) return [];
  const accounts = await getDb().selectFrom('transactions').select('account_id').distinct().where('id', 'in', rows.map((row) => row.id)).execute();
  const answers = await taxTypesIn(await investmentAccounts(accounts.map((row) => row.account_id)));
  return rows.map((row) => ({ ...row, ...(answers.get(row.id) ?? NONE) }));
}

/** The transactions a list's tax_type filter keeps: those with the type, or `unsure`, those a person is asked about. */
export async function transactionIdsOfTaxType(wanted: string): Promise<number[]> {
  const known = (TAX_TYPES as readonly string[]).includes(wanted);
  if (!known && wanted !== 'unsure') return [];
  const answers = await taxTypesIn(await investmentAccounts());
  return [...answers].filter(([, answer]) => (known ? answer.tax_type === wanted : answer.tax_type_unsure)).map(([id]) => id);
}

/** A person says what the transaction `uuid` is for taxes, or with null takes that back. Answers its fields as they then are. */
export async function setTransactionTaxType(uuid: string, input: TransactionTaxTypeSetInput, userId: number): Promise<TransactionTaxTypeResponse> {
  const [transactionId] = await lockTransactionsForReference((eb) => eb('uuid', '=', uuid));
  if (!transactionId) throw notFound('Transaction not found');
  const transaction = await getDb()
    .selectFrom('transactions as t')
    .select(['t.account_id', 't.amount', 't.parent_transaction_id', dividendText.as('text')])
    .where('t.id', '=', transactionId)
    .executeTakeFirstOrThrow();
  const accounts = await investmentAccounts([transaction.account_id]);
  if (input.tax_type === null) {
    await getDb().deleteFrom('transaction_tax_types').where('transaction_id', '=', transactionId).execute();
  } else {
    if (accounts.length === 0 || transaction.parent_transaction_id !== null || numericToCents(transaction.amount) <= 0) throw notTaxTypeTransaction();
    const answer = { tax_type: input.tax_type, user_id: userId };
    await getDb()
      .insertInto('transaction_tax_types')
      .values({ transaction_id: transactionId, ...answer })
      .onConflict((oc) => oc.columns(['tenant_id', 'transaction_id']).doUpdateSet(answer))
      .execute();
    if (input.security_uuid !== undefined) await nameSecurity(transaction.account_id, transaction.text, input.security_uuid, userId);
  }
  logger.info({ transactionId, taxType: input.tax_type }, 'Tax type set on transaction');
  return (await taxTypesIn(accounts)).get(transactionId) ?? NONE;
}

/** Which security `text` is in the account from now on, or with null no longer. */
async function nameSecurity(accountId: number, text: string, securityUuid: string | null, userId: number): Promise<void> {
  const key = fundNameKey(text);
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
