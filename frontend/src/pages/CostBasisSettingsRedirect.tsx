import React from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { Grid, Text } from '@radix-ui/themes';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import EmptyState from '../components/EmptyState';
import LinkCard from '../components/LinkCard';
import { useAccountsQuery } from '../hooks/queries/accounts';
import { holdsInvestments } from '../utils/accountKinds';
import { accountEditPath } from '../utils/accountPaths';
import { EMPTY_LIST } from '../utils/emptyList';

/**
 * `/investments/settings`, where the cost-basis settings were: they are each account's now (Edit
 * account → Investments). The address goes there: to the account it names (`?account=`), or the
 * ledger's one investment account; with several, a short page to choose one.
 */
const CostBasisSettingsRedirect: React.FC = () => {
  const [params] = useSearchParams();
  const named = params.get('account');
  const { data: accounts = EMPTY_LIST, isLoading } = useAccountsQuery(false);
  if (named) return <Navigate to={accountEditPath(named, 'investments')} replace />;
  const investments = accounts.filter(holdsInvestments);
  const [only] = investments;
  if (!isLoading && investments.length === 1 && only) return <Navigate to={accountEditPath(only.uuid, 'investments')} replace />;
  return (
    <PageContainer>
      <PageHeader eyebrow="Investments" title="Cost-basis settings" subtitle="Each account has its own: the default method, its overrides and DRIP. Choose an account." />
      <PageStack>
        {isLoading ? (
          <PageLoader label="Loading accounts..." />
        ) : investments.length === 0 ? (
          <EmptyState title="No investment accounts" description="An investment account’s cost-basis method is set on its Edit account page, under Investments." />
        ) : (
          <>
            <Text as="p" size="2" color="gray">
              The cost-basis method is an account’s setting now: Edit account → Investments.
            </Text>
            <Grid columns={{ initial: '1', sm: '2', lg: '3' }} gap="4">
              {investments.map((a) => (
                <LinkCard key={a.uuid} to={accountEditPath(a.uuid, 'investments')} title={a.name} description={a.institution_name ?? 'Investments'} />
              ))}
            </Grid>
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default CostBasisSettingsRedirect;
