import type { TransactionWithSplits } from '@nuggets/shared';
import { useAccountTransactionsQuery } from '../../hooks/queries';
import { centsToAmount, toCents } from '../../utils/currency';

/** The account's balance on either side of one transaction. */
export interface BalanceImpact {
  /** The account's register is still being read. */
  loading: boolean;
  /** The balance before the transaction, or null until it is known. */
  before: number | null;
  /** The balance after it: the register's running balance on its row. */
  after: number | null;
}

/**
 * What a transaction did to its account's balance, from the account's register
 * (GET /api/accounts/:uuid/transactions), whose rows carry the balance after each one. The
 * register is asked for the transaction's own day and amount, which leaves its row and at
 * most a few twins; the balance before it is that row's balance less its amount, in whole
 * cents. Null when the transaction has no account to ask, or the register doesn't list it
 * (nothing is guessed).
 */
export function useBalanceImpact(transaction: TransactionWithSplits | null): BalanceImpact | null {
  const accountUuid = transaction?.account_uuid ?? undefined;
  // The filter takes a plain decimal (parseFloat reads it), compared with the amount's size.
  const size = transaction ? String(centsToAmount(Math.abs(toCents(transaction.amount)))) : '';
  const query = useAccountTransactionsQuery(
    transaction ? accountUuid : undefined,
    transaction
      ? { date_from: transaction.transaction_date, date_to: transaction.transaction_date, amount_min: size, amount_max: size, limit: 200 }
      : {},
  );

  if (!transaction || !accountUuid) return null;
  // While the register is read, and while the query shows the rows of the filter before this
  // one (it keeps the last page up as a placeholder), nothing is known yet.
  if (query.isLoading || query.isPlaceholderData) return { loading: true, before: null, after: null };

  const row = query.data?.transactions.find((listed) => listed.uuid === transaction.uuid);
  if (!row || row.running_account_balance === null || row.running_account_balance === undefined) return null;
  const afterCents = toCents(row.running_account_balance);
  return {
    loading: false,
    before: centsToAmount(afterCents - toCents(row.amount)),
    after: centsToAmount(afterCents),
  };
}
