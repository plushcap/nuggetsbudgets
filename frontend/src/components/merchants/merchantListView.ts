import type { Merchant } from '../../services/api';

/** "26 transactions", "1 rule": a count with its noun. */
export const counted = (count: number, noun: string): string => `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;

/** A merchant's counts as its card reads them: "26 transactions · 1 rule". */
export const merchantCounts = (merchant: Pick<Merchant, 'transaction_count' | 'rule_count'>): string =>
  `${counted(merchant.transaction_count ?? 0, 'transaction')} · ${counted(merchant.rule_count ?? 0, 'rule')}`;
