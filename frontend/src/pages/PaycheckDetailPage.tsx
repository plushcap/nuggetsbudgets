import React, { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, Flex, Link as TextLink, Text } from '@radix-ui/themes';
import { Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { amountCents, centsAmount, paycheckEffect, treatmentAllowed, type PaycheckGroupRef, type PaycheckLineItemResponse, type PaycheckResponse } from '@nuggets/shared';
import { useDeletePaycheckMutation, usePaycheckAttachmentsQuery, usePaycheckQuery } from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import { EMPTY_LIST } from '../utils/emptyList';
import { formatCalendarDate } from '../utils/dateUtils';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { logger } from '../utils/logger';
import { asPrinted, hoursText, rateText, treatmentLabel } from '../utils/paychecks';
import { payDateYear, payYearClosedRefusal, type PayYearRefusal } from '../utils/payYears';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import DetailLayout from '../components/DetailLayout';
import KeyValueList, { KeyValueRow, type KeyValueItem } from '../components/KeyValueList';
import SectionCard from '../components/SectionCard';
import Notice from '../components/Notice';
import ConfirmationDialog from '../components/ConfirmationDialog';
import PaycheckDocumentsCard from '../components/paychecks/PaycheckDocumentsCard';
import { PayYearLockNotice, PayYearRefusalNotice, usePayYearLock } from '../components/payYears/PayYearLock';
import { eyebrowText } from '../components/Eyebrow';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { useBreadcrumb } from '../components/shell/pageChrome';

const day = (value: string) => formatCalendarDate(value, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** A pay period in words: "Nov 1 – Nov 15, 2026"; null with none recorded. */
export function periodText(start: string | null, end: string | null): string | null {
  if (start && end) return `${day(start)} – ${day(end)}`;
  if (start) return `From ${day(start)}`;
  if (end) return `To ${day(end)}`;
  return null;
}

/** A line item's own words: the stub's description, or its category's name when the stub gave none. */
const lineItemLabel = (item: PaycheckLineItemResponse) => item.description || item.category.name;

/** Under a line item's description: its category, and its tax treatment where its group can have one. */
const lineItemNote = (item: PaycheckLineItemResponse) =>
  treatmentAllowed(item.category.group.effect) && item.category.tax_treatment ? `${item.category.name} · ${treatmentLabel(item.category.tax_treatment)}` : item.category.name;

/** Beside a line item's amount: the hours and rate it gave, and the year to date. */
const lineItemValueNote = (item: PaycheckLineItemResponse): string | undefined => {
  const parts = [
    item.hours !== null ? (item.rate !== null ? `${hoursText(item.hours)} at ${rateText(item.rate)}` : hoursText(item.hours)) : item.rate !== null ? `at ${rateText(item.rate)}` : null,
    item.ytd_amount !== null ? `YTD ${ledgerMoney(asPrinted(item.category.group.effect, item.ytd_amount))}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : undefined;
};

/** What a group's card says under its name, by its effect: only what is in neither gross nor net pay needs saying. */
const groupNote = (group: PaycheckGroupRef): string | undefined => (group.effect === paycheckEffect.enum.no_effect ? 'Not part of gross or net pay: paid on top.' : undefined);

/** One group's line items as a card: each as the stub prints it, and the group's total. */
const GroupCard: React.FC<{ group: PaycheckGroupRef; items: readonly PaycheckLineItemResponse[]; total: number }> = ({ group, items, total }) => {
  const rows: KeyValueItem[] = items.map((item) => {
    const valueNote = lineItemValueNote(item);
    return {
      key: item.uuid,
      label: lineItemLabel(item),
      note: lineItemNote(item),
      value: <Money amount={asPrinted(group.effect, item.amount)} />,
      ...(valueNote ? { valueNote } : {}),
    };
  });
  const note = groupNote(group);
  return (
    <SectionCard label={group.name} padded {...(note ? { description: note } : {})}>
      <KeyValueList items={rows}>
        <KeyValueRow label={`Total ${group.name}`} value={<Money amount={asPrinted(group.effect, total)} />} total />
      </KeyValueList>
    </SectionCard>
  );
};

/** The statement from gross pay through each group that comes off pay to net pay. */
const Statement: React.FC<{ paycheck: PaycheckResponse }> = ({ paycheck }) => {
  const comesOff = paycheck.totals.filter((total) => total.group.effect === paycheckEffect.enum.comes_off_net && total.amount !== 0);
  return (
    <SectionCard label="From gross to net" padded>
      <KeyValueList strong>
        <KeyValueRow label="Gross pay" value={<Money amount={paycheck.gross_pay} />} plain rule={comesOff.length === 0 ? 'double' : 'soft'} />
        {comesOff.map((total, at) => (
          <KeyValueRow
            key={total.group.uuid}
            label={`Less: ${total.group.name}`}
            value={<Money amount={asPrinted(total.group.effect, total.amount)} />}
            rule={at === comesOff.length - 1 ? 'double' : 'soft'}
          />
        ))}
        <KeyValueRow label="Net pay" value={<Money amount={paycheck.net_pay} />} total large />
      </KeyValueList>
    </SectionCard>
  );
};

/** The deposits the paycheck went to, and whether they add up to its net pay. */
const DepositsCard: React.FC<{ paycheck: PaycheckResponse }> = ({ paycheck }) => {
  const { deposits } = paycheck;
  const gapCents = amountCents(paycheck.deposits_total) - amountCents(paycheck.net_pay);
  return (
    <SectionCard label="Deposits" padded>
      <Flex direction="column" gap="3">
        {deposits.length === 0 ? (
          <Text as="p" size="2" color="gray">
            No deposit linked yet. An agent links each paycheck to its deposits once they have synced.
          </Text>
        ) : (
          <KeyValueList
            items={deposits.map((deposit) => ({
              key: deposit.transaction_uuid,
              label: (
                <TextLink asChild>
                  <Link to={`/transactions/${deposit.transaction_uuid}`}>{deposit.account_name ?? 'Deposit'}</Link>
                </TextLink>
              ),
              note: [day(deposit.transaction_date), deposit.description].filter(Boolean).join(' · '),
              value: <Money amount={deposit.amount} />,
            }))}
          >
            {deposits.length > 1 && <KeyValueRow label="Total deposited" value={<Money amount={paycheck.deposits_total} />} total />}
          </KeyValueList>
        )}
        {deposits.length > 0 &&
          (gapCents === 0 ? (
            <Notice tone="success">The deposits add up to net pay.</Notice>
          ) : (
            <Notice tone="warn" title="The deposits don’t add up to net pay">
              They come to {ledgerMoney(paycheck.deposits_total)}, {ledgerMoney(centsAmount(Math.abs(gapCents)))} {gapCents < 0 ? 'less' : 'more'} than the net pay of{' '}
              {ledgerMoney(paycheck.net_pay)}. A deposit may be missing, or another paycheck&apos;s.
            </Notice>
          ))}
      </Flex>
    </SectionCard>
  );
};

/**
 * One paycheck: the statement from gross pay to net, then each group's line items as the stub
 * prints them (with their hours and rate where the stub gave them) and the group's total, in the
 * ledger's group order (`totals` lists the groups with line items in it), a group in neither gross
 * nor net pay said to be apart. Then the facts, the linked deposits and the documents.
 *
 * While its pay year (its person's, by its pay date) is closed, it says so, with a link to the
 * year, and Edit and Delete are off: the server refuses them (409 PAY_YEAR_CLOSED) until a ledger
 * admin reopens the year. Its deposits and documents can still change.
 */
const PaycheckDetailPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const navigate = useNavigate();
  const paycheckQuery = usePaycheckQuery(uuid);
  // A failed load shows in the documents card (with a retry), not as a toast.
  const attachmentsQuery = usePaycheckAttachmentsQuery(uuid, { meta: { suppressErrorToast: true } });
  const deleteMutation = useDeletePaycheckMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const paycheck = paycheckQuery.data;
  useBreadcrumb([], paycheck ? day(paycheck.pay_date) : undefined);
  const lock = usePayYearLock(paycheck?.person.uuid, paycheck ? payDateYear(paycheck.pay_date) : undefined);
  /** A delete the server refused because the year was closed meanwhile. */
  const [refusal, setRefusal] = useState<PayYearRefusal | null>(null);

  if (paycheckQuery.isLoading) {
    return (
      <PageContainer>
        <PageLoader label="Loading paycheck…" />
      </PageContainer>
    );
  }
  if (paycheckQuery.isError && errorStatus(paycheckQuery.error) !== 404) {
    return (
      <LoadError
        title="Couldn't load this paycheck"
        message={apiErrorMessage(paycheckQuery.error, 'The paycheck didn’t load. Try again in a moment.')}
        error={paycheckQuery.error}
        onRetry={() => void paycheckQuery.refetch()}
        retrying={paycheckQuery.isFetching}
      />
    );
  }
  if (!paycheck) {
    return (
      <PageContainer>
        <PageHeader eyebrow="Ledger · Paychecks" title="Paycheck not found" backPath="/paychecks" backLabel="Back to paychecks" />
        <EmptyState
          title="Paycheck not found"
          description="It may have been deleted."
          action={
            <Button asChild variant="soft" color="gray">
              <Link to="/paychecks">Back to paychecks</Link>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  const itemsOf = (group: PaycheckGroupRef) =>
    paycheck.line_items.filter((item) => item.category.group.uuid === group.uuid).sort((a, b) => a.position - b.position);
  const requestDelete = async () => {
    const confirmed = await confirmAsync({
      title: 'Delete paycheck',
      message: `Delete the ${day(paycheck.pay_date)} paycheck from ${paycheck.employer.name}, with its line items and deposit links? Its documents go too. The deposits themselves stay.`,
      confirmText: 'Delete',
      variant: 'danger',
      icon: <Trash2 size={24} />,
    });
    if (!confirmed) return;
    setRefusal(null);
    try {
      await deleteMutation.mutateAsync(paycheck.uuid);
      toast.success('Paycheck deleted');
      navigate('/paychecks');
    } catch (error) {
      logger.error({ err: error, paycheckUuid: paycheck.uuid }, 'Failed to delete paycheck');
      const closed = payYearClosedRefusal(error);
      if (closed) setRefusal(closed);
      else toast.error(apiErrorMessage(error, 'Failed to delete the paycheck'));
    }
  };
  const year = payDateYear(paycheck.pay_date);
  const locked = lock.closed || refusal !== null;

  const period = periodText(paycheck.period_start, paycheck.period_end);
  const facts: KeyValueItem[] = [
    { label: 'Person', value: paycheck.person.name },
    { label: 'Employer', value: paycheck.employer.name },
    { label: 'Pay date', value: day(paycheck.pay_date) },
    ...(period ? [{ label: 'Pay period', value: period }] : []),
    ...(paycheck.sequence > 1 ? [{ label: 'Check', value: `${paycheck.sequence} of the day` }] : []),
  ];

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Paycheck')}
        title={`${paycheck.employer.name}, ${day(paycheck.pay_date)}`}
        subtitle={[paycheck.person.name, period ? `Pay period ${period}` : null].filter(Boolean).join(' · ')}
        backPath="/paychecks"
        backLabel="Back to paychecks"
        actions={
          <>
            <Button size="3" variant="soft" color="red" onClick={() => void requestDelete()} loading={deleteMutation.isPending} disabled={locked}>
              Delete
            </Button>
            {locked ? (
              <Button size="3" disabled>
                Edit
              </Button>
            ) : (
              <Button size="3" asChild>
                <Link to={`/paychecks/${paycheck.uuid}/edit`}>Edit</Link>
              </Button>
            )}
          </>
        }
      />
      <PageStack>
        {refusal ? (
          <PayYearRefusalNotice refusal={refusal} />
        ) : (
          lock.closed && <PayYearLockNotice personUuid={paycheck.person.uuid} personName={paycheck.person.name} year={year} />
        )}
        <DetailLayout
          side={
            <>
              <KeyValueList title="Paycheck" items={facts} labels="whole" />
              {paycheck.notes && (
                <SectionCard label="Notes" padded>
                  <Text as="p" size="2" className="whitespace-pre-wrap">
                    {paycheck.notes}
                  </Text>
                </SectionCard>
              )}
              <DepositsCard paycheck={paycheck} />
              <PaycheckDocumentsCard
                paycheckUuid={paycheck.uuid}
                attachments={attachmentsQuery.data?.attachments ?? EMPTY_LIST}
                confirmAsync={confirmAsync}
                loading={attachmentsQuery.isLoading}
                loadError={
                  attachmentsQuery.isError && !attachmentsQuery.data
                    ? { onRetry: () => void attachmentsQuery.refetch(), retrying: attachmentsQuery.isFetching }
                    : undefined
                }
              />
            </>
          }
        >
          <Statement paycheck={paycheck} />
          {paycheck.totals.map((total) => (
            <GroupCard key={total.group.uuid} group={total.group} items={itemsOf(total.group)} total={total.amount} />
          ))}
        </DetailLayout>
      </PageStack>
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default PaycheckDetailPage;
