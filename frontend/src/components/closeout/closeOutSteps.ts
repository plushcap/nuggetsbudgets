import type { Step } from '../StepList';
import type { EnvelopeReconciliation, ZeroBalanceAccount } from '../../services/api';
import { ledgerMoney } from '../LedgerMoneyFormat';

/** What Close-Out knows of the period, for its steps. */
export interface CloseOutProgress {
  /** Still loading: nothing is known yet. */
  loading: boolean;
  /** The close-out data didn't load. */
  failed: boolean;
  /** How many budget items the period has. */
  itemCount: number;
  /** Its overspent monthly expenses and envelopes, together. */
  overspentCount: number;
  /** The zero-balance accounts audited for the period. */
  zeroBalanceAccounts: readonly Pick<ZeroBalanceAccount, 'is_balanced'>[];
  /** The envelope account against its envelopes; null when there is nothing reconciled. */
  envelope: EnvelopeReconciliation | null;
  /** The reconciliation is missing for a reason (a balance that can't be worked out, a failed load). */
  envelopeUnavailable: boolean;
  /** Whether the ledger has an envelope account at all. */
  hasEnvelopeAccount: boolean;
}

/** One step's check: whether it is finished, and the line under its name. */
interface Check {
  title: string;
  complete: boolean;
  note: string;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * The four steps of closing out a period, each from what the page has loaded: a step is done
 * when its own figures say so, the first one that isn't is the step in hand, and the rest wait.
 * The last step is no action of its own (the app locks nothing): it says whether anything is
 * left to reconcile.
 */
export function closeOutSteps(progress: CloseOutProgress): Step[] {
  const titles = ['Review statement', 'Balance accounts', 'Reconcile envelopes', 'Close period'];
  if (progress.loading || progress.failed) {
    const note = progress.loading ? 'Checking…' : "Didn't load";
    return titles.map((title) => ({ title, status: 'todo', note }));
  }

  const { zeroBalanceAccounts: accounts, envelope } = progress;
  const balanced = accounts.filter((account) => account.is_balanced).length;
  const variance = envelope?.variance ?? null;

  const statement: Check =
    progress.itemCount === 0
      ? { title: 'Review statement', complete: false, note: 'No budget items this period' }
      : progress.overspentCount > 0
        ? { title: 'Review statement', complete: false, note: plural(progress.overspentCount, 'item overspent', 'items overspent') }
        : { title: 'Review statement', complete: true, note: 'Nothing overspent' };

  const balance: Check =
    accounts.length === 0
      ? { title: 'Balance accounts', complete: true, note: 'No zero-balance accounts' }
      : { title: 'Balance accounts', complete: balanced === accounts.length, note: `${balanced} of ${accounts.length} balanced` };

  const reconcile: Check = progress.envelopeUnavailable
    ? { title: 'Reconcile envelopes', complete: false, note: 'Unavailable' }
    : !variance
      ? { title: 'Reconcile envelopes', complete: true, note: progress.hasEnvelopeAccount ? 'Nothing to reconcile' : 'No envelope account' }
      : variance.status === 'balanced'
        ? { title: 'Reconcile envelopes', complete: true, note: 'Balanced' }
        : { title: 'Reconcile envelopes', complete: false, note: `${ledgerMoney(Math.abs(variance.amount))} variance` };

  const checks = [statement, balance, reconcile];
  const left = checks.filter((check) => !check.complete).length;
  checks.push({
    title: 'Close period',
    complete: left === 0,
    note: left === 0 ? 'Nothing left to reconcile' : `${plural(left, 'step', 'steps')} to finish first`,
  });

  let inHand = false;
  return checks.map(({ title, complete, note }): Step => {
    if (complete) return { title, status: 'done', note };
    const status = inHand ? 'todo' : 'current';
    inHand = true;
    return { title, status, note };
  });
}
