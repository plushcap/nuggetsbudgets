import React, { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Badge, Button, Table, Text } from '@radix-ui/themes';
import { Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { W2_BOX13_FLAGS, type W2LineResponse, type W2Response } from '@nuggets/shared';
import { useDeleteW2Mutation, useW2AttachmentsQuery, useW2Query } from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import { EMPTY_LIST } from '../utils/emptyList';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { logger } from '../utils/logger';
import { W2_BOX13_NAMES, W2_OTHER_BOXES, W2_WAGE_AND_TAX_BOXES, box12CodeLabel, boxLabel, w2Name } from '../utils/w2s';
import { payYearClosedRefusal, type PayYearRefusal } from '../utils/payYears';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import DetailLayout from '../components/DetailLayout';
import KeyValueList, { type KeyValueItem } from '../components/KeyValueList';
import SectionCard from '../components/SectionCard';
import TableCard, { MoneyCell, MoneyHeaderCell, TableRow } from '../components/TableCard';
import ConfirmationDialog from '../components/ConfirmationDialog';
import W2DocumentsCard from '../components/w2s/W2DocumentsCard';
import { PayYearLockNotice, PayYearRefusalNotice, usePayYearLock } from '../components/payYears/PayYearLock';
import { eyebrowText } from '../components/Eyebrow';
import { Money } from '../components/LedgerMoneyFormat';
import { useBreadcrumb } from '../components/shell/pageChrome';

type Box12Line = Extract<W2LineResponse, { box: 'box_12' }>;
type Box14Line = Extract<W2LineResponse, { box: 'box_14' }>;
type StateLocalLine = Extract<W2LineResponse, { box: 'state_local' }>;

/** A box of a state or local line: its amount, or a dash where the line prints none. */
const lineAmount = (amount: number | null) => (amount === null ? <Text color="gray">—</Text> : <Money amount={amount} />);

/** Boxes 15-20, a row each printed line: the state and its ID, the state's wages and tax, the locality's. */
const StateLocalCard: React.FC<{ lines: readonly StateLocalLine[] }> = ({ lines }) => (
  <TableCard title="State and local · Boxes 15–20">
    <Table.Header>
      <Table.Row>
        <Table.ColumnHeaderCell>State</Table.ColumnHeaderCell>
        <Table.ColumnHeaderCell>Employer’s state ID</Table.ColumnHeaderCell>
        <MoneyHeaderCell>State wages (16)</MoneyHeaderCell>
        <MoneyHeaderCell>State tax (17)</MoneyHeaderCell>
        <MoneyHeaderCell>Local wages (18)</MoneyHeaderCell>
        <MoneyHeaderCell>Local tax (19)</MoneyHeaderCell>
        <Table.ColumnHeaderCell>Locality (20)</Table.ColumnHeaderCell>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {lines.map((line) => (
        <TableRow key={line.uuid}>
          <Table.RowHeaderCell>{line.state ?? '—'}</Table.RowHeaderCell>
          <Table.Cell>{line.employer_state_id ?? '—'}</Table.Cell>
          <MoneyCell>{lineAmount(line.state_wages)}</MoneyCell>
          <MoneyCell>{lineAmount(line.state_income_tax)}</MoneyCell>
          <MoneyCell>{lineAmount(line.local_wages)}</MoneyCell>
          <MoneyCell>{lineAmount(line.local_income_tax)}</MoneyCell>
          <Table.Cell>{line.locality ?? '—'}</Table.Cell>
        </TableRow>
      ))}
    </Table.Body>
  </TableCard>
);

/** The W-2's boxes as it prints them: 1-6, the other amount boxes it prints, box 12's codes, box 14's lines, and boxes 15-20. */
const Boxes: React.FC<{ w2: W2Response }> = ({ w2 }) => {
  const lines = [...w2.lines].sort((a, b) => a.position - b.position);
  const box12 = lines.filter((line): line is Box12Line => line.box === 'box_12');
  const box14 = lines.filter((line): line is Box14Line => line.box === 'box_14');
  const stateLocal = lines.filter((line): line is StateLocalLine => line.box === 'state_local');
  const others = W2_OTHER_BOXES.filter((field) => w2[field] !== 0);
  return (
    <>
      <SectionCard label="Wages and taxes" padded>
        <KeyValueList
          items={W2_WAGE_AND_TAX_BOXES.map((field) => ({
            key: field,
            label: boxLabel(field),
            value: <Money amount={w2[field]} />,
          }))}
        />
      </SectionCard>
      {others.length > 0 && (
        <SectionCard label="Other boxes" padded>
          <KeyValueList
            items={others.map((field) => ({
              key: field,
              label: boxLabel(field),
              value: <Money amount={w2[field]} />,
            }))}
          />
        </SectionCard>
      )}
      {box12.length > 0 && (
        <SectionCard label="Box 12" padded>
          <KeyValueList
            items={box12.map((line) => ({
              key: line.uuid,
              label: box12CodeLabel(line.code),
              value: <Money amount={line.amount} />,
            }))}
          />
        </SectionCard>
      )}
      {box14.length > 0 && (
        <SectionCard label="Box 14 · Other" padded>
          <KeyValueList
            items={box14.map((line) => ({
              key: line.uuid,
              label: line.label,
              value: <Money amount={line.amount} />,
            }))}
          />
        </SectionCard>
      )}
      {stateLocal.length > 0 && <StateLocalCard lines={stateLocal} />}
    </>
  );
};

/**
 * One W-2: its boxes as printed (1-6; 7, 8, 10 and 11 where it prints them; box 12's codes with
 * what each reports; box 14's lines; boxes 15-20), then the facts (who, from whom, the year, box b,
 * box 13, whether it is a W-2c), its notes and its documents.
 *
 * While its pay year (its person's tax year) is closed, it says so, with a link to the year, and
 * Edit and Delete are off: the server refuses them (409 PAY_YEAR_CLOSED) until a ledger admin
 * reopens the year. Its documents can still change.
 */
const W2DetailPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const navigate = useNavigate();
  // The page says itself when the W-2 didn't load or isn't there: no toast as well.
  const w2Query = useW2Query(uuid, { meta: { suppressErrorToast: true } });
  // A failed load shows in the documents card (with a retry), not as a toast.
  const attachmentsQuery = useW2AttachmentsQuery(uuid, {
    meta: { suppressErrorToast: true },
  });
  const deleteMutation = useDeleteW2Mutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const w2 = w2Query.data;
  useBreadcrumb([{ label: 'W-2s', to: '/paychecks/w2s' }], w2 ? `${w2.employer.name}, ${w2Name(w2)}` : undefined);
  const lock = usePayYearLock(w2?.person.uuid, w2?.tax_year);
  /** A delete the server refused because the year was closed meanwhile. */
  const [refusal, setRefusal] = useState<PayYearRefusal | null>(null);

  if (w2Query.isLoading) {
    return (
      <PageContainer>
        <PageLoader label="Loading W-2…" />
      </PageContainer>
    );
  }
  if (w2Query.isError && errorStatus(w2Query.error) !== 404) {
    return (
      <LoadError
        title="Couldn't load this W-2"
        message={apiErrorMessage(w2Query.error, 'The W-2 didn’t load. Try again in a moment.')}
        error={w2Query.error}
        onRetry={() => void w2Query.refetch()}
        retrying={w2Query.isFetching}
      />
    );
  }
  if (!w2) {
    return (
      <PageContainer>
        <PageHeader eyebrow="Ledger · W-2s" title="W-2 not found" backPath="/paychecks/w2s" backLabel="Back to W-2s" />
        <EmptyState
          title="W-2 not found"
          description="It may have been deleted."
          action={
            <Button asChild variant="soft" color="gray">
              <Link to="/paychecks/w2s">Back to W-2s</Link>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  const documents = attachmentsQuery.data?.attachments.length ?? w2.attachment_count;
  const requestDelete = async () => {
    const confirmed = await confirmAsync({
      title: 'Delete W-2',
      message: `Delete ${w2.person.name}’s ${w2Name(w2)} from ${w2.employer.name}, with its boxes and lines?${
        documents > 0 ? ` Its ${documents === 1 ? 'document goes' : `${documents} documents go`} too.` : ''
      } This can’t be undone.`,
      confirmText: 'Delete',
      variant: 'danger',
      icon: <Trash2 size={24} />,
    });
    if (!confirmed) return;
    setRefusal(null);
    try {
      await deleteMutation.mutateAsync(w2.uuid);
      toast.success('W-2 deleted');
      navigate('/paychecks/w2s');
    } catch (error) {
      logger.error({ err: error, w2Uuid: w2.uuid }, 'Failed to delete W-2');
      const closed = payYearClosedRefusal(error);
      if (closed) setRefusal(closed);
      else toast.error(apiErrorMessage(error, 'Failed to delete the W-2'));
    }
  };
  const locked = lock.closed || refusal !== null;

  const ticked = W2_BOX13_FLAGS.filter((flag) => w2[flag]).map((flag) => W2_BOX13_NAMES[flag]);
  const facts: KeyValueItem[] = [
    { label: 'Person', value: w2.person.name },
    { label: 'Employer', value: w2.employer.name },
    { label: 'Tax year', value: String(w2.tax_year) },
    ...(w2.sequence > 1
      ? [
          {
            label: 'W-2 number',
            value: `${w2.sequence} from this employer for the year`,
          },
        ]
      : []),
    {
      label: 'Employer’s EIN (box b)',
      value: w2.employer_ein ?? <Text color="gray">Not entered</Text>,
    },
    {
      label: 'Box 13',
      value: ticked.length > 0 ? ticked.join(', ') : <Text color="gray">None checked</Text>,
    },
    ...(w2.corrected ? [{ label: 'Corrected', value: 'Yes: these are a W-2c’s figures' }] : []),
  ];

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'W-2')}
        title={`${w2.employer.name}, ${w2Name(w2)}`}
        subtitle={w2.person.name}
        badge={
          w2.corrected ? (
            <Badge color="amber" variant="soft" title="Corrected (W-2c)">
              Corrected
            </Badge>
          ) : undefined
        }
        backPath="/paychecks/w2s"
        backLabel="Back to W-2s"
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
                <Link to={`/paychecks/w2s/${w2.uuid}/edit`}>Edit</Link>
              </Button>
            )}
          </>
        }
      />
      <PageStack>
        {refusal ? (
          <PayYearRefusalNotice refusal={refusal} />
        ) : (
          lock.closed && <PayYearLockNotice personUuid={w2.person.uuid} personName={w2.person.name} year={w2.tax_year} />
        )}
        <DetailLayout
          side={
            <>
              <KeyValueList title="W-2" items={facts} labels="whole" />
              {w2.notes && (
                <SectionCard label="Notes" padded>
                  <Text as="p" size="2" className="whitespace-pre-wrap">
                    {w2.notes}
                  </Text>
                </SectionCard>
              )}
              <W2DocumentsCard
                w2Uuid={w2.uuid}
                attachments={attachmentsQuery.data?.attachments ?? EMPTY_LIST}
                confirmAsync={confirmAsync}
                loading={attachmentsQuery.isLoading}
                loadError={
                  attachmentsQuery.isError && !attachmentsQuery.data
                    ? {
                        onRetry: () => void attachmentsQuery.refetch(),
                        retrying: attachmentsQuery.isFetching,
                      }
                    : undefined
                }
              />
            </>
          }
        >
          <Boxes w2={w2} />
        </DetailLayout>
      </PageStack>
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default W2DetailPage;
