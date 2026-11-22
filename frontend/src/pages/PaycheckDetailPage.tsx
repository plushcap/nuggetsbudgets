import React from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, Flex, Link as TextLink, Text } from '@radix-ui/themes';
import { Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  PAYCHECK_DEDUCTION_GROUPS,
  PAYCHECK_LINE_GROUP_NAMES,
  amountCents,
  centsAmount,
  isTreatedGroup,
  type PaycheckLineGroup,
  type PaycheckLineResponse,
  type PaycheckResponse,
} from '@nuggets/shared';
import { useDeletePaycheckMutation, usePaycheckAttachmentsQuery, usePaycheckQuery } from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import { EMPTY_LIST } from '../utils/emptyList';
import { formatCalendarDate } from '../utils/dateUtils';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { logger } from '../utils/logger';
import { asPrinted, hoursText, rateText, treatmentLabel } from '../utils/paychecks';
import PageContainer from '../components/PageContainer';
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

/** A line's own words: the stub's description, or its category's name when the stub gave none. */
const lineLabel = (line: PaycheckLineResponse) => line.description || line.category.detail_name || line.category.type_name;

/** Under a line's description: its category (type › detail), and the treatment where its group has one. */
const lineNote = (line: PaycheckLineResponse) => {
  const category = line.category.detail_name ? `${line.category.type_name} › ${line.category.detail_name}` : line.category.type_name;
  return isTreatedGroup(line.line_group) && line.category.effective_treatment ? `${category} · ${treatmentLabel(line.category.effective_treatment)}` : category;
};

/** Beside a line's amount: the hours and rate an earnings line gave, and the year to date. */
const lineValueNote = (line: PaycheckLineResponse): string | undefined => {
  const parts = [
    line.hours !== null ? (line.rate !== null ? `${hoursText(line.hours)} at ${rateText(line.rate)}` : hoursText(line.hours)) : line.rate !== null ? `at ${rateText(line.rate)}` : null,
    line.ytd_amount !== null ? `YTD ${ledgerMoney(asPrinted(line.line_group, line.ytd_amount))}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : undefined;
};

/** One group's lines as a card: each line as the stub prints it, and the group's total. */
const GroupCard: React.FC<{ group: PaycheckLineGroup; lines: readonly PaycheckLineResponse[]; total: number; note?: string }> = ({ group, lines, total, note }) => {
  const items: KeyValueItem[] = lines.map((line) => {
    const valueNote = lineValueNote(line);
    return {
      key: line.uuid,
      label: lineLabel(line),
      note: lineNote(line),
      value: <Money amount={asPrinted(group, line.amount)} />,
      ...(valueNote ? { valueNote } : {}),
    };
  });
  return (
    <SectionCard label={PAYCHECK_LINE_GROUP_NAMES[group]} padded {...(note ? { description: note } : {})}>
      <KeyValueList items={items}>
        <KeyValueRow label={`Total ${PAYCHECK_LINE_GROUP_NAMES[group].toLowerCase()}`} value={<Money amount={asPrinted(group, total)} />} total />
      </KeyValueList>
    </SectionCard>
  );
};

/** The statement from gross pay through each deduction group to net pay. */
const Statement: React.FC<{ paycheck: PaycheckResponse }> = ({ paycheck }) => {
  const groups = PAYCHECK_DEDUCTION_GROUPS.filter((group) => paycheck.totals[group] !== 0);
  return (
    <SectionCard label="From gross to net" padded>
      <KeyValueList strong>
        <KeyValueRow label="Gross pay" value={<Money amount={paycheck.gross_pay} />} plain rule={groups.length === 0 ? 'double' : 'soft'} />
        {groups.map((group, at) => (
          <KeyValueRow
            key={group}
            label={`Less: ${PAYCHECK_LINE_GROUP_NAMES[group].toLowerCase()}`}
            value={<Money amount={asPrinted(group, paycheck.totals[group])} />}
            rule={at === groups.length - 1 ? 'double' : 'soft'}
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
 * One paycheck: the statement from gross pay to net, each group's lines as the stub prints them
 * (earnings with their hours and rate), the employer-paid lines apart (they are neither gross nor
 * net pay), the facts, the linked deposits and the documents.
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

  const linesOf = (group: PaycheckLineGroup) => paycheck.lines.filter((line) => line.line_group === group);
  const requestDelete = async () => {
    const confirmed = await confirmAsync({
      title: 'Delete paycheck',
      message: `Delete the ${day(paycheck.pay_date)} paycheck from ${paycheck.employer.name}, with its lines and deposit links? Its documents go too. The deposits themselves stay.`,
      confirmText: 'Delete',
      variant: 'danger',
      icon: <Trash2 size={24} />,
    });
    if (!confirmed) return;
    try {
      await deleteMutation.mutateAsync(paycheck.uuid);
      toast.success('Paycheck deleted');
      navigate('/paychecks');
    } catch (error) {
      logger.error({ err: error, paycheckUuid: paycheck.uuid }, 'Failed to delete paycheck');
      toast.error(apiErrorMessage(error, 'Failed to delete the paycheck'));
    }
  };

  const period = periodText(paycheck.period_start, paycheck.period_end);
  const facts: KeyValueItem[] = [
    { label: 'Person', value: paycheck.person.name },
    { label: 'Employer', value: paycheck.employer.name },
    { label: 'Pay date', value: day(paycheck.pay_date) },
    ...(period ? [{ label: 'Pay period', value: period }] : []),
    ...(paycheck.sequence > 1 ? [{ label: 'Check', value: `${paycheck.sequence} of the day` }] : []),
  ];
  const deductionGroups = PAYCHECK_DEDUCTION_GROUPS.filter((group) => linesOf(group).length > 0);
  const employerPaid = linesOf('employer_paid');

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
            <Button size="3" variant="soft" color="red" onClick={() => void requestDelete()} loading={deleteMutation.isPending}>
              Delete
            </Button>
            <Button size="3" asChild>
              <Link to={`/paychecks/${paycheck.uuid}/edit`}>Edit</Link>
            </Button>
          </>
        }
      />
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
        {linesOf('earnings').length > 0 && <GroupCard group="earnings" lines={linesOf('earnings')} total={paycheck.totals.earnings} />}
        {deductionGroups.map((group) => (
          <GroupCard key={group} group={group} lines={linesOf(group)} total={paycheck.totals[group]} />
        ))}
        {employerPaid.length > 0 && (
          <GroupCard group="employer_paid" lines={employerPaid} total={paycheck.totals.employer_paid} note="Paid by the employer: not part of gross or net pay." />
        )}
      </DetailLayout>
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default PaycheckDetailPage;
