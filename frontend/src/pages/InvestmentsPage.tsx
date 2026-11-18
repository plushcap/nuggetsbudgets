import React from 'react';
import { Link } from 'react-router-dom';
import { Button, DropdownMenu, Link as TextLink } from '@radix-ui/themes';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import toast from 'react-hot-toast';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import { eyebrowText } from '../components/Eyebrow';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import InvestmentsTabs from '../components/InvestmentsTabs';
import InvestmentsOverview from '../components/investments/InvestmentsOverview';
import Notice from '../components/Notice';
import { settingsPage, mayUseSettingsPage } from '../components/settingsAccess';
import { useAuth } from '../contexts/AuthContext';
import { useDataFreshnessQuery, useDividendHistoryQuery, useInvestmentsOverviewQuery } from '../hooks/queries/investments';
import { useRunPriceSyncMutation } from '../hooks/queries/organizations';
import { investmentKeys } from '../hooks/queries/keys';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { downloadCsv } from '../services/api/investments';
import { apiErrorMessage } from '../utils/errors';
import { logger } from '../utils/logger';

/** The day a year before `day` ('YYYY-MM-DD'): Feb 29 goes to Feb 28. */
const yearBefore = (day: string): string => {
  const [year = '', month = '', date = ''] = day.split('-');
  return `${String(Number(year) - 1).padStart(4, '0')}-${month}-${month === '02' && date === '29' ? '28' : date}`;
};

/** "1 holding", "3 holdings". */
const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** The six kinds of event, as the event pages' own tabs name them. */
const EVENTS = [
  { label: 'Buy', to: '/investments/buy' },
  { label: 'Sell', to: '/investments/sell' },
  { label: 'Dividend', to: '/investments/dividend' },
  { label: 'Fee', to: '/investments/fee' },
  { label: 'Price', to: '/investments/prices/add' },
  { label: 'Corporate action', to: '/investments/corporate-action' },
] as const;

/** What the data-health report counts as out of date, in words: "2 prices and 1 expense ratio". */
function staleText(prices: number, compositions: number, ratios: number): string {
  const parts = [
    prices > 0 && counted(prices, 'price', 'prices'),
    compositions > 0 && counted(compositions, 'fund composition', 'fund compositions'),
    ratios > 0 && counted(ratios, 'expense ratio', 'expense ratios'),
  ].filter((part): part is string => Boolean(part));
  const last = parts.pop() ?? '';
  return parts.length > 0 ? `${parts.join(', ')} and ${last}` : last;
}

const InvestmentsPage: React.FC = () => {
  const queryClient = useQueryClient();
  const { isDeploymentAdmin, tenantRole, orgRole, organizations, activeOrganization } = useAuth();
  const { data: overview, isLoading, isError, error, refetch, isFetching } = useInvestmentsOverviewQuery();
  const { data: freshness } = useDataFreshnessQuery();
  const priceSync = useRunPriceSyncMutation();
  // Dividends and interest over the last 12 months, by the household's day.
  const { today } = useHouseholdToday();
  const { data: dividends } = useDividendHistoryQuery(undefined, { start_date: yearBefore(today), end_date: today });

  const stalePrices = freshness?.summary.stale_price_count ?? 0;
  const staleCompositions = freshness?.summary.stale_composition_count ?? 0;
  const missingRatios = freshness?.summary.missing_expense_ratio_count ?? 0;
  const staleCount = stalePrices + staleCompositions + missingRatios;

  // Price sync is the organization's: whoever may open its settings page may run it from here.
  const orgUuid = activeOrganization?.uuid;
  const mayRefreshPrices =
    Boolean(orgUuid) && mayUseSettingsPage(settingsPage('price-sync'), { isDeploymentAdmin, tenantRole, orgRole, organizations: organizations ?? [] });

  const refreshPrices = async () => {
    if (!orgUuid) return;
    try {
      const result = await priceSync.mutateAsync(orgUuid);
      void queryClient.invalidateQueries({ queryKey: investmentKeys.all });
      if (result.status === 'error') toast.error('Prices could not be refreshed.');
      else if (result.prices_failed > 0)
        toast.success(`${counted(result.prices_updated, 'price', 'prices')} updated; ${result.prices_failed} could not be fetched.`);
      else toast.success(`${counted(result.prices_updated, 'price', 'prices')} updated.`);
    } catch (err) {
      logger.error({ err }, 'Price refresh failed');
      toast.error(apiErrorMessage(err, 'Prices could not be refreshed.'));
    }
  };

  const exportHoldings = async () => {
    try {
      await downloadCsv('/investments/export/holdings.csv', 'holdings.csv');
    } catch (err) {
      logger.error({ err }, 'CSV export failed');
      toast.error('Export failed');
    }
  };

  if (isError) {
    return (
      <PageContainer>
        <LoadError
          title="Investments didn't load"
          message="The portfolio's holdings didn't load. Nothing has changed; try again."
          error={error}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      </PageContainer>
    );
  }

  const accounts = overview?.accounts.length ?? 0;
  const subtitle = !overview
    ? undefined
    : [
        `${counted(accounts, 'investment account', 'investment accounts')}.`,
        freshness && staleCount === 0 ? 'Prices and fund data are up to date.' : '',
      ]
        .filter(Boolean)
        .join(' ');

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Investments', 'Beta')}
        title="Investments"
        subtitle={subtitle}
        actions={
          <>
            {mayRefreshPrices && (
              <Button size="3" variant="soft" color="gray" onClick={() => void refreshPrices()} loading={priceSync.isPending}>
                Refresh prices
              </Button>
            )}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                <Button size="3">
                  Record event
                  <ChevronDown size={16} aria-hidden="true" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                {EVENTS.map((event) => (
                  <DropdownMenu.Item key={event.to} asChild>
                    <Link to={event.to}>{event.label}</Link>
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          </>
        }
      />
      <PageStack roomy>
        <InvestmentsTabs />

        {staleCount > 0 && (
          <Notice tone="warn" title="Some investment data is out of date">
            {staleText(stalePrices, staleCompositions, missingRatios)} {staleCount === 1 ? 'needs' : 'need'} a refresh, so values and
            allocation may be off. {mayRefreshPrices ? 'Refresh prices here, or your AI agent can over MCP.' : 'Your AI agent can refresh them over MCP.'}{' '}
            <TextLink asChild weight="medium" underline="always">
              <Link to="/investments/freshness">Open data health</Link>
            </TextLink>
          </Notice>
        )}

        {isLoading || !overview ? (
          <PageLoader label="Loading portfolio…" />
        ) : (
          <InvestmentsOverview overview={overview} income={dividends?.total} onExport={() => void exportHoldings()} />
        )}
      </PageStack>
    </PageContainer>
  );
};

export default InvestmentsPage;
