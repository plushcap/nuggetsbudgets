import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { type UseFormReturn, Controller } from 'react-hook-form';
import { Box, Flex, Grid, Link, Text, TextField, Select, TextArea } from '@radix-ui/themes';
import CurrencyInput from '../CurrencyInput';
import FormSection, { FormField, ToggleField, fieldHintId } from '../FormSection';
import { SMALL_TEXT, scaled } from '../templateStyles';
import FormSelectRoot from './FormSelectRoot';
import { fieldErrorProps } from './FieldError';
import { optionalAmountInput } from './optionalAmount';
import RadixIconPicker from '../RadixIconPicker';
import type { Account, Institution } from '../../services/api';
import {
  ACCOUNT_GROUPS,
  ACCOUNT_GROUP_LABELS,
  ACCOUNT_TYPE_LABELS,
  ASSET_TYPES,
  ASSET_TYPE_LABELS,
  type AccountType,
  type AssetType,
  assetType,
} from '@nuggets/shared';

/**
 * Account form shape + defaults, co-located with the shared fields component.
 *
 * Create and edit share one form shape. The add form shows the fields POST /accounts
 * keeps (it has no subtype, sort order, month-end rule or default counterparty: those are
 * the edit form's). The photo is a File the page holds (`imageSlot`), and the bank
 * connection and the hide / close actions are sections of the edit page, each with its
 * own save.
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

/** The label of the Asset / Liability select (`accounts.type`). */
const CATEGORY_LABEL = 'Category';

/** The fields a refused save names in its toast, by their labels on the form. */
export const ACCOUNT_FIELD_LABELS: Partial<Record<keyof AccountFormData, string>> = {
  name: 'Name',
  account_group: 'Group',
  type: CATEGORY_LABEL,
  account_type: 'Type',
  icon: 'Icon',
  initial_balance: 'Opening balance',
};

// The options come from the shared lists, so every stored group shows, not a blank
// Select. `credit_cards` is a legacy alias of `credit cards` that still exists in data.
const accountGroups = ACCOUNT_GROUPS.map((value) => ({ value, label: ACCOUNT_GROUP_LABELS[value] }));

const accountCategories = ASSET_TYPES.map((value) => ({ value, label: ASSET_TYPE_LABELS[value] }));

/** The account types each category offers ('other' is in both). */
const ASSET_ACCOUNT_TYPES: AccountType[] = ['checking', 'savings', 'investment', 'business', 'cash', 'other'];
const LIABILITY_ACCOUNT_TYPES: AccountType[] = ['credit_card', 'loan', 'mortgage', 'line_of_credit', 'other'];
const accountTypeOptions = (types: AccountType[], category: AssetType) =>
  types.map((value) => ({ value, label: value === 'other' ? `Other ${category}` : ACCOUNT_TYPE_LABELS[value] }));

const assetTypes = accountTypeOptions(ASSET_ACCOUNT_TYPES, 'Asset');
const liabilityTypes = accountTypeOptions(LIABILITY_ACCOUNT_TYPES, 'Liability');

const subtypeOptions = [
  { value: 'none', label: 'None' },
  { value: '401k', label: '401k' },
  { value: 'Roth IRA', label: 'Roth IRA' },
  { value: 'IRA', label: 'IRA' },
  { value: 'Stocks', label: 'Stocks' },
  { value: 'Cash', label: 'Cash' },
];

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

/** The switches of "More": [field, label, what it does, the forms that show it]. */
const settingFields = [
  ['is_envelope_account', 'Envelope account', 'Where your envelope savings sit: Close-Out compares its balance with them. One per ledger.', 'both'],
  ['exclude_account_balance', 'Exclude from net worth', 'Its balance is left out of net worth.', 'both'],
  ['hide_transactions', 'Hide its transactions', 'They are left out of lists and reports.', 'both'],
  ['require_zero_balance', 'Zero balance at month-end', 'Close-Out asks for it to be brought to zero each month.', 'edit'],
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
  /** Asset accounts offered as the "default pay-from" for liability accounts (edit). */
  accounts?: Account[];
  /** The account's own page (edit), where Adjust balance is. */
  accountPath?: string;
  /** Whether "More" starts open: when the account already has something in it. Read once. */
  moreOpen?: boolean;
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
  accounts = [],
  accountPath,
  moreOpen = false,
}) => {
  const { register, control, watch, setValue, formState: { errors } } = form;
  const editing = mode === 'edit';
  const selectedType = watch('type');
  const isEnvelopeAccount = watch('is_envelope_account');
  const getAvailableAccountTypes = () => (selectedType === assetType.enum.Asset ? assetTypes : liabilityTypes);
  // Only asset accounts make sense as the counterparty; the parent already
  // excludes the account being edited from this list.
  const payFromOptions = accounts.filter((a) => a.type === assetType.enum.Asset && !a.hide_account && !a.close_account);
  // The default counterparty applies to liabilities (pay-from) and to the envelope
  // account (the other side of a Close-Out reconciliation transfer, either direction).
  const showCounterpartyAccount = editing && (selectedType === assetType.enum.Liability || isEnvelopeAccount);
  const counterpartyLabel = selectedType === assetType.enum.Liability ? 'Default pay-from account' : 'Default transfer account';
  const counterpartyHelp = selectedType === assetType.enum.Liability
    ? 'Pre-filled as the source when paying this account from Close-Out.'
    : 'Pre-filled as the other side when transferring to or from this envelope account on Close-Out.';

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

          {/* What kind of account it is, three to a row: the types offered follow the category. */}
          <Box gridColumn="1 / -1" minWidth="0">
            <Grid columns={{ initial: '1', sm: '3' }} gapX="4" gapY="3">
              <FormField label={CATEGORY_LABEL} htmlFor="type" required error={errors.type?.message as string | undefined}>
                <Controller
                  control={control}
                  name="type"
                  render={({ field }) => (
                    <FormSelectRoot
                      value={field.value}
                      onValueChange={(value) => {
                        field.onChange(value);
                        // Reset account_type to the first option of the new category.
                        const [first] = value === 'Asset' ? assetTypes : liabilityTypes;
                        if (first) setValue('account_type', first.value);
                      }}
                      size="3"
                    >
                      <Select.Trigger id="type" {...fieldErrorProps('type', errors.type)} />
                      <Select.Content>
                        {withCurrentValue(accountCategories, field.value).map(category => (
                          <Select.Item key={category.value} value={category.value}>{category.label}</Select.Item>
                        ))}
                      </Select.Content>
                    </FormSelectRoot>
                  )}
                />
              </FormField>

              <FormField label="Type" htmlFor="account_type" required error={errors.account_type?.message as string | undefined}>
                <Controller
                  control={control}
                  name="account_type"
                  render={({ field }) => (
                    <FormSelectRoot value={field.value} onValueChange={field.onChange} size="3">
                      <Select.Trigger id="account_type" {...fieldErrorProps('account_type', errors.account_type)} />
                      <Select.Content>
                        {withCurrentValue(getAvailableAccountTypes(), field.value, ACCOUNT_TYPE_LABELS).map(type => (
                          <Select.Item key={type.value} value={type.value}>{type.label}</Select.Item>
                        ))}
                      </Select.Content>
                    </FormSelectRoot>
                  )}
                />
              </FormField>

              <FormField label="Group" htmlFor="account_group" required error={errors.account_group?.message as string | undefined}>
                <Controller
                  control={control}
                  name="account_group"
                  render={({ field }) => (
                    <FormSelectRoot value={field.value} onValueChange={field.onChange} size="3">
                      <Select.Trigger id="account_group" {...fieldErrorProps('account_group', errors.account_group)} />
                      <Select.Content>
                        {withCurrentValue(accountGroups, field.value).map(group => (
                          <Select.Item key={group.value} value={group.value}>{group.label}</Select.Item>
                        ))}
                      </Select.Content>
                    </FormSelectRoot>
                  )}
                />
              </FormField>
            </Grid>
          </Box>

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
        </FormSection>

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

        <FormSection title="More (optional)" collapsible defaultOpen={moreOpen} forceOpen={!!errors.icon}>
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

          {showCounterpartyAccount && (
            <FormField label={counterpartyLabel} htmlFor="default_pay_from_account_id" hint={counterpartyHelp}>
              <Controller
                control={control}
                name="default_pay_from_account_id"
                render={({ field }) => (
                  <FormSelectRoot
                    value={field.value != null ? field.value.toString() : 'none'}
                    onValueChange={(value) => field.onChange(value === 'none' ? null : parseInt(value))}
                    size="3"
                  >
                    <Select.Trigger
                      id="default_pay_from_account_id"
                      placeholder="None"
                      {...fieldErrorProps('default_pay_from_account_id', undefined, fieldHintId('default_pay_from_account_id'))}
                    />
                    <Select.Content>
                      <Select.Item value="none">None</Select.Item>
                      {payFromOptions.map((a) => (
                        <Select.Item key={a.id} value={a.id.toString()}>{a.name}</Select.Item>
                      ))}
                    </Select.Content>
                  </FormSelectRoot>
                )}
              />
            </FormField>
          )}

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
