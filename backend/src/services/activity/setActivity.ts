import { activityWordingKey, type TransactionActivityResponse, type TransactionActivitySetBody } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { centsText, requestCents } from '../../utils/decimal.js';
import { numericToCents } from '../../utils/money.js';
import { dividendText, dividendsIn, investmentAccounts, payingSecurities } from '../dividends/found.js';
import { lockTransactionsForReference } from '../transactions/locks.js';
import { notFound } from '../transactions/refusal.js';
import { activityHasDetails, activityNotTaken, activityWordingEmpty, invalidTypeReference, sourceNotTaken } from './activityErrors.js';
import { activityOf, sourceAccountIds } from './found.js';

const logger = createLogger({ service: 'TransactionActivity' });

/**
 * A person says what the transaction `uuid` is (PUT /api/transactions/:uuid/activity), or with a
 * null kind takes that back. The transaction itself isn't written, so one of a closed month takes it too.
 */
export async function setTransactionActivity(uuid: string, input: TransactionActivitySetBody, userId: number): Promise<TransactionActivityResponse> {
  const [transactionId] = await lockTransactionsForReference((eb) => eb('uuid', '=', uuid));
  if (!transactionId) throw notFound('Transaction not found');
  const transaction = await getDb()
    .selectFrom('transactions as t')
    .select(['t.account_id', 't.amount', 't.parent_transaction_id', dividendText.as('text')])
    .where('t.id', '=', transactionId)
    .executeTakeFirstOrThrow();
  const accounts = await investmentAccounts([transaction.account_id]);
  if (accounts.length === 0 || transaction.parent_transaction_id !== null) throw activityNotTaken();

  const answer = input.kind === null ? null : { kind: input.kind, activity_type_id: await typeIdOf(input.kind, input.type_uuid ?? null), user_id: userId };
  if (answer === null) {
    await getDb().deleteFrom('transaction_activities').where('transaction_id', '=', transactionId).execute();
  } else {
    await getDb()
      .insertInto('transaction_activities')
      .values({ transaction_id: transactionId, ...answer })
      .onConflict((oc) => oc.columns(['tenant_id', 'transaction_id']).doUpdateSet(answer))
      .execute();
  }
  if (input.same_wording) await settleWording(transaction.account_id, transaction.text, numericToCents(transaction.amount), answer, userId);
  if (input.source !== undefined || input.amount !== undefined) await setDetail(transactionId, transaction.account_id, input, userId);
  logger.info({ transactionId, kind: input.kind, sameWording: input.same_wording }, 'Activity type set on transaction');
  return (await activityOf([transactionId], accounts, await dividendsIn(accounts, await payingSecurities())))(transactionId);
}

async function typeIdOf(kind: string, typeUuid: string | null): Promise<number | null> {
  if (typeUuid === null) return null;
  const type = await getDb().selectFrom('investment_activity_types').select('id').where('uuid', '=', typeUuid).where('kind', '=', kind).where('is_built_in', '=', false).forKeyShare().executeTakeFirst();
  if (!type) throw invalidTypeReference();
  return type.id;
}

/** The account's rows with this wording and direction are `answer` from now on, but for one a person set; with null, no longer. */
async function settleWording(accountId: number, text: string, cents: number, answer: { kind: string; activity_type_id: number | null; user_id: number } | null, userId: number): Promise<void> {
  const key = activityWordingKey(text);
  if (key === '' || cents === 0) throw activityWordingEmpty();
  if (answer === null) {
    await getDb().deleteFrom('activity_wordings').where('account_id', '=', accountId).where('wording_key', '=', key).where('money_in', '=', cents > 0).execute();
    return;
  }
  await getDb()
    .insertInto('activity_wordings')
    .values({ account_id: accountId, wording_key: key, money_in: cents > 0, ...answer, user_id: userId })
    .onConflict((oc) => oc.columns(['tenant_id', 'account_id', 'wording_key', 'money_in']).doUpdateSet(answer))
    .execute();
}

/** The one source and counted amount a person may give a row; a row of several imported ones keeps theirs. */
async function setDetail(transactionId: number, accountId: number, { source, amount }: TransactionActivitySetBody, userId: number): Promise<void> {
  const details = await getDb().selectFrom('investment_activity_details').select(['id', 'source', 'investment', 'shares', 'amount', 'external_id']).where('transaction_id', '=', transactionId).orderBy('id').forUpdate().execute();
  if (details.length > 1) throw activityHasDetails();
  if (source && !(await sourceAccountIds([accountId])).has(accountId)) throw sourceNotTaken();
  const before = details[0];
  const values = {
    source: source === undefined ? (before?.source ?? null) : source,
    amount: amount === undefined ? (before?.amount ?? null) : amount === null ? null : centsText(requestCents(amount, 'amount')),
    user_id: userId,
  };
  if (before) {
    const empty = values.source === null && values.amount === null && before.investment === null && before.shares === null && before.external_id === null;
    if (empty) await getDb().deleteFrom('investment_activity_details').where('id', '=', before.id).execute();
    else await getDb().updateTable('investment_activity_details').set(values).where('id', '=', before.id).execute();
  } else if (values.source !== null || values.amount !== null) {
    await getDb().insertInto('investment_activity_details').values({ transaction_id: transactionId, account_id: accountId, ...values }).execute();
  }
}
