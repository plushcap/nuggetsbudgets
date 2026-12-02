import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import type { Account, BudgetPeriod, EnvelopeReconciliation } from '../../services/api';
import { periodKey } from '../../utils/budgetPeriods';
import { Button, Flex, Link, Text } from '@radix-ui/themes';
import TransferModal from '../transfer/TransferModal';
import InfoPopover from '../InfoPopover';
import SectionCard from '../SectionCard';
import EmptyState from '../EmptyState';
import PageLoader from '../PageLoader';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import type { TransferFormData } from '../transfer/TransferForm';
import { todayLocal } from '../../utils/dateUtils';
import { centsToAmount, toCents } from '../../utils/currency';
import { TONE_TEXT, type TextTone } from '../displayTones';
import { cx } from '../templateStyles';
import { withAccountNumber } from '../../utils/accountNumber';

/**
 * Why the envelope account isn't reconciled, as the page's banner says it: its balance
 * can't be computed, or the close-out data (the accounts among it) didn't load.
 */
export type EnvelopeUnavailable = 'balance' | 'failed';

interface EnvelopeReconciliationSectionProps {
  reconciliation: EnvelopeReconciliation | null;
  /** Set when the envelope account isn't reconciled for a reason; see EnvelopeUnavailable. */
  unavailable?: EnvelopeUnavailable | null;
  isLoading?: boolean;
  /** Full account rows — to resolve the envelope account's id/type/default transfer account. */
  fullAccounts?: Account[];
  budgetPeriods?: BudgetPeriod[];
  periodId?: string;
  /** The period is closed: the figures show, without the buttons that record income or move money. */
  readOnly?: boolean;
}

const UNAVAILABLE_TEXT: Record<EnvelopeUnavailable, { title: string; body: (account: string) => string }> = {
  balance: {
    title: 'Envelope account balance unavailable',
    body: (account) => `${account}'s balance can't be worked out right now, so it isn't reconciled against the envelopes.`,
  },
  failed: {
    title: 'Envelope reconciliation unavailable',
    body: () => "The close-out data didn't load, so the envelope account isn't reconciled.",
  },
};

/** The section's card, its title and its tip, in every state (loading, nothing to reconcile, the figures). */
const Section: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <SectionCard
    title="Envelope reconciliation"
    aside={
      <InfoPopover label="About envelope account reconciliation">
        Verify that your envelope account's money through this month matches the sum of all envelope budget items.
      </InfoPopover>
    }
  >
    {children}
  </SectionCard>
);

/** A link in the row of actions: underlined text, as the design's "Envelope account". */
const ActionLink: React.FC<{ to: string; children: React.ReactNode }> = ({ to, children }) => (
  <Link asChild size="2" weight="medium" underline="always">
    <RouterLink to={to}>{children}</RouterLink>
  </Link>
);

/**
 * One of the three figures: its name in small capitals, the amount, and a line under it. The
 * amount is a card's figure (22px, as the design draws these three), not a band's: three of
 * them share half the page's width, and a six-figure balance at a band's size ran into the
 * next. It never breaks; where three don't fit side by side, the last ones wrap under.
 */
const Figure: React.FC<{ label: string; value: React.ReactNode; note: React.ReactNode; tone?: TextTone }> = ({
  label,
  value,
  note,
  tone = 'ink',
}) => (
  <Flex direction="column" gap="1" flexGrow="1" flexShrink="1" flexBasis="130px">
    <Text as="span" color="gray" className="caps-label">
      {label}
    </Text>
    <Text as="span" className={cx('figure-2 whitespace-nowrap', TONE_TEXT[tone])}>
      {value}
    </Text>
    <Text as="span" color="gray" className="note-text">
      {note}
    </Text>
  </Flex>
);

const EnvelopeReconciliationSection: React.FC<EnvelopeReconciliationSectionProps> = ({
  reconciliation,
  unavailable = null,
  isLoading = false,
  fullAccounts = [],
  budgetPeriods = [],
  periodId = '',
  readOnly = false,
}) => {
  const [transferOpen, setTransferOpen] = useState(false);

  if (isLoading) {
    return (
      <Section>
        <PageLoader label="Loading…" minHeight="8rem" />
      </Section>
    );
  }

  if (!reconciliation || !reconciliation.envelope_account) {
    const configured = fullAccounts.find((a) => a.is_envelope_account);
    const viewConfigured = configured && (
      <Button asChild variant="soft" color="gray">
        <RouterLink to={`/accounts/${configured.uuid}`}>View envelope account</RouterLink>
      </Button>
    );
    // Not reconciled for a reason says that reason, whether or not the account is known: when
    // the accounts didn't load, there is none to find, and none configured is not the case.
    if (unavailable) {
      const why = UNAVAILABLE_TEXT[unavailable];
      return (
        <Section>
          <EmptyState bare compact level={3} title={why.title} description={why.body(configured?.name ?? 'The envelope account')} action={viewConfigured} />
        </Section>
      );
    }
    if (configured) {
      return (
        <Section>
          <EmptyState
            bare
            compact
            level={3}
            title="Nothing to reconcile yet"
            description={`This period has no budget items to reconcile ${configured.name} against.`}
            action={viewConfigured}
          />
        </Section>
      );
    }
    return (
      <Section>
        <EmptyState
          bare
          compact
          level={3}
          title="No envelope account configured"
          description="Designate a savings account as your envelope account to track budget reconciliation."
          action={
            <Button asChild variant="soft" color="gray">
              <RouterLink to="/accounts">Configure envelope account</RouterLink>
            </Button>
          }
        />
      </Section>
    );
  }

  const { envelope_account, budget_summary, variance } = reconciliation;
  // The month reconciled: the account's money is what is filed under it and the months before (CloseOutPage).
  const period = budgetPeriods.find((p) => p.uuid === periodId);

  // Reconciliation guidance. Underfunded is unambiguous (top the account up).
  // Overfunded is often legitimate (unbudgeted income such as interest), so we
  // prompt the user to investigate the cause rather than blindly withdraw.
  const getVarianceText = () => {
    if (!variance) return 'Unknown';
    if (variance.status === 'balanced') {
      return `${envelope_account.name} holds exactly what the envelopes expect.`;
    }
    if (variance.status === 'overfunded') {
      return `Record unbudgeted income (e.g. interest), or withdraw the excess from ${envelope_account.name}`;
    }
    // Underfunded: the account genuinely needs topping up to cover the envelopes.
    return `Deposit ${ledgerMoney(Math.abs(variance.amount))} into ${envelope_account.name}`;
  };

  // The variance in its status's colour: green when the account has what the envelopes expect
  // or more, red when it is short.
  const varianceTone = variance?.status === 'underfunded' ? 'red' : 'green';
  const varianceNote =
    variance?.status === 'balanced' ? 'Balanced' : variance?.status === 'underfunded' ? 'Less than expected' : 'More than expected';

  // The reconciliation payload's envelope_account only carries name/uuid/balance;
  // resolve the full row for the numeric id + the configured default transfer account.
  const fullEnvelope = fullAccounts.find((a) => a.uuid === envelope_account.uuid);
  const envelopeName = withAccountNumber(envelope_account.name, fullEnvelope?.account_number);
  const canTransfer = !!fullEnvelope && !!variance && variance.status !== 'balanced';
  const overfunded = variance?.status === 'overfunded';

  // Direction follows the variance: underfunded → deposit INTO the envelope (the
  // counterparty is the source); overfunded → withdraw the excess OUT of it (the
  // counterparty is the destination). All fields stay editable in the modal. The amount
  // is the variance's whole cents, at two decimals: the API refuses more.
  const buildTransferInitialValues = (): Partial<TransferFormData> => {
    if (!fullEnvelope || !variance) return {};
    const amount = centsToAmount(Math.abs(toCents(variance.amount)));
    const transaction_date = todayLocal();
    const budget_period_id = period?.id ?? null;
    const counterparty = fullEnvelope.default_pay_from_account_id ?? null;
    if (variance.status === 'underfunded') {
      return {
        type: 'transfer',
        source_account_id: counterparty,
        destination_account_id: fullEnvelope.id,
        amount,
        transaction_date,
        budget_period_id,
        description: `Envelope deposit: ${fullEnvelope.name}`,
      };
    }
    return {
      type: 'transfer',
      source_account_id: fullEnvelope.id,
      destination_account_id: counterparty,
      amount,
      transaction_date,
      budget_period_id,
      description: `Envelope withdrawal: ${fullEnvelope.name}`,
    };
  };

  return (
    <Section>
      <Flex direction="column" gap="4" p="20px">
        <Flex gap="4" wrap="wrap">
          <Figure
            label="Actual"
            value={<Money amount={envelope_account.actual_balance} />}
            note={period ? `${envelopeName}, through ${period.name}` : envelopeName}
          />
          <Figure
            label="Expected"
            value={<Money amount={budget_summary?.expected_balance ?? 0} />}
            note={`${budget_summary?.envelope_items_count ?? 0} envelope items`}
          />
          <Figure label="Variance" tone={varianceTone} value={<Money amount={variance?.amount ?? 0} plusSign />} note={varianceNote} />
        </Flex>

        {/* What to do about the variance, in every status. */}
        <Text as="p" color="gray" className="note-text">
          {getVarianceText()}
        </Text>

        <Flex align="center" gap="4" wrap="wrap">
          {/* More than expected is often income nobody budgeted (interest): recording it, on the
              envelope account's own add-transaction page, comes first; withdrawing it is the other way. */}
          {!readOnly && (overfunded || canTransfer) && (
            <Flex align="center" gap="2" wrap="wrap">
              {overfunded && (
                <Button asChild size="2">
                  <RouterLink to={`/accounts/${envelope_account.uuid}/add-transaction`}>Record income</RouterLink>
                </Button>
              )}
              {canTransfer && (
                <Button size="2" {...(overfunded ? { variant: 'soft' as const, color: 'gray' as const } : {})} onClick={() => setTransferOpen(true)}>
                  {overfunded ? 'Withdraw excess' : 'Deposit shortfall'}
                </Button>
              )}
            </Flex>
          )}
          <ActionLink to={`/accounts/${envelope_account.uuid}`}>Envelope account</ActionLink>
          {/* The budget of the period being closed (the Budget page reads `?period=`). */}
          <ActionLink to={period ? `/budgets?period=${periodKey(period)}` : '/budgets'}>Envelope budget</ActionLink>
        </Flex>
      </Flex>

      {fullEnvelope && (
        <TransferModal
          open={transferOpen}
          onClose={() => setTransferOpen(false)}
          accounts={fullAccounts}
          budgetPeriods={budgetPeriods}
          initialValues={buildTransferInitialValues()}
          onSuccess={() => setTransferOpen(false)}
        />
      )}
    </Section>
  );
};

export default EnvelopeReconciliationSection;
