import React, { useMemo, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { useForm, useWatch } from 'react-hook-form';
import { Button, Flex, Grid, Link, SegmentedControl, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { TAX_TREATMENTS, isTaxAdvantaged, suggestedTaxTreatment, type CostBasisMethod, type CostBasisMethods } from '@nuggets/shared';
import FormActions from '../FormActions';
import { ToggleField } from '../FormSection';
import PageLoader from '../PageLoader';
import Notice from '../Notice';
import SettingsSection from '../SettingsSection';
import { MethodRadioCards } from '../investments/MethodRadioCards';
import CostBasisOverrideDialog, { type OverrideSecurity } from '../investments/CostBasisOverrideDialog';
import { methodLabel, untaxedAccountPhrase } from '../investments/costBasisText';
import { AssetMixEditor, mixForm, mixFormEmpty, mixFormProblem, mixOf } from '../retirement/AssetMixEditor';
import { DateField } from '../retirement/formParts';
import { useAccountAllocationQuery } from '../../hooks/queries/accounts';
import { useCostBasisMethodsQuery, useRemoveCostBasisOverrideMutation, useSetCostBasisMethodMutation } from '../../hooks/queries/investments';
import { useUpdateAccountRetirementFactsMutation } from '../../hooks/queries/retirement';
import { useConfirmation } from '../../hooks/useConfirmation';
import { useHouseholdToday } from '../../hooks/useHouseholdToday';
import type { Account } from '../../services/api';
import type { AssetMixFormData } from '../../types/forms';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { oneOf } from '../../utils/vocabularyOptions';
import ConfirmationDialog from '../ConfirmationDialog';

/** Edit account → Investments, as its form holds it. */
interface InvestmentsFormData {
  method: CostBasisMethod;
  drip_enabled: boolean;
  /** Where the account's allocation comes from. */
  source: 'look_through' | 'typed';
  asset_mix: AssetMixFormData;
  asset_mix_as_of: string;
}

const savedValues = (account: Account, methods: CostBasisMethods): InvestmentsFormData => ({
  method: methods.method,
  drip_enabled: methods.drip_enabled,
  source: account.use_look_through ? 'look_through' : 'typed',
  asset_mix: mixForm(account.asset_mix),
  asset_mix_as_of: account.asset_mix_as_of ?? '',
});

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The account's tax treatment, or the suggestion for its kind. */
export const treatmentOf = (account: Account) => oneOf(TAX_TREATMENTS, account.tax_treatment) ?? suggestedTaxTreatment(account);

/**
 * The Investments tab's draft, kept by the page across its tabs: the default method and DRIP
 * (POST /investments/cost-basis-method), and the allocation's source and typed mix
 * (PUT /accounts/:uuid/retirement). `enabled` holds the requests until the tab is opened.
 */
export function useInvestmentsDraft(account: Account, enabled: boolean) {
  const methods = useCostBasisMethodsQuery(enabled ? account.uuid : undefined);
  const saved = useMemo(() => (methods.data ? savedValues(account, methods.data) : null), [account, methods.data]);
  const form = useForm<InvestmentsFormData>({ ...(saved ? { values: saved } : {}), resetOptions: { keepDirtyValues: true } });
  const watched = useWatch({ control: form.control }) as InvestmentsFormData;
  const current = saved ? { ...saved, ...watched } : null;
  const methodChanged = !!saved && !!current && (current.method !== saved.method || current.drip_enabled !== saved.drip_enabled);
  const allocationChanged = !!saved && !!current && (current.source !== saved.source || !same(current.asset_mix, saved.asset_mix) || current.asset_mix_as_of !== saved.asset_mix_as_of);
  const setMethod = useSetCostBasisMethodMutation();
  const facts = useUpdateAccountRetirementFactsMutation();

  /** Saves what changed; false when a check refused it (said beside the field) or the server did (a toast). */
  const save = async (): Promise<boolean> => {
    if (!current || !saved) return true;
    form.clearErrors();
    if (allocationChanged && current.source === 'typed') {
      const problem = mixFormProblem(current.asset_mix) ?? (mixFormEmpty(current.asset_mix) ? 'Give the stock, bond and cash shares from the statement.' : null);
      if (problem) {
        form.setError('asset_mix', { message: problem });
        toast.error(`Investments not saved: ${problem}`);
        return false;
      }
      if (!current.asset_mix_as_of) {
        form.setError('asset_mix_as_of', { message: 'Give the statement’s date.' });
        toast.error('Investments not saved: give the statement’s date.');
        return false;
      }
    }
    try {
      if (methodChanged) {
        await setMethod.mutateAsync({ account_uuid: account.uuid, security_uuid: null, method: current.method, drip_enabled: current.drip_enabled });
      }
      if (allocationChanged) {
        await facts.mutateAsync({
          uuid: account.uuid,
          facts:
            current.source === 'look_through'
              ? { use_look_through: true }
              : { use_look_through: false, asset_mix: mixOf(current.asset_mix), asset_mix_as_of: current.asset_mix_as_of },
        });
      }
      form.reset(current, { keepDirtyValues: false });
      if (methodChanged || allocationChanged) toast.success('Investments saved');
      return true;
    } catch (error) {
      logger.error({ err: error, uuid: account.uuid }, 'Failed to save the account’s investments');
      toast.error(apiErrorMessage(error, 'Failed to save the investments'));
      return false;
    }
  };

  const discard = () => {
    // keepDirtyValues (the form's, for a refetch) would keep the edits: a discard puts back every field.
    if (saved) form.reset(saved, { keepDirtyValues: false });
  };

  const summary =
    methodChanged && current && saved && current.method !== saved.method
      ? `You changed the default cost-basis method to ${methodLabel(current.method)}.`
      : methodChanged
        ? 'You changed dividend reinvestment.'
        : allocationChanged
          ? 'You changed where the allocation comes from.'
          : undefined;

  return {
    form,
    methods,
    dirty: methodChanged || allocationChanged,
    summary,
    save,
    discard,
    saving: setMethod.isPending || facts.isPending,
  };
}

export type InvestmentsDraft = ReturnType<typeof useInvestmentsDraft>;

interface AccountInvestmentsTabProps {
  account: Account;
  draft: InvestmentsDraft;
}

/**
 * Edit account → Investments: Selling (the default method, taxable accounts only, and DRIP),
 * Allocation (look-through of the holdings, or a mix typed from a statement), the per-security
 * overrides, and a link to the account's holdings.
 */
const AccountInvestmentsTab: React.FC<AccountInvestmentsTabProps> = ({ account, draft }) => {
  const { form, methods } = draft;
  const allocation = useAccountAllocationQuery(account.uuid);
  const remove = useRemoveCostBasisOverrideMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const { today } = useHouseholdToday();
  const [editing, setEditing] = useState<OverrideSecurity | 'add' | null>(null);
  const [source, method, drip] = useWatch({ control: form.control, name: ['source', 'method', 'drip_enabled'] }) as [InvestmentsFormData['source'], CostBasisMethod, boolean];

  if (methods.isError) return <Notice tone="danger" title="Couldn’t load the account’s cost-basis method">Reload the page to try again.</Notice>;
  const loaded = methods.data;
  if (!loaded) return <PageLoader label="Loading investments..." />;
  const treatment = treatmentOf(account);
  // The one rule (isTaxAdvantaged): a sale in a traditional, Roth, HSA, 529 or pension account isn't taxed.
  const taxed = !isTaxAdvantaged(account);
  const overrides = loaded.securities;
  const followers = (allocation.data?.holdings ?? []).filter((h) => !overrides.some((o) => o.security_uuid === h.security_uuid));

  const removeOverride = async (security: { security_uuid: string; ticker: string }) => {
    const ok = await confirmAsync({
      title: `Remove ${security.ticker}’s own method?`,
      message: `It sells by the account’s method (${methodLabel(loaded.method)}) from now on. Sales already recorded keep their lots.`,
      confirmText: 'Remove',
      variant: 'warning',
    });
    if (!ok) return;
    try {
      await remove.mutateAsync({ account: account.uuid, security: security.security_uuid });
      toast.success(`${security.ticker} sells by the account’s method`);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to remove the override'));
    }
  };

  return (
    <Flex direction="column" gap="5">
      <SettingsSection
        title="Selling"
        description={taxed ? 'Which lots a sale uses. Changing the method affects future sales only.' : 'How sales and dividends are handled here.'}
      >
        {taxed ? (
          <Flex direction="column" gap="2">
            <Text as="div" size="2" weight="medium" id="default-method-label">
              Default cost-basis method
            </Text>
            <MethodRadioCards<CostBasisMethod>
              label="Default cost-basis method"
              value={method}
              onValueChange={(next) => form.setValue('method', next, { shouldDirty: true })}
            />
          </Flex>
        ) : (
          <Text as="p" size="2">
            No cost-basis method to choose: in {untaxedAccountPhrase(treatment)} account a sale isn’t taxed, so the method changes nothing.
          </Text>
        )}
        <ToggleField
          id="account-drip"
          label="Reinvest dividends (DRIP)"
          hint="A dividend buys more of the same security, as a new lot. A security with its own setting keeps it."
          checked={drip}
          onCheckedChange={(checked) => form.setValue('drip_enabled', checked, { shouldDirty: true })}
        />
      </SettingsSection>

      <SettingsSection title="Allocation" description="Where this account’s stock, bond and cash split comes from. Retirement and the account page both use it.">
        <Flex>
          <SegmentedControl.Root
            size="2"
            value={source}
            onValueChange={(value) => form.setValue('source', value === 'typed' ? 'typed' : 'look_through', { shouldDirty: true })}
            aria-label="Where the allocation comes from"
          >
            <SegmentedControl.Item value="look_through">Look-through of holdings</SegmentedControl.Item>
            <SegmentedControl.Item value="typed">Typed from a statement</SegmentedControl.Item>
          </SegmentedControl.Root>
        </Flex>
        {source === 'look_through' ? (
          <Text as="p" size="2">
            Worked out from the holdings and each fund’s composition. Cash is the balance not in a holding. A fund with no composition counts as
            Unknown until it has one.{allocation.data && !allocation.data.has_holdings ? ' This account has no priced holdings yet, so the typed mix is used until it does.' : ''}
          </Text>
        ) : (
          <Grid columns={{ initial: '1', sm: '4fr 1fr' }} gap="3" align="start">
            <AssetMixEditor control={form.control} name="asset_mix" idPrefix="account-mix" error={(form.formState.errors.asset_mix as { message?: string } | undefined)?.message} />
            <DateField control={form.control} name="asset_mix_as_of" id="account-mix-as-of" label="Statement date" latest={today} error={form.formState.errors.asset_mix_as_of} />
          </Grid>
        )}
      </SettingsSection>

      <SettingsSection
        title="Per-security overrides"
        description="A security that sells by a different method in this account."
        headerAction={
          <Button size="2" variant="soft" color="gray" onClick={() => setEditing('add')} disabled={followers.length === 0}>
            Add override
          </Button>
        }
      >
        {overrides.length === 0 ? (
          <Text as="p" size="2" color="gray">
            None. Every security here sells by the account’s method.
          </Text>
        ) : (
          <Flex asChild direction="column" m="0" p="0">
            <ul className="list-none">
              {overrides.map((o) => (
                <Flex asChild key={o.security_uuid} justify="between" align="center" gap="3" wrap="wrap" py="2" className="border-b border-[var(--gray-4)] last:border-b-0">
                  <li>
                    <Flex direction="column" minWidth="0">
                      <Text size="2">
                        <Text weight="bold">{o.ticker}</Text> <Text color="gray">· {o.name}</Text>
                      </Text>
                      <Text size="1" color="gray">
                        {methodLabel(o.method)} (the account sells by {methodLabel(loaded.method)})
                      </Text>
                    </Flex>
                    <Flex gap="2">
                      <Button size="2" variant="soft" color="gray" onClick={() => setEditing({ uuid: o.security_uuid, ticker: o.ticker, method: o.method, dripEnabled: o.drip_enabled })}>
                        Change
                      </Button>
                      <Button size="2" variant="soft" color="red" onClick={() => void removeOverride(o)}>
                        Remove
                      </Button>
                    </Flex>
                  </li>
                </Flex>
              ))}
            </ul>
          </Flex>
        )}
      </SettingsSection>

      <Flex justify="between" align="center" gap="3" wrap="wrap">
        <Link asChild underline="always" weight="medium">
          <RouterLink to={`/accounts/${account.uuid}`}>See holdings and allocation →</RouterLink>
        </Link>
        <FormActions divider={false}>
          <Button size="3" variant="soft" color="gray" onClick={draft.discard} disabled={!draft.dirty || draft.saving}>
            Cancel
          </Button>
          <Button size="3" onClick={() => void draft.save()} loading={draft.saving} disabled={!draft.dirty}>
            Save investments
          </Button>
        </FormActions>
      </Flex>

      {editing && (
        <CostBasisOverrideDialog
          onClose={() => setEditing(null)}
          accountUuid={account.uuid}
          accountName={account.name}
          accountMethod={loaded.method}
          accountDrip={loaded.drip_enabled}
          {...(editing === 'add'
            ? { choices: followers.map((h) => ({ uuid: h.security_uuid, ticker: h.ticker, name: h.name })) }
            : { security: editing })}
        />
      )}
      <ConfirmationDialog {...dialogProps} />
    </Flex>
  );
};

export default AccountInvestmentsTab;

