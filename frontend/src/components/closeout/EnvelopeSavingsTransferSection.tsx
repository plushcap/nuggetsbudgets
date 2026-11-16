import { Link as RouterLink } from 'react-router-dom';
import { Button, Flex, Link, Text } from '@radix-ui/themes';
import { centsOf, centsToAmount } from '../../utils/currency';
import type { BudgetPeriodItem } from '../../services/api/types';
import { useEnvelopeTransfersQuery } from '../../hooks/queries';
import PageLoader from '../PageLoader';
import InfoPopover from '../InfoPopover';
import SectionCard from '../SectionCard';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import type { TextTone } from '../displayTones';
import { errorCode } from '../../utils/errors';
import type { SavedSavingsTransfer } from './savedStatement';

/** How far, either way, what was transferred may be from what was expected and still be balanced. */
const TOLERANCE_CENTS = 50;

interface EnvelopeSavingsTransferSectionProps {
  budgetPeriodItems: BudgetPeriodItem[];
  periodUuid: string;
  isLoading: boolean;
  /** The period's budget items didn't load: the statement would be worked out from none of them, so it isn't shown. */
  itemsFailed?: boolean;
  /** The month after the period's ("December"), for the advice on an over-transfer; "next month" without it. */
  nextMonth?: string | null;
  /** A closed month's figures as they stood at its close: shown instead of the items' and the transfers'. */
  saved?: SavedSavingsTransfer | null;
}

/** The section's card, its title and its tip, in every state. */
const Section: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <SectionCard
    title="Envelope savings transfer"
    padded
    aside={
      <InfoPopover label="About envelope savings transfer tracking">
        This section helps verify that the correct amount has been transferred to your envelope savings account for the budget period.
      </InfoPopover>
    }
  >
    {children}
  </SectionCard>
);

/**
 * What should have gone to the envelope account this period (the envelopes' budgets less what
 * they spent) against what was transferred to it, as a short statement: the last line says how
 * far apart they are and which way.
 */
export default function EnvelopeSavingsTransferSection({
  budgetPeriodItems,
  periodUuid,
  isLoading: parentLoading,
  itemsFailed = false,
  nextMonth = null,
  saved = null,
}: EnvelopeSavingsTransferSectionProps) {
  // Inline error UI below (suppress the global error toast). A 404 with code
  // NO_ENVELOPE_ACCOUNT ("No envelope account configured") is an expected, non-error state.
  const { data: transferResponse, isLoading: loading, error: queryError } =
    useEnvelopeTransfersQuery(saved ? undefined : periodUuid, { meta: { suppressErrorToast: true } });

  const liveData = transferResponse?.data ?? null;
  // What the links and the counts read: the saved account and count for a closed month.
  const transferData = saved
    ? saved.account && { envelope_account: saved.account, transfer_count: saved.transferCount }
    : liveData && { envelope_account: liveData.envelope_account, transfer_count: liveData.transfer_count };
  const noEnvelopeAccount = saved ? saved.account === null : errorCode(queryError) === 'NO_ENVELOPE_ACCOUNT';

  // Envelope budget and spending from the period's items, added in whole cents: float
  // sums made a variance of nothing -5.55e-17, shown as ($0.00), and moved one of exactly
  // 50 cents outside the 50 cents allowed.
  const envelopeItems = budgetPeriodItems.filter(item => item.type === 'Envelope');
  const envelopeBudgetCents = saved ? saved.envelopeBudgetCents : envelopeItems.reduce((sum, item) => sum + centsOf(item.calculated_budget), 0);
  const envelopeSpendingCents = saved
    ? saved.envelopeSpendingCents
    : envelopeItems.reduce((sum, item) => sum + Math.abs(centsOf(item.calculated_actual)), 0);
  const expectedNetCents = envelopeBudgetCents - envelopeSpendingCents;
  const transferredCents = saved ? saved.transferredCents : centsOf(liveData?.net_transfer_amount);
  const varianceCents = transferredCents - expectedNetCents;

  // Determine status
  const isBalanced = Math.abs(varianceCents) <= TOLERANCE_CENTS;
  const isOverTransferred = varianceCents > TOLERANCE_CENTS;

  // The statement's last line: which way the transfer is off, by how much, and what to do.
  const outcome: { label: string; amount: number; tone: TextTone; note: string } = isBalanced
    ? {
        label: 'Difference',
        amount: centsToAmount(varianceCents),
        tone: 'green',
        note: `Balanced: within ${ledgerMoney(centsToAmount(TOLERANCE_CENTS))} of what was expected.`,
      }
    : isOverTransferred
      ? {
          label: 'Over-transferred',
          amount: centsToAmount(varianceCents),
          tone: 'ink',
          note: `Reduce ${nextMonth ? `${nextMonth}'s` : "next month's"} transfer by this amount.`,
        }
      : {
          label: 'Still to transfer',
          amount: centsToAmount(-varianceCents),
          tone: 'amber',
          note: 'Transfer this much more to the envelope account to match the budget.',
        };

  if (noEnvelopeAccount) {
    return null; // Don't show section if no envelope account exists
  }

  if (!saved && (parentLoading || loading)) {
    return (
      <Section>
        <PageLoader label="Loading…" minHeight="6rem" />
      </Section>
    );
  }

  if (!saved && (queryError || itemsFailed)) {
    return (
      <Section>
        <Text as="p" size="2" color="red">
          Failed to load envelope transfer data
        </Text>
      </Section>
    );
  }

  return (
    <Section>
      <Flex direction="column" gap="3">
        <KeyValueList>
          <KeyValueRow label="Envelope budget" value={<Money amount={centsToAmount(envelopeBudgetCents)} />} />
          {/* What the envelopes spent comes off: shown as the amount it takes away. */}
          <KeyValueRow label="Envelope spending" value={<Money amount={centsToAmount(-envelopeSpendingCents)} />} />
          <KeyValueRow label="Expected net to savings" value={<Money amount={centsToAmount(expectedNetCents)} />} />
          <KeyValueRow label="Transferred this period" value={<Money amount={centsToAmount(transferredCents)} />} rule="ink" />
          <KeyValueRow total label={outcome.label} value={<Money amount={outcome.amount} />} tone={outcome.tone} note={outcome.note} />
        </KeyValueList>

        {transferData && (
          <Flex align="center" gap="4" wrap="wrap">
            {transferData.transfer_count > 0 && (
              <Button asChild size="2" variant="soft" color="gray">
                <RouterLink to={`/accounts/${transferData.envelope_account.uuid}?transactionType=transfer`}>
                  Transfer history ({transferData.transfer_count})
                </RouterLink>
              </Button>
            )}
            <Link asChild size="2" weight="medium" underline="always">
              <RouterLink to={`/accounts/${transferData.envelope_account.uuid}`}>Envelope account</RouterLink>
            </Link>
          </Flex>
        )}
      </Flex>
    </Section>
  );
}
