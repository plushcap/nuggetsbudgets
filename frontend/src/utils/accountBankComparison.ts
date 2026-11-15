import { accountGroup, accountType } from '@nuggets/shared';
import type { Account } from '../services/api';

/** Where an investment account's balance is compared with the broker's: holdings at their latest prices plus cash. */
export const INVESTMENT_RECONCILIATION_PATH = '/investments/reconciliation';

/**
 * Whether the bank's balance for this account is a total Nuggets' own balance can't be set
 * against: an investment account that doesn't rebalance to the imported balance. The broker
 * reports securities plus cash, while the account's balance in Nuggets is its cash alone, so
 * their difference is the holdings' value, not a mismatch. The investments' reconciliation
 * compares the broker's total with holdings plus cash; the account pages show the two figures
 * and draw no "off by" from them. (An account that rebalances to the imported balance holds the
 * broker's total by construction, so there the two do compare.)
 */
export const bankTotalIncludesHoldings = (account: Pick<Account, 'account_type' | 'account_group' | 'import_account_rebalance'>): boolean =>
  (account.account_type === accountType.enum.investment || account.account_group === accountGroup.enum.investments) && !account.import_account_rebalance;
