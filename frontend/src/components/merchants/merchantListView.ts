import { counted } from '@nuggets/shared';
import type { Merchant } from '../../services/api';

/** A merchant's counts as its card reads them: "26 transactions · 1 rule". */
export const merchantCounts = (merchant: Pick<Merchant, 'transaction_count' | 'rule_count'>): string =>
  `${counted(merchant.transaction_count ?? 0, 'transaction', 'transactions')} · ${counted(merchant.rule_count ?? 0, 'rule', 'rules')}`;
