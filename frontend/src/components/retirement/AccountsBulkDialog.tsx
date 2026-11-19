import React from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Button, Dialog, Flex, Grid } from '@radix-ui/themes';
import type { RetirementAccountsBulkBody, RetirementModelAccountMeta } from '@nuggets/shared';
import FormActions from '../FormActions';
import { FORM_GRID } from '../FormSection';
import { useFormReset } from '../../hooks/useFormReset';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import { useBulkRetirementAccountsMutation } from '../../hooks/queries/retirement';
import { createDefaultBulkRetirementAccountsForm, type BulkRetirementAccountsFormData } from '../../types/forms';
import { errorResponseData } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { listed } from '../investments/reportFigures';
import { AmountField, SelectField, TextNumberField, amountText, amountValue, numberText, type Choice } from './formParts';
import { retirementErrorText } from './retirementErrors';
import { namesText } from './SpendingBulkDialog';

/** "1 account", "3 accounts". */
export const accountsText = (n: number): string => `${n} ${n === 1 ? 'account' : 'accounts'}`;

const KEEP: Choice = { value: 'keep', label: 'Leave each account’s as it is' };

const bulkSchema = z
  .object({
    included: z.enum(['keep', 'include', 'leave_out']),
    contribution_kind: z.enum(['keep', 'amount', 'percent']),
    annual_contribution: amountValue('Your contributions', { optional: true }),
    contribution_percent: numberText('Your contributions', 0, 100, { decimals: 2, optional: true }),
    employer_kind: z.enum(['keep', 'amount']),
    annual_employer_contribution: amountValue('Employer contributions', { optional: true }),
  })
  .refine((v) => v.contribution_kind !== 'percent' || v.contribution_percent.trim() !== '', { message: 'Give the percent of salary.', path: ['contribution_percent'] })
  .refine((v) => v.contribution_kind !== 'amount' || v.annual_contribution !== null, { message: 'Give the amount a year (0 for none).', path: ['annual_contribution'] })
  .refine((v) => v.employer_kind !== 'amount' || v.annual_employer_contribution !== null, { message: 'Give the amount a year (0 for none).', path: ['annual_employer_contribution'] });

type Settings = RetirementAccountsBulkBody['settings'];

/**
 * The settings the form sets, as the bulk PUT takes them: inclusion; the member's contribution as
 * one choice (an amount sends no percent, a percent no amount, as the single dialog sends them);
 * the employer's fixed amount. Nothing for a field left as each account has it.
 */
export function bulkSettingsOf(values: BulkRetirementAccountsFormData): Settings {
  const settings: Settings = {};
  if (values.included !== 'keep') settings.included = values.included === 'include';
  if (values.contribution_kind === 'amount') {
    settings.annual_contribution = amountText(values.annual_contribution) ?? '0.00';
    settings.contribution_percent = null;
  } else if (values.contribution_kind === 'percent') {
    settings.annual_contribution = '0.00';
    settings.contribution_percent = values.contribution_percent.trim();
  }
  if (values.employer_kind === 'amount') settings.annual_employer_contribution = amountText(values.annual_employer_contribution) ?? '0.00';
  return settings;
}

interface AccountsBulkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The accounts selected, in the table's order. */
  accounts: readonly RetirementModelAccountMeta[];
  /** Every account of the plan, to name one a refusal says the limit would push out. */
  allAccounts: readonly RetirementModelAccountMeta[];
  planUuid: string;
  isScenario: boolean;
  /** Called once the settings are saved, to clear the selection. */
  onDone: () => void;
}

/**
 * The same settings for the selected accounts, in one request (all or none): in or out of the plan,
 * the member's contributions, the employer's amount. Each starts as "Leave each account’s as it is"
 * and only what is set is sent; a scenario stores just those as its changes.
 */
const AccountsBulkDialog: React.FC<AccountsBulkDialogProps> = ({ open, onOpenChange, accounts, allAccounts, planUuid, isScenario, onDone }) => {
  const put = useBulkRetirementAccountsMutation();
  const focus = useReturnFocus();
  const initial = createDefaultBulkRetirementAccountsForm();
  const { control, handleSubmit, reset, formState, setError } = useForm<BulkRetirementAccountsFormData>({
    defaultValues: initial,
    resolver: zodResolver(bulkSchema) as never,
  });
  useFormReset(reset, initial, [open]);
  const [contributionKind, employerKind] = useWatch({ control, name: ['contribution_kind', 'employer_kind'] });
  const { errors } = formState;
  const id = (name: string) => `bulk-accounts-${name}`;
  const count = accountsText(accounts.length);
  const nameOf = (uuid: unknown) => allAccounts.find((meta) => meta.account_uuid === uuid)?.name;

  const onSubmit = async (values: BulkRetirementAccountsFormData) => {
    const settings = bulkSettingsOf(values);
    if (Object.keys(settings).length === 0) {
      setError('included', { message: 'Choose at least one thing to change.' });
      return;
    }
    try {
      const result = await put.mutateAsync({ planUuid, data: { account_uuids: accounts.map((meta) => meta.account_uuid), settings } });
      toast.success(`${accountsText(result.saved)} saved`);
      onDone();
      onOpenChange(false);
    } catch (err) {
      logger.error({ err }, 'Failed to save retirement accounts in bulk');
      // A refusal names the account it stopped at, and the limit's the accounts it would push out: nothing was saved.
      const data = errorResponseData(err);
      const refused = nameOf(data?.account_uuid);
      const pushed = (Array.isArray(data?.pushed_account_uuids) ? data.pushed_account_uuids : []).map(nameOf).filter((name): name is string => name !== undefined);
      const message = retirementErrorText(err, 'Couldn’t save them').message;
      const pushedText = pushed.length > 0 ? ` It would leave out ${listed(pushed)}.` : '';
      toast.error(`${refused ? `${refused}: ` : ''}${message}${pushedText} Nothing was saved.`);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="600px" {...focus.contentProps}>
        <Dialog.Title>Change {count}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {namesText(accounts)}. Only what you change here is set
          {isScenario ? ' in this scenario; the rest keeps following the base plan' : ''}.
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <SelectField
              control={control}
              name="included"
              id={id('included')}
              label="In the plan"
              choices={[KEEP, { value: 'include', label: 'Include' }, { value: 'leave_out', label: 'Leave out' }]}
              error={errors.included}
            />
            <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
              <SelectField
                control={control}
                name="contribution_kind"
                id={id('contribution-kind')}
                label="How you add"
                choices={[KEEP, { value: 'amount', label: 'An amount a year' }, { value: 'percent', label: 'A percent of salary' }]}
              />
              {contributionKind === 'amount' && (
                <AmountField
                  control={control}
                  name="annual_contribution"
                  id={id('contribution')}
                  label="Your contributions"
                  unit="/ year"
                  hint="For each account, in today’s dollars, within the IRS limits."
                  error={errors.annual_contribution}
                />
              )}
              {contributionKind === 'percent' && (
                <TextNumberField
                  control={control}
                  name="contribution_percent"
                  id={id('contribution-percent')}
                  label="Your contributions"
                  unit="% of salary"
                  hint="Of each account’s owner’s salary each year."
                  error={errors.contribution_percent}
                />
              )}
            </Grid>
            <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
              <SelectField control={control} name="employer_kind" id={id('employer-kind')} label="Employer adds" choices={[KEEP, { value: 'amount', label: 'A fixed amount a year' }]} />
              {employerKind === 'amount' && (
                <AmountField
                  control={control}
                  name="annual_employer_contribution"
                  id={id('employer')}
                  label="Employer contributions"
                  unit="/ year"
                  hint="For each account, in today’s dollars. A match is set on each."
                  error={errors.annual_employer_contribution}
                />
              )}
            </Grid>
            <FormActions>
              <Dialog.Close>
                <Button type="button" size="3" variant="soft" color="gray">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button type="submit" size="3" loading={formState.isSubmitting}>
                Apply to {count}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default AccountsBulkDialog;
