import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { type UseFormReturn, Controller } from 'react-hook-form';
import { Box, Flex, Link, Text, TextField, Select, TextArea } from '@radix-ui/themes';
import CurrencyInput from '../CurrencyInput';
import FormSection, { FormField, ToggleField, fieldHintId } from '../FormSection';
import { SMALL_TEXT, scaled } from '../templateStyles';
import FormSelectRoot from './FormSelectRoot';
import { fieldErrorProps } from './FieldError';
import { optionalAmountInput } from './optionalAmount';
import RadixIconPicker from '../RadixIconPicker';
import type { Institution } from '../../services/api';
import { ACCOUNT_GROUP_LABELS, ACCOUNT_SUBTYPES, assetType } from '@nuggets/shared';
import {
  ACCOUNT_GROUP_CHOICES,
  ACCOUNT_KIND_SECTIONS,
  accountKindOf,
  groupAfterKindChange,
  groupFollowsKind,
  groupIsChosen,
  kindKey,
  storedKindLabel,
} from '../../utils/accountKinds';

/**
 * Account form shape + defaults, co-located with the shared fields component.
 *
 * Create and edit share one form shape. The add form shows the fields POST /accounts
 * keeps (it has no subtype, sort order, month-end rule or default counterparty: those are
 * the edit form's). The photo is a File the page holds (`imageSlot`). On the edit page these
 * fields are its Details tab; the envelope account, the month-end rule and the default
 * counterparty are its Budgeting tab (AccountBudgetingFields), and the bank connection and the
 * hide / close actions are sections of their own, each with its own save.
 */
export interface AccountFormData {
  name: string;
  type: string; // 'Asset' | 'Liability'
  account_type: string;
  account_group: string;
  subtype?: string | null;
  institution_id?: number | null;
  account_number?: string | null;
  routing_number?: string | null;
  /** The bank's page to download statements from. */
  statements_url?: string | null | undefined;
  /** The steps to download them there. */
  statement_instructions?: string | null | undefined;
  initial_balance: number;
  notes?: string | null;
  instructions?: string | null;
  icon: string;
  custom_sort?: number | null;
  close_account: boolean;
  hide_transactions: boolean;
  hide_account: boolean;
  exclude_account_balance: boolean;
  is_envelope_account: boolean;
  require_zero_balance: boolean;
  default_pay_from_account_id?: number | null;
  account_image?: File | string | null;
  // SimpleFin import settings (edit-only UI, but part of the form state there).
  import_account_id?: string | undefined;
  import_enabled?: boolean;
  import_account_rebalance?: boolean;
  import_auto_match_merchants?: boolean;
  import_auto_assign_budget_period?: boolean;
  import_auto_assign_budget_item?: boolean;
  import_auto_review?: boolean;
  import_default_assigned_to?: number | undefined;
}

export const createDefaultAccountForm = (): AccountFormData => ({
  name: '',
  type: 'Asset',
  account_type: 'checking',
  account_group: 'cash',
  subtype: '',
  institution_id: null,
  account_number: '',
  routing_number: '',
  statements_url: '',
  statement_instructions: '',
  initial_balance: 0,
  notes: '',
  instructions: '',
  icon: 'CreditCard',
  custom_sort: null,
  close_account: false,
  hide_transactions: false,
  hide_account: false,
  exclude_account_balance: false,
  is_envelope_account: false,
  require_zero_balance: false,
  default_pay_from_account_id: null,
  account_image: null,
  import_enabled: false,
  import_account_rebalance: false,
  import_auto_match_merchants: true,
});

/**
 * The fields a refused save names in its toast, by their labels on the form. The class and
 * the account type are the one "Type" picker's.
 */
export const ACCOUNT_FIELD_LABELS: Partial<Record<keyof AccountFormData, string>> = {
  name: 'Name',
  account_group: 'Group',
  type: 'Type',
  account_type: 'Type',
  icon: 'Icon',
  statements_url: 'Statements page',
  statement_instructions: 'How to download statements',
  initial_balance: 'Opening balance',
};

// Today's groups, by the shared labels (utils/accountKinds.ts says which are offered).
const accountGroups = ACCOUNT_GROUP_CHOICES.map((value) => ({ value, label: ACCOUNT_GROUP_LABELS[value] }));

// The account kinds (ACCOUNT_SUBTYPES in @nuggets/shared, which a retirement plan's suggested tax
// treatment reads); a stored value outside the list still shows (withCurrentValue).
const subtypeOptions = [{ value: 'none', label: 'None' }, ...ACCOUNT_SUBTYPES.map(({ value, label }) => ({ value, label }))];

type SelectOption = { value: string; label: string };

/** `labels`' own label for `value` (not one an object inherits, like `constructor`). */
const ownLabel = (labels: Readonly<Record<string, string>>, value: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(labels, value) ? labels[value] : undefined;

/**
 * A Radix Select renders a BLANK trigger when its controlled value isn't among
 * its items — which is how legacy/unexpected stored values made the Account
 * Classification fields "disappear". Guarantee the current value
 * is always present by appending it as a visible, selectable option instead of
 * silently rendering nothing. A value `labels` names is shown by its label: a
 * credit card with no category is an asset (as net worth counts it), outside
 * the asset types but no legacy value.
 */
export const withCurrentValue = (
  options: SelectOption[],
  current: string | null | undefined,
  labels: Readonly<Record<string, string>> = {},
): SelectOption[] =>
  current && !options.some((o) => o.value === current)
    ? [...options, { value: current, label: ownLabel(labels, current) ?? `${current} (legacy value)` }]
    : options;

/** The envelope account switch: on the add form, and the edit page's Budgeting tab (AccountBudgetingFields). */
export const ENVELOPE_ACCOUNT_FIELD = ['is_envelope_account', 'Envelope account', 'Where your envelope savings sit: Close-Out compares its balance with them. One per ledger.'] as const;

/** The switches of "More": [field, label, what it does, the forms that show it]. */
const settingFields = [
  // On the edit page it is the Budgeting tab's, with the month-end rule and the default counterparty.
  [...ENVELOPE_ACCOUNT_FIELD, 'add'],
  ['exclude_account_balance', 'Exclude from net worth', 'Its balance is left out of net worth.', 'both'],
  ['hide_transactions', 'Hide its transactions', 'They are left out of lists and reports.', 'both'],
  // On the edit page these two are the "Hide or close" section's buttons.
  ['hide_account', 'Hide the account', 'It is left out of account lists and net worth.', 'add'],
  ['close_account', 'Already closed', 'A closed account keeps its history.', 'add'],
] as const;

interface AccountFormFieldsProps {
  form: UseFormReturn<AccountFormData>;
  institutions: Institution[];
  loadingInstitutions?: boolean;
  /**
   * Which form it is. `add` asks for the opening balance (it becomes the account's
   * 'starting balance' transaction); `edit` has the fields only the update keeps, and says
   * where the opening balance is changed.
   */
  mode: 'add' | 'edit';
  /** The page's photo field (AccountImageField), shown beside the icon under "More". */
  imageSlot?: React.ReactNode;
  /** The account's own page (edit), where Adjust balance is. */
  accountPath?: string;
  /** Whether "More" starts open: when the account already has something in it. Read once. */
  moreOpen?: boolean;
  /** Groups after "The account" (the edit page's Budgeting group, for cash and credit accounts). */
  afterAccount?: React.ReactNode;
}

/**
 * The add and edit account forms' fields, as the groups of an entry form (`FormSection`s):
 * the account, its starting point, and the rarely used rest folded under "More", spaced as a
 * FormCard spaces its groups. The page supplies the card, the photo field and the buttons.
 */
const AccountFormFields: React.FC<AccountFormFieldsProps> = ({
  form,
  institutions,
  loadingInstitutions,
  mode,
  imageSlot,
  accountPath,
  moreOpen = false,
  afterAccount,
}) => {
  const { register, control, watch, setValue, getValues, formState: { errors } } = form;
  const editing = mode === 'edit';
  const selectedType = watch('type');
  const selectedAccountType = watch('account_type');
  // The one "Type" picker: its choice is the class and account type together, and sets the
  // group with them (utils/accountKinds.ts).
  const selectedKind = kindKey(selectedType, selectedAccountType);
  // What the form started from (the stored account, on the edit page). A class and type the
  // picker doesn't list stays a choice of its own, which puts all three values back.
  const [started] = useState(() => ({ type: getValues('type'), account_type: getValues('account_type'), account_group: getValues('account_group') }));
  const startedKind = kindKey(started.type, started.account_type);
  const startedUnlisted = accountKindOf(started.type, started.account_type) === undefined;
  // Whether the group is one someone chose (in the Group field, or stored as another than its
  // type's own): it then stays as the type changes. An account from before today's lists
  // (a class and type the picker doesn't have) chose none.
  const startedChosen = !startedUnlisted && !groupFollowsKind(started.type, started.account_type, started.account_group);
  const [groupChosen, setGroupChosen] = useState(startedChosen);
  // Whether the Group field was used: from then on the group is the person's to say.
  const [groupTouched, setGroupTouched] = useState(false);
  const chooseKind = (key: string) => {
    if (key === selectedKind) return;
    const changed = { shouldDirty: true, shouldValidate: true };
    const next = ACCOUNT_KIND_SECTIONS.flatMap((section) => section.kinds).find((one) => one.key === key);
    // Back to what the form started from: its class and type as they were, and its group too
    // unless one was chosen in the Group field since (or, the field used and its choice
    // undone, the type's own).
    if (key === startedKind) {
      setValue('type', started.type, changed);
      setValue('account_type', started.account_type, changed);
      if (!groupTouched) {
        setValue('account_group', started.account_group, changed);
        setGroupChosen(startedChosen);
      } else if (!groupChosen) {
        setValue('account_group', next?.account_group ?? started.account_group, changed);
      }
      return;
    }
    if (!next) return;
    const group = groupAfterKindChange(getValues('account_group'), groupChosen, next);
    setValue('type', next.type, changed);
    setValue('account_type', next.account_type, changed);
    setValue('account_group', group, changed);
  };
  const kindError = (errors.account_type ?? errors.type) as { message?: string } | undefined;
  return (
    <Flex direction="column" gap={scaled(22)} minWidth="0">
        <FormSection title="The account">
          <FormField label="Name" htmlFor="name" required error={errors.name?.message as string | undefined}>
            <TextField.Root
              id="name"
              size="3"
              autoComplete="off"
              placeholder="e.g. Everyday checking"
              {...fieldErrorProps('name', errors.name)}
              {...register('name')}
            />
          </FormField>

          <FormField label="Institution" htmlFor="institution_id">
            <Controller
              control={control}
              name="institution_id"
              render={({ field }) => (
                <FormSelectRoot
                  value={field.value?.toString() || 'none'}
                  onValueChange={(value) => field.onChange(value === 'none' ? null : parseInt(value))}
                  disabled={loadingInstitutions}
                  size="3"
                >
                  <Select.Trigger id="institution_id" placeholder="None" />
                  <Select.Content>
                    <Select.Item value="none">None</Select.Item>
                    {institutions.map(institution => (
                      <Select.Item key={institution.id} value={institution.id.toString()}>
                        {institution.name}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </FormSelectRoot>
              )}
            />
          </FormField>

          {/* What kind of account it is: one choice sets its class, its account type and its group. */}
          <FormField
            label="Type"
            htmlFor="account_kind"
            required
            error={kindError?.message}
            hint={`${selectedType === assetType.enum.Liability ? 'A debt: net worth counts what it owes.' : 'An asset: net worth counts what it holds.'}${
              editing ? ' The kind decides which tabs this account has.' : ''
            }`}
          >
            <FormSelectRoot value={selectedKind} onValueChange={chooseKind} size="3">
              <Select.Trigger id="account_kind" {...fieldErrorProps('account_kind', kindError, fieldHintId('account_kind'))} />
              <Select.Content>
                {ACCOUNT_KIND_SECTIONS.map((section, at) => (
                  <React.Fragment key={section.label}>
                    {at > 0 && <Select.Separator />}
                    <Select.Group>
                      <Select.Label>{section.label}</Select.Label>
                      {section.kinds.map((one) => (
                        <Select.Item key={one.key} value={one.key}>{one.label}</Select.Item>
                      ))}
                    </Select.Group>
                  </React.Fragment>
                ))}
                {/* A stored class and type the list doesn't have: shown as it is, and kept by a save. */}
                {startedUnlisted && (
                  <>
                    <Select.Separator />
                    <Select.Item value={startedKind}>{storedKindLabel(started.type, started.account_type)}</Select.Item>
                  </>
                )}
              </Select.Content>
            </FormSelectRoot>
          </FormField>

          {editing && (
            <>
              <FormField label="Subtype" htmlFor="subtype">
                <Controller
                  control={control}
                  name="subtype"
                  render={({ field }) => (
                    <FormSelectRoot
                      value={field.value || 'none'}
                      onValueChange={(value) => field.onChange(value === 'none' ? '' : value)}
                      size="3"
                    >
                      <Select.Trigger id="subtype" />
                      <Select.Content>
                        {withCurrentValue(subtypeOptions, field.value || 'none').map(sub => (
                          <Select.Item key={sub.value} value={sub.value}>{sub.label}</Select.Item>
                        ))}
                      </Select.Content>
                    </FormSelectRoot>
                  )}
                />
              </FormField>

              <FormField label="Sort order" htmlFor="custom_sort" hint="Where it comes in account lists and pickers: lowest first.">
                <Controller
                  control={control}
                  name="custom_sort"
                  render={({ field }) => (
                    <TextField.Root
                      id="custom_sort"
                      type="number"
                      inputMode="numeric"
                      value={field.value !== null && field.value !== undefined ? field.value.toString() : ''}
                      onChange={(e) => field.onChange(e.target.value ? parseInt(e.target.value) : null)}
                      size="3"
                      {...fieldErrorProps('custom_sort', undefined, fieldHintId('custom_sort'))}
                    />
                  )}
                />
              </FormField>
            </>
          )}

          <FormField
            label="Statements page"
            htmlFor="statements_url"
            span="full"
            error={errors.statements_url?.message as string | undefined}
            hint="The page on the bank’s site where you download statements. The account then has a Statements link that opens it."
          >
            <TextField.Root
              id="statements_url"
              size="3"
              inputMode="url"
              autoComplete="off"
              placeholder="https://"
              {...register('statements_url')}
              {...fieldErrorProps('statements_url', errors.statements_url, fieldHintId('statements_url'))}
            />
          </FormField>

          <FormField
            label="How to download statements"
            htmlFor="statement_instructions"
            span="full"
            error={errors.statement_instructions?.message as string | undefined}
            hint="The steps on the bank’s site. Your Nuggets agent reads them, and can write them here itself. Leave out passwords."
          >
            <TextArea
              id="statement_instructions"
              size="3"
              rows={5}
              resize="vertical"
              {...register('statement_instructions')}
              {...fieldErrorProps('statement_instructions', errors.statement_instructions, fieldHintId('statement_instructions'))}
            />
          </FormField>
        </FormSection>

        {afterAccount}

        <FormSection title="Starting point">
          {editing ? (
            <Box gridColumn="1 / -1">
              <Text as="p" color="gray" className={SMALL_TEXT}>
                The opening balance is the account’s starting balance transaction. To change it, edit that
                transaction, or use Adjust balance on{' '}
                {accountPath ? (
                  <Link asChild underline="always">
                    <RouterLink to={accountPath}>the account’s page</RouterLink>
                  </Link>
                ) : (
                  'the account’s page'
                )}
                .
              </Text>
            </Box>
          ) : (
            <FormField
              label="Opening balance"
              htmlFor="initial_balance"
              error={errors.initial_balance?.message}
              hint="Recorded as the account’s starting balance transaction, dated today."
            >
              <Controller
                control={control}
                name="initial_balance"
                render={({ field }) => (
                  <CurrencyInput
                    id="initial_balance"
                    name="initial_balance"
                    {...optionalAmountInput(field)}
                    {...fieldErrorProps('initial_balance', errors.initial_balance, fieldHintId('initial_balance'))}
                    size="3"
                    allowNegative
                  />
                )}
              />
            </FormField>
          )}
        </FormSection>

        <FormSection title="More (optional)" collapsible defaultOpen={moreOpen} forceOpen={!!errors.icon || !!errors.account_group}>
          <FormField
            label="Group"
            htmlFor="account_group"
            error={errors.account_group?.message as string | undefined}
            hint="The section of the Accounts list it sits under. It follows the type unless you choose another."
          >
            <Controller
              control={control}
              name="account_group"
              render={({ field }) => (
                <FormSelectRoot
                  value={field.value}
                  onValueChange={(value) => {
                    field.onChange(value);
                    setGroupTouched(true);
                    setGroupChosen(groupIsChosen(getValues('type'), getValues('account_type'), value));
                  }}
                  size="3"
                >
                  <Select.Trigger id="account_group" {...fieldErrorProps('account_group', errors.account_group, fieldHintId('account_group'))} />
                  <Select.Content>
                    {withCurrentValue(accountGroups, field.value, ACCOUNT_GROUP_LABELS).map(group => (
                      <Select.Item key={group.value} value={group.value}>{group.label}</Select.Item>
                    ))}
                  </Select.Content>
                </FormSelectRoot>
              )}
            />
          </FormField>

          <FormField label="Account number" htmlFor="account_number" hint="The last four digits are enough.">
            <TextField.Root
              id="account_number"
              size="3"
              autoComplete="off"
              {...register('account_number')}
              {...fieldErrorProps('account_number', undefined, fieldHintId('account_number'))}
            />
          </FormField>

          <FormField label="Routing number" htmlFor="routing_number">
            <TextField.Root id="routing_number" size="3" autoComplete="off" {...register('routing_number')} />
          </FormField>

          {/* The shared Lucide-based picker used across the app; its value space
              is the canonical PascalCase icon names stored in accounts.icon. */}
          <FormField label="Icon" htmlFor="account-icon" labelId="account-icon-label" error={errors.icon?.message as string | undefined}>
            <Controller
              control={control}
              name="icon"
              render={({ field }) => (
                <RadixIconPicker
                  value={field.value || 'CreditCard'}
                  onChange={field.onChange}
                  aria-labelledby="account-icon-label"
                />
              )}
            />
          </FormField>

          {imageSlot}

          <FormField label="Notes" htmlFor="notes" span="full">
            <TextArea id="notes" size="3" rows={3} {...register('notes')} />
          </FormField>

          <FormField
            label="AI instructions"
            htmlFor="instructions"
            span="full"
            hint="Read by your Nuggets agent when it files or questions transactions here."
          >
            <TextArea
              id="instructions"
              size="3"
              rows={3}
              placeholder="Tell the agent how to treat this (optional)"
              {...register('instructions')}
              {...fieldErrorProps('instructions', undefined, fieldHintId('instructions'))}
            />
          </FormField>

          {settingFields
            .filter(([, , , shownOn]) => shownOn === 'both' || shownOn === mode)
            .map(([fieldName, label, hint]) => (
              <Controller
                key={fieldName}
                control={control}
                name={fieldName}
                render={({ field }) => (
                  <ToggleField id={fieldName} label={label} hint={hint} checked={!!field.value} onCheckedChange={field.onChange} />
                )}
              />
            ))}
        </FormSection>
    </Flex>
  );
};

export default AccountFormFields;
