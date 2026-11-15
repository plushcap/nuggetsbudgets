import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Button, Flex, Link, SegmentedControl, Select, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import PageHeader from '../components/PageHeader';
import InvestmentsTabs from '../components/InvestmentsTabs';
import SettingsSection from '../components/SettingsSection';
import FormSection, { FormField, ToggleField } from '../components/FormSection';
import Notice from '../components/Notice';
import { settingsPage, mayUseSettingsPage } from '../components/settingsAccess';
import { SMALL_TEXT } from '../components/templateStyles';
import { useAuth } from '../contexts/AuthContext';
import { useAccountsQuery } from '../hooks/queries/accounts';
import { useSecuritiesQuery, useSetCostBasisMethodMutation } from '../hooks/queries/investments';
import { logger } from '../utils/logger';
import { COST_BASIS_METHODS, COST_BASIS_METHOD_LABELS, type CostBasisMethod, accountGroup, accountType, costBasisMethod } from '@nuggets/shared';
import { apiErrorMessage } from '../utils/errors';
import { EMPTY_LIST } from '../utils/emptyList';
import PageContainer, { PageStack } from '../components/PageContainer';

/** What each method does, in a line. */
const METHOD_HINTS: Record<CostBasisMethod, string> = {
  fifo: 'A sale uses the oldest lots first. The method an account has until one is set.',
  lifo: 'A sale uses the newest lots first.',
  hifo: 'A sale uses the lots that cost the most first, for the smallest gain.',
  specific_id: 'You choose the lots at each sale.',
  average_cost: 'Every share costs the average of all the shares held.',
};

/** What a saved method covers: every security in the account, or one of them. */
type Scope = 'whole-account' | 'one-security';

const CostBasisSettingsPage: React.FC = () => {
  const { data: accounts = EMPTY_LIST, isSuccess: accountsLoaded } = useAccountsQuery();
  const { data: securities = EMPTY_LIST } = useSecuritiesQuery();
  const setMethod = useSetCostBasisMethodMutation();
  const { orgRole, tenantRole, isDeploymentAdmin, organizations, activeOrganization } = useAuth();
  // Price sync is the organization's: the link shows only to someone who may open it.
  const mayOpenPriceSync =
    Boolean(activeOrganization?.uuid) &&
    mayUseSettingsPage(settingsPage('price-sync'), { isDeploymentAdmin, tenantRole, orgRole, organizations: organizations ?? [] });

  const investmentAccounts = accounts.filter((a) => a.account_type === accountType.enum.investment || a.account_group === accountGroup.enum.investments);
  const [accountUuid, setAccountUuid] = useState('');
  const [scope, setScope] = useState<Scope>('whole-account');
  const [securityUuid, setSecurityUuid] = useState('');
  const [method, setMethodValue] = useState<CostBasisMethod>('fifo');
  const [dripEnabled, setDripEnabled] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const oneSecurity = scope === 'one-security';
  const canSubmit = !!accountUuid && (!oneSecurity || !!securityUuid);

  const onSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      await setMethod.mutateAsync({
        account_uuid: accountUuid,
        security_uuid: oneSecurity ? securityUuid : null,
        method,
        // Reinvestment is read per security (a dividend looks up its own security's setting).
        drip_enabled: oneSecurity && dripEnabled,
      });
      toast.success('Settings saved');
    } catch (err) {
      logger.error({ err }, 'Failed to save cost-basis settings');
      toast.error(apiErrorMessage(err, 'Failed to save settings'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Investments · Cost basis"
        title="Cost-basis settings"
        subtitle="Which lots a sale uses by default, per account or per security."
      />
      <PageStack>
        <InvestmentsTabs />
        <SettingsSection
          title="Default method"
          description="A security's own method wins over its account's. A change applies to sales recorded from now on: sales already recorded keep the lots they used."
          actions={
            <Button size="3" type="button" disabled={!canSubmit || submitting} loading={submitting} onClick={() => void onSubmit()}>
              Save
            </Button>
          }
        >
          <FormSection>
            <FormField
              label="Account"
              htmlFor="cost-basis-account"
              {...(accountsLoaded && investmentAccounts.length === 0 ? { hint: 'This ledger has no investment account yet.' } : {})}
            >
              <Select.Root size="3" value={accountUuid} onValueChange={setAccountUuid}>
                <Select.Trigger id="cost-basis-account" placeholder="Select an investment account" />
                <Select.Content>
                  {investmentAccounts.map((a) => (
                    <Select.Item key={a.uuid} value={a.uuid}>
                      {a.name}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </FormField>

            <FormField label="Scope" htmlFor="cost-basis-scope" labelId="cost-basis-scope-label" span="full">
              <Flex>
                <SegmentedControl.Root
                  size="3"
                  aria-labelledby="cost-basis-scope-label"
                  value={scope}
                  onValueChange={(value) => setScope(value as Scope)}
                >
                  <SegmentedControl.Item value="whole-account">Whole account</SegmentedControl.Item>
                  <SegmentedControl.Item value="one-security">One security</SegmentedControl.Item>
                </SegmentedControl.Root>
              </Flex>
            </FormField>

            {oneSecurity && (
              <FormField label="Security" htmlFor="cost-basis-security">
                <Select.Root size="3" value={securityUuid} onValueChange={setSecurityUuid}>
                  <Select.Trigger id="cost-basis-security" placeholder="Select a security" />
                  <Select.Content>
                    {securities.map((s) => (
                      <Select.Item key={s.uuid} value={s.uuid}>
                        {s.ticker}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </FormField>
            )}

            <FormField label="Method" htmlFor="cost-basis-method" hint={METHOD_HINTS[method]}>
              <Select.Root size="3" value={method} onValueChange={(v) => setMethodValue(v as CostBasisMethod)}>
                <Select.Trigger id="cost-basis-method" />
                <Select.Content>
                  {COST_BASIS_METHODS.map((m) => (
                    <Select.Item key={m} value={m}>
                      {COST_BASIS_METHOD_LABELS[m]}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </FormField>

            <ToggleField
              id="cost-basis-drip"
              label="Reinvest dividends (DRIP)"
              hint={
                oneSecurity
                  ? 'A dividend recorded for this security in this account buys more shares of it.'
                  : 'Reinvestment is set security by security: choose “One security” to turn it on.'
              }
              checked={oneSecurity && dripEnabled}
              onCheckedChange={setDripEnabled}
              disabled={!oneSecurity}
            />
          </FormSection>
          {method === costBasisMethod.enum.average_cost && (
            <Notice tone="warn">
              Average cost is IRS-restricted to funds and is hard to change once elected — confirm before applying.
            </Notice>
          )}
        </SettingsSection>
        {mayOpenPriceSync && (
          <Text as="p" color="gray" className={SMALL_TEXT}>
            The daily prices these holdings are valued at are the organization&apos;s:{' '}
            <Link asChild>
              <RouterLink to="/settings/price-sync">Price sync</RouterLink>
            </Link>
            .
          </Text>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default CostBasisSettingsPage;
