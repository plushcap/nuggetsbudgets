import { useMemo } from 'react';
import { useAccountsQuery } from './queries';

/**
 * Each account's stored number by its uuid, hidden and closed accounts too: for a page that
 * names accounts from an answer that doesn't carry their numbers (a transaction's page).
 */
export function useAccountNumbers(): ReadonlyMap<string, string | null> {
  const { data } = useAccountsQuery(true, { closed: true, meta: { suppressErrorToast: true } });
  return useMemo(() => new Map((data ?? []).map((account) => [account.uuid, account.account_number])), [data]);
}
