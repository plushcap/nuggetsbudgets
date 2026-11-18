import React, { useMemo } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Flex, Grid } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { ACCOUNT_SUBTYPES, ACCOUNT_TYPE_LABELS, suggestedTaxTreatment, type TaxTreatment } from '@nuggets/shared';
import FormActions from '../FormActions';
import FormSection from '../FormSection';
import LinkCard from '../LinkCard';
import Notice from '../Notice';
import PageLoader from '../PageLoader';
import SettingsSection from '../SettingsSection';
import { withTypedDates } from '../forms/typedDates';
import { TaxSplitEditor } from '../retirement/TaxSplitEditor';
import { DateField, SelectField, choicesOf } from '../retirement/formParts';
import { TREATMENT_LABELS } from '../retirement/retirementText';
import { retirementErrorText } from '../retirement/retirementErrors';
import { useHouseholdPeopleQuery, useUpdateAccountRetirementFactsMutation } from '../../hooks/queries/retirement';
import { useHouseholdToday } from '../../hooks/useHouseholdToday';
import type { Account } from '../../services/api';
import type { AccountFactsFormData } from '../../types/forms';
import { EMPTY_LIST } from '../../utils/emptyList';
import { logger } from '../../utils/logger';
import { accountFactsBody, accountFactsChanged, accountFactsForm, accountFactsProblem, accountFactsSchema, effectiveTreatment, statementAgeHint } from './accountFacts';

/** Where per-plan figures are set: Retirement → Accounts. */
const RETIREMENT_ACCOUNTS_PATH = '/retirement?tab=accounts';

/** The account's kind as the pages name it: its subtype's label, else its type's. */
export function kindLabel(account: Pick<Account, 'subtype' | 'account_type'>): string {
  const subtype = ACCOUNT_SUBTYPES.find((s) => s.value.toLowerCase() === (account.subtype ?? '').trim().toLowerCase());
  return subtype?.label ?? (ACCOUNT_TYPE_LABELS as Readonly<Record<string, string>>)[account.account_type ?? ''] ?? account.account_type ?? 'account';
}

/** Whether the account holds Roth money: Roth, or mixed (a Roth part of a workplace plan). */
export const holdsRoth = (treatment: TaxTreatment): boolean => treatment === 'roth' || treatment === 'mixed';

/**
 * The Taxes & retirement tab's draft, kept by the page across its tabs: how withdrawals are taxed,
 * whose the account is, and a mixed account's split (PUT /accounts/:uuid/retirement). Seeded once
 * the household's people (the owner's choices) have loaded; `enabled` holds that request.
 */
export function useTaxesDraft(account: Account, enabled: boolean) {
  const people = useHouseholdPeopleQuery({ enabled });
  const householdPeople = people.data?.people ?? EMPTY_LIST;
  const saved = useMemo(
    () => (people.data ? accountFactsForm(account, people.data.people.find((p) => p.id === account.owner_person_id)?.uuid ?? null) : null),
    [people.data, account],
  );
  const form = useForm<AccountFactsFormData>({
    resolver: withTypedDates(zodResolver(accountFactsSchema)) as never,
    ...(saved ? { values: saved } : {}),
    resetOptions: { keepDirtyValues: true },
  });
  const watched = useWatch({ control: form.control }) as AccountFactsFormData;
  const current = saved ? { ...saved, ...watched } : null;
  const dirty = !!saved && !!current && accountFactsChanged(current, saved);
  const facts = useUpdateAccountRetirementFactsMutation();
  const suggested = suggestedTaxTreatment(account);
  const personId = (uuid: string) => householdPeople.find((p) => p.uuid === uuid)?.id ?? null;

  const save = async (): Promise<boolean> => {
    if (!current || !saved) return true;
    form.clearErrors();
    // Only this tab's fields: the treatment, the owner and a mixed account's split. The mix and its
    // date are the Investments tab's, checked there.
    const problem = accountFactsProblem({ ...current, asset_mix: saved.asset_mix, asset_mix_as_of: saved.asset_mix_as_of, use_look_through: saved.use_look_through }, suggested);
    const own = problem && (problem.field === 'tax_split' || problem.field === 'tax_split_as_of') ? problem : null;
    if (own) {
      form.setError(own.field, { message: own.message });
      toast.error(`Taxes not saved: ${own.message}`);
      return false;
    }
    const body = accountFactsBody(current, saved, suggested, personId);
    if (!body) return true;
    try {
      await facts.mutateAsync({ uuid: account.uuid, facts: body });
      form.reset(current, { keepDirtyValues: false });
      toast.success('Taxes saved');
      return true;
    } catch (error) {
      logger.error({ err: error, uuid: account.uuid }, 'Failed to save the account’s taxes');
      toast.error(retirementErrorText(error, 'Couldn’t save the taxes').message);
      return false;
    }
  };

  return {
    form,
    people,
    householdPeople,
    ready: saved !== null,
    dirty,
    summary: dirty ? 'You changed how this account is taxed or whose it is.' : undefined,
    save,
    // keepDirtyValues (the form's, for a refetch) would keep the edits: a discard puts back every field.
    discard: () => saved && form.reset(saved, { keepDirtyValues: false }),
    saving: facts.isPending,
  };
}

export type TaxesDraft = ReturnType<typeof useTaxesDraft>;

/**
 * Edit account → Taxes & retirement: how withdrawals are taxed (the kind's suggestion as the hint),
 * the owner, a mixed account's tax split, then links to the Roth basis and to Retirement → Accounts.
 */
const AccountTaxesTab: React.FC<{ account: Account; draft: TaxesDraft }> = ({ account, draft }) => {
  const { form } = draft;
  const { today } = useHouseholdToday();
  const [treatment, asOf] = useWatch({ control: form.control, name: ['tax_treatment', 'tax_split_as_of'] });
  if (draft.people.isError) return <Notice tone="danger" title="Couldn’t load the household’s people">Reload the page to try again.</Notice>;
  if (!draft.ready) return <PageLoader label="Loading the account’s taxes..." />;
  const suggested = suggestedTaxTreatment(account);
  const effective = effectiveTreatment({ tax_treatment: treatment ?? 'unset' }, suggested);
  const { errors } = form.formState;

  return (
    <Flex direction="column" gap="5">
      <SettingsSection title="How withdrawals are taxed">
        <FormSection>
          <SelectField
            control={form.control}
            name="tax_treatment"
            id="account-taxed-as"
            label="Taxed as"
            hint={`Suggested from the kind (${kindLabel(account)}): ${TREATMENT_LABELS[suggested]}.`}
            choices={[{ value: 'unset', label: `Suggested: ${TREATMENT_LABELS[suggested]}` }, ...choicesOf(TREATMENT_LABELS)]}
          />
          <SelectField
            control={form.control}
            name="owner_person"
            id="account-owner"
            label="Owner"
            hint="Someone in the household. The plan uses their age for withdrawals."
            choices={[{ value: 'none', label: 'No one' }, ...draft.householdPeople.map((p) => ({ value: p.uuid, label: p.name }))]}
          />
        </FormSection>
      </SettingsSection>
      {effective === 'mixed' && (
        <SettingsSection title="Tax split" description="The balance by source, from your statement.">
          <TaxSplitEditor control={form.control} name="tax_split" idPrefix="account-split" label="the balance" error={(errors.tax_split as { message?: string } | undefined)?.message} />
          <Grid columns={{ initial: '1', sm: '2' }}>
            <DateField
              control={form.control}
              name="tax_split_as_of"
              id="account-split-as-of"
              label="Statement date"
              latest={today}
              error={errors.tax_split_as_of}
              hint={asOf ? statementAgeHint(asOf, today, 'it') : 'The date of the statement the shares come from.'}
            />
          </Grid>
        </SettingsSection>
      )}
      <FormActions divider={false}>
        <Button size="3" variant="soft" color="gray" onClick={draft.discard} disabled={!draft.dirty || draft.saving}>
          Cancel
        </Button>
        <Button size="3" onClick={() => void draft.save()} loading={draft.saving} disabled={!draft.dirty}>
          Save taxes
        </Button>
      </FormActions>
      <Grid columns={{ initial: '1', sm: '2' }} gap="4">
        {holdsRoth(effective) && (
          <LinkCard
            to={`/accounts/${account.uuid}?tab=roth`}
            title="Roth basis"
            description="What’s been put in (contributions and conversions) is data, not a setting. It’s on the account page."
          />
        )}
        <LinkCard
          to={RETIREMENT_ACCOUNTS_PATH}
          title="Retirement → Accounts"
          description="Contributions, employer match and whether this account is in a plan are set per plan there."
        />
      </Grid>
    </Flex>
  );
};

export default AccountTaxesTab;
