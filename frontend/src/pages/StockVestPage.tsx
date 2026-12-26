import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { Link as TextLink, Text } from '@radix-ui/themes';
import { useStockVestQuery } from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { mediumDate } from '../utils/dateUtils';
import { grantName, sharesKept } from '../utils/stockGrants';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import PayRecordNotFound from '../components/payRecords/PayRecordNotFound';
import DetailLayout from '../components/DetailLayout';
import KeyValueList, { type KeyValueItem } from '../components/KeyValueList';
import ConfirmationDialog from '../components/ConfirmationDialog';
import Notice from '../components/Notice';
import RecordDocumentsCard from '../components/attachments/RecordDocumentsCard';
import VestFactsForm from '../components/stockGrants/VestFactsForm';
import VestStatusBadge from '../components/stockGrants/VestStatusBadge';
import { sharesText } from '../components/investments/LotsTable';
import { eyebrowText } from '../components/Eyebrow';
import { Money } from '../components/LedgerMoneyFormat';
import { useBreadcrumb } from '../components/shell/pageChrome';

/**
 * One vest of a stock grant: what it is or was worth, what happened that day (once it has come), its
 * paystub, and its documents, which go in the grant's folder.
 */
const StockVestPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const query = useStockVestQuery(uuid, { meta: { suppressErrorToast: true } });
  const { confirmAsync, dialogProps } = useConfirmation();
  const detail = query.data;
  const title = detail ? `${detail.grant.security.ticker} vest, ${mediumDate(detail.vest.vest_date)}` : undefined;
  const grantPath = detail ? `/paychecks/stock-grants/${detail.grant.uuid}` : '/paychecks/stock-grants';
  useBreadcrumb([{ label: 'Stock grants', to: '/paychecks/stock-grants' }, ...(detail ? [{ label: grantName(detail.grant), to: grantPath }] : [])], title);

  if (query.isError && !detail && errorStatus(query.error) !== 404) {
    return (
      <LoadError
        title="Couldn't load this vest"
        message={apiErrorMessage(query.error, 'The vest didn’t load. Try again in a moment.')}
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  if (!detail || !title) {
    return <PageContainer>{query.isLoading ? <PageLoader label="Loading vest…" /> : <PayRecordNotFound record="stockVest" />}</PageContainer>;
  }

  const { vest, grant } = detail;
  const kept = sharesKept(vest);
  const facts: KeyValueItem[] = [
    { label: 'Shares', value: sharesText(vest.shares) },
    ...(vest.status === 'forfeited'
      ? [{ label: 'Forfeited', value: vest.forfeited_on ? `Last day ${mediumDate(vest.forfeited_on)}` : 'Yes' }]
      : vest.status === 'upcoming'
        ? [
            { label: 'Before tax, at the latest price', value: <Money amount={vest.value} /> },
            { label: 'After withholding (estimate)', value: <Money amount={vest.value_after_withholding} /> },
          ]
        : [
            { label: 'Price per share', value: <Money amount={vest.price_per_share} /> },
            { label: 'Value that day', value: <Money amount={vest.value} /> },
            { label: 'Withheld for tax', value: vest.shares_withheld === null ? <Text color="gray">Not entered</Text> : `${sharesText(vest.shares_withheld)} shares` },
            ...(kept === null ? [] : [{ label: 'Kept', value: `${sharesText(kept)} shares`, valueNote: <Money amount={vest.value_after_withholding} /> }]),
          ]),
    ...(vest.paycheck
      ? [
          {
            label: 'Paystub',
            value: (
              <TextLink asChild>
                <Link to={`/paychecks/${vest.paycheck.uuid}`}>{mediumDate(vest.paycheck.pay_date)}</Link>
              </TextLink>
            ),
          },
        ]
      : []),
    ...(vest.holding_event
      ? [
          {
            label: 'Shares received',
            value: (
              <TextLink asChild>
                <Link to={`/accounts/${vest.holding_event.account.uuid}`}>{vest.holding_event.account.name}</Link>
              </TextLink>
            ),
            valueNote: mediumDate(vest.holding_event.event_date),
          },
        ]
      : []),
  ];

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Stock vest')}
        title={title}
        subtitle={`${grantName(grant)} · ${grant.person.name}`}
        badge={<VestStatusBadge status={vest.status} />}
        backPath={grantPath}
        backLabel="Back to the grant"
      />
      <PageStack>
        <DetailLayout
          side={
            <>
              <KeyValueList title="Vest" items={facts} />
              <RecordDocumentsCard kind="stock_vest" recordUuid={vest.uuid} confirmAsync={confirmAsync} />
            </>
          }
        >
          {vest.status === 'vested' ? (
            <VestFactsForm key={vest.uuid} detail={detail} />
          ) : vest.status === 'upcoming' ? (
            <Notice tone="info" title="Not yours yet">
              These shares become yours on {mediumDate(vest.vest_date)} if {grant.person.name} still works at {grant.employer.name}. Come back then to record the price and the shares withheld for tax. To change the day or the
              shares, edit the grant.
            </Notice>
          ) : (
            <Notice tone="neutral" title="Forfeited">
              The job ended before these shares vested. If that’s wrong, change the last day on the Stock grants page.
            </Notice>
          )}
        </DetailLayout>
      </PageStack>
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default StockVestPage;
