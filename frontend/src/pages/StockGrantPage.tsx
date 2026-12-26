import React from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, Table, Text } from '@radix-ui/themes';
import { Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useDeleteStockGrantMutation, useStockGrantQuery } from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { mediumDate } from '../utils/dateUtils';
import { logger } from '../utils/logger';
import { grantName } from '../utils/stockGrants';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import PayRecordNotFound from '../components/payRecords/PayRecordNotFound';
import DetailLayout from '../components/DetailLayout';
import KeyValueList from '../components/KeyValueList';
import SectionCard from '../components/SectionCard';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import ConfirmationDialog from '../components/ConfirmationDialog';
import RecordDocumentsCard from '../components/attachments/RecordDocumentsCard';
import PricesCard from '../components/stockGrants/PricesCard';
import VestStatusBadge from '../components/stockGrants/VestStatusBadge';
import { sharesText } from '../components/investments/LotsTable';
import { eyebrowText } from '../components/Eyebrow';
import { Money } from '../components/LedgerMoneyFormat';
import { rowClick } from '../components/StretchedLink';
import { useBreadcrumb } from '../components/shell/pageChrome';

/** One stock grant: its vests by day, then its facts, its stock's price, its notes and its documents. */
const StockGrantPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const navigate = useNavigate();
  const query = useStockGrantQuery(uuid, { meta: { suppressErrorToast: true } });
  const remove = useDeleteStockGrantMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const grant = query.data?.grant;
  useBreadcrumb([{ label: 'Stock grants', to: '/paychecks/stock-grants' }], grant ? grantName(grant) : undefined);

  if (query.isError && !query.data && errorStatus(query.error) !== 404) {
    return (
      <LoadError
        title="Couldn't load this stock grant"
        message={apiErrorMessage(query.error, 'The stock grant didn’t load. Try again in a moment.')}
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  if (!query.data || !grant) {
    return <PageContainer>{query.isLoading ? <PageLoader label="Loading stock grant…" /> : <PayRecordNotFound record="stockGrant" />}</PageContainer>;
  }

  const requestDelete = async () => {
    const confirmed = await confirmAsync({
      title: 'Delete stock grant',
      message: `Delete the ${grantName(grant)}, with its vests and what is recorded on them? Its documents stay in Documents, and shares already in Investments stay there. If you left the job, record your last day instead. This can’t be undone.`,
      confirmText: 'Delete',
      variant: 'danger',
      icon: <Trash2 size={24} />,
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(grant.uuid);
      toast.success('Stock grant deleted');
      navigate('/paychecks/stock-grants');
    } catch (error) {
      logger.error({ err: error, grantUuid: grant.uuid }, 'Failed to delete stock grant');
      toast.error(apiErrorMessage(error, 'Failed to delete the stock grant'));
    }
  };

  const editPath = `/paychecks/stock-grants/${grant.uuid}/edit`;
  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Stock grant')}
        title={grantName(grant)}
        subtitle={`${grant.person.name} · ${grant.employer.name}`}
        backPath="/paychecks/stock-grants"
        backLabel="Back to stock grants"
        actions={
          <>
            <Button size="3" variant="soft" color="red" onClick={() => void requestDelete()} loading={remove.isPending}>
              Delete
            </Button>
            <Button size="3" asChild>
              <Link to={editPath}>Edit</Link>
            </Button>
          </>
        }
      />
      <PageStack>
        <DetailLayout
          side={
            <>
              <KeyValueList
                title="Grant"
                items={[
                  { label: 'Shares granted', value: sharesText(grant.shares) },
                  { label: 'Vested', value: sharesText(grant.vested_shares) },
                  { label: 'Still to vest', value: sharesText(grant.upcoming_shares) },
                  ...(grant.forfeited_shares > 0 ? [{ label: 'Forfeited', value: sharesText(grant.forfeited_shares) }] : []),
                  ...(grant.unscheduled_shares > 0 ? [{ label: 'Without a vest date', value: sharesText(grant.unscheduled_shares) }] : []),
                  { label: 'Grant number', value: grant.grant_number ?? <Text color="gray">Not entered</Text> },
                ]}
              />
              <PricesCard ticker={grant.security.ticker} price={query.data.price} />
              {grant.notes && (
                <SectionCard label="Notes" padded>
                  <Text as="p" size="2" className="whitespace-pre-wrap">
                    {grant.notes}
                  </Text>
                </SectionCard>
              )}
              <RecordDocumentsCard kind="stock_grant" recordUuid={grant.uuid} confirmAsync={confirmAsync} />
            </>
          }
        >
          <TableCard
            title="Vests"
            minWidth="0"
            empty={
              grant.vests.length === 0 ? (
                <EmptyState
                  bare
                  title="No vests yet"
                  description="Add the grant’s vesting schedule, so the plan knows when its shares become yours."
                  action={
                    <Button asChild>
                      <Link to={editPath}>Add the vests</Link>
                    </Button>
                  }
                />
              ) : undefined
            }
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Day</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">Shares</Table.ColumnHeaderCell>
                <MoneyHeaderCell>Value</MoneyHeaderCell>
                <Table.ColumnHeaderCell className="max-sm:hidden">Status</Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {grant.vests.map((vest) => {
                const to = `/paychecks/stock-vests/${vest.uuid}`;
                return (
                  <TableRow key={vest.uuid} align="center" onClick={rowClick(() => navigate(to))}>
                    <Table.RowHeaderCell>
                      <RowLink to={to}>{mediumDate(vest.vest_date)}</RowLink>
                    </Table.RowHeaderCell>
                    <Table.Cell justify="end">{sharesText(vest.shares)}</Table.Cell>
                    <MoneyCell>
                      <Money amount={vest.value} />
                    </MoneyCell>
                    <Table.Cell className="max-sm:hidden">
                      <VestStatusBadge status={vest.status} />
                    </Table.Cell>
                  </TableRow>
                );
              })}
            </Table.Body>
          </TableCard>
        </DetailLayout>
      </PageStack>
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default StockGrantPage;
