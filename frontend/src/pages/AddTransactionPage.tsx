import React, { useEffect, useRef, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  REVIEW_STATUSES,
  REVIEW_STATUS_LABELS,
  TRANSACTION_STATUSES,
  TRANSACTION_STATUS_LABELS,
  TRANSACTION_TYPE_LABELS,
  type TransactionType,
  transactionType,
  transactionStatus,
  transactionReviewStatus,
  assetType,
} from '@nuggets/shared';
import { SINGLE_TRANSACTION_TYPE_OPTIONS } from '../utils/vocabularyOptions';
import { logger } from '../utils/logger';
import { apiErrorMessage } from '../utils/errors';
import { useParams, useNavigate } from 'react-router-dom';
import {
  useAccountQuery,
  useBudgetItemsQuery,
  useBudgetPeriodsQuery,
  useMerchantsQuery,
  useCreateMerchantMutation,
  useCreateTransactionMutation,
} from '../hooks/queries';
import type { Account, BudgetItem, BudgetPeriod, MerchantLite } from '../services/api';
import toast from 'react-hot-toast';
import { CreateTransactionFormData, createDefaultTransactionForm } from '../types/forms';
import { Box, Button, Flex, Grid, SegmentedControl, Select, Text, TextField } from '@radix-ui/themes';
import FormSelectRoot from '../components/forms/FormSelectRoot';
import { fieldErrorProps, fieldErrorDescribedBy } from '../components/forms/FieldError';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import EmptyState from '../components/EmptyState';
import FormCard from '../components/FormCard';
import FormSection, { FormField, fieldHintId } from '../components/FormSection';
import FormActions from '../components/FormActions';
import { SEGMENTS } from '../components/forms/entryFormStyles';
import { scaled } from '../components/templateStyles';
import { useBreadcrumb } from '../components/shell/pageChrome';
import RadixMerchantSelector from '../components/RadixMerchantSelector';
import RadixDatePicker, { INVALID_TYPED_DATE_MESSAGE, isTypedDateValid } from '../components/RadixDatePicker';
import CurrencyInput from '../components/CurrencyInput';
import { nullableAmountInput, refuseAmountPastColumn } from '../components/forms/optionalAmount';
import { assignablePeriods, periodOptionLabel } from '../utils/budgetPeriods';
import { assignableBudgetItems } from '../utils/budgetItems';
import { isCalendarDateInRange } from '../utils/dateUtils';
import { focusFirstError } from '../utils/focusFirstError';
import { EMPTY_LIST } from '../utils/emptyList';
import { ledgerMoney } from '../components/LedgerMoneyFormat';
import PageContainer from '../components/PageContainer';
import { withAccountNumber } from '../utils/accountNumber';

/**
 * What Add Transaction accepts: a merchant, an amount other than zero and a date,
 * and the type and statuses the database allows (@nuggets/shared).
 */
export const addTransactionFormSchema = z.object({
  merchant_name: z.string().trim().min(1, 'Enter or choose a merchant.'),
  merchant_id: z.number().nullable(),
  amount: z
    .number({ error: 'Enter the amount.' })
    .nullable()
    .refine((value) => value !== null, 'Enter the amount.')
    .refine((value) => value !== 0, 'Enter an amount other than zero.')
    .superRefine(refuseAmountPastColumn),
  transaction_date: z.string().min(1, 'Pick the date.').refine(isTypedDateValid, INVALID_TYPED_DATE_MESSAGE),
  type: transactionType,
  status: transactionStatus,
  review_status: transactionReviewStatus,
  description: z.string(),
  budget_item_id: z.number().nullable(),
  budget_period_id: z.number().nullable(),
});

/** Each field's control, in the order the form shows them: the first with an error gets the focus. */
const FIELD_ORDER = [
  ['type', '#add-tx-type'],
  ['amount', '#add-tx-amount'],
  ['merchant_name', '#add-tx-merchant-field'],
  ['transaction_date', '#add-tx-date-field'],
  ['description', '#add-tx-description'],
] as const;

/** The type switch's last segment: the types it has no segment for, picked from a list under it. */
const MORE_TYPES = 'more';

/** The budget period a calendar date falls in (an archived or a closed one isn't offered: a closed period takes no transaction), or none. */
const periodOf = (budgetPeriods: readonly BudgetPeriod[], date: string): number | null =>
  budgetPeriods.find((period) => !period.archived_at && !period.closed_at && isCalendarDateInRange(date, period.start_date, period.end_date))?.id ?? null;

/** The form as it opens: today's defaults, in the budget period of its date. */
const startingValues = (budgetPeriods: readonly BudgetPeriod[]): CreateTransactionFormData => {
  const defaults = createDefaultTransactionForm();
  return { ...defaults, budget_period_id: periodOf(budgetPeriods, defaults.transaction_date) };
};

const AddTransactionPage: React.FC = () => {
  const { accountUuid } = useParams<{ accountUuid: string }>();
  const navigate = useNavigate();

  // Data
  const { data: account = null, isLoading: accountLoading } = useAccountQuery(accountUuid);
  const { data: budgetItems = EMPTY_LIST, isLoading: budgetItemsLoading } = useBudgetItemsQuery();
  const { data: budgetPeriods = EMPTY_LIST, isLoading: budgetPeriodsLoading } = useBudgetPeriodsQuery();
  const { data: merchants = EMPTY_LIST, isLoading: merchantsLoading } = useMerchantsQuery({ lite: true });
  const loading = accountLoading || budgetItemsLoading || budgetPeriodsLoading || merchantsLoading;
  // … / Accounts / <the account> / Add transaction
  useBreadcrumb(account ? [{ label: account.name, to: `/accounts/${account.uuid}` }] : []);

  // Redirect when no account was provided in the route.
  useEffect(() => {
    if (!accountUuid) {
      toast.error('Account not found');
      navigate('/accounts');
    }
  }, [accountUuid, navigate]);

  if (loading) {
    return (
      <PageContainer width="form">
        <PageLoader label="Loading…" />
      </PageContainer>
    );
  }

  if (!account) {
    return (
      <PageContainer width="form">
        <PageHeader eyebrow="Ledger · Transactions" title="Add transaction" backPath="/accounts" backLabel="Back to accounts" />
        <EmptyState
          title="Account not found"
          description="The account you're looking for doesn't exist or may have been deleted."
          action={
            <Button variant="soft" color="gray" onClick={() => navigate('/accounts')}>
              Go to accounts
            </Button>
          }
        />
      </PageContainer>
    );
  }

  // The form mounts once its lists have loaded, so it starts in the budget period of its date.
  return <AddTransactionForm account={account} budgetItems={budgetItems} budgetPeriods={budgetPeriods} merchants={merchants} />;
};

interface AddTransactionFormProps {
  account: Account;
  budgetItems: BudgetItem[];
  budgetPeriods: BudgetPeriod[];
  merchants: MerchantLite[];
}

const AddTransactionForm: React.FC<AddTransactionFormProps> = ({ account, budgetItems, budgetPeriods, merchants }) => {
  const navigate = useNavigate();
  const accountPath = `/accounts/${account.uuid}`;

  const createMerchantMutation = useCreateMerchantMutation();
  const createTransactionMutation = useCreateTransactionMutation();

  const {
    control,
    register,
    handleSubmit,
    setValue,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<CreateTransactionFormData>({
    defaultValues: startingValues(budgetPeriods),
    resolver: zodResolver(addTransactionFormSchema) as never,
    // Most fields here are custom controls; focusFirstError (below) focuses them.
    shouldFocusError: false,
  });
  const [type, merchantName, merchantId] = useWatch({ control, name: ['type', 'merchant_name', 'merchant_id'] });
  const saving = isSubmitting || createMerchantMutation.isPending;
  // One save at a time: a second Enter or click lands before the buttons are redrawn disabled.
  const saveRunning = useRef(false);
  // The budget period follows the date until someone picks one.
  const periodPicked = useRef(false);
  // The periods as they are when a save ends, which may be after they were read again.
  const latestPeriods = useRef(budgetPeriods);
  useEffect(() => {
    latestPeriods.current = budgetPeriods;
  }, [budgetPeriods]);
  // "Add another" saved one: once the emptied form has rendered, the amount (the first field
  // to fill: the type stays as it was) takes the focus. The count is also the amount box's
  // key: a box that has the focus (Ctrl+Enter pressed in it) keeps the text being typed
  // through a reset, so the next transaction gets a new box.
  const [added, setAdded] = useState(0);
  useEffect(() => {
    if (added > 0) document.querySelector<HTMLElement>('#add-tx-amount')?.focus();
  }, [added]);

  // The switch's own types: an expense, and money coming in (income, or on a card or a loan,
  // which takes no income, a payment). A transfer between two accounts has a form of its
  // own, which writes both sides, and so does a savings move, which is only ever a pair (it
  // isn't offered here); the rest are picked from a list under the switch. A starting
  // balance is the account's opening balance, which its form sets.
  const isLiability = account.type === assetType.enum.Liability;
  const switchTypes: TransactionType[] = [transactionType.enum.expense, isLiability ? transactionType.enum.payment : transactionType.enum.income];
  const otherTypes = SINGLE_TRANSACTION_TYPE_OPTIONS.filter(
    (t) => t !== transactionType.enum['starting balance'] && !switchTypes.includes(t) && (t !== transactionType.enum.income || !isLiability),
  );
  const onSwitch = switchTypes.includes(type);

  const chooseType = (value: string) => {
    if (value === transactionType.enum.transfer) {
      // The transfer form goes back to this account, saved or cancelled.
      navigate(`/transfertransaction?source=${account.uuid}`, { state: { from: accountPath } });
      return;
    }
    const next = value === MORE_TYPES ? otherTypes[0] : switchTypes.find((t) => t === value);
    if (next) setValue('type', next, { shouldValidate: true });
  };

  const handleCreateNewMerchant = async (name: string) => {
    try {
      const newMerchant = await createMerchantMutation.mutateAsync({
        name: name,
        notes: `Created from transaction on ${new Date().toLocaleDateString()}`
      });
      setValue('merchant_name', newMerchant.name, { shouldValidate: true });
      setValue('merchant_id', newMerchant.id);
      toast.success(`Created new merchant: ${newMerchant.name}`);
    } catch (error) {
      logger.error({ err: error, merchantName: name }, 'Failed to create merchant');
      toast.error('Failed to create new merchant');
    }
  };

  /** Save the transaction, then go back to the account, or (`another`) start the next one here. */
  const onSubmit = async (formData: CreateTransactionFormData, another: boolean) => {
    try {
      // If merchant name exists but no merchant_id, create the merchant first
      let merchantId = formData.merchant_id;

      if (formData.merchant_name && !merchantId) {
        logger.debug({ merchantName: formData.merchant_name }, 'Creating new merchant');
        try {
          const newMerchant = await createMerchantMutation.mutateAsync({
            name: formData.merchant_name.trim(),
            notes: `Auto-created from transaction on ${new Date().toLocaleDateString()}`
          });
          merchantId = newMerchant.id;
          toast.success(`Created new merchant: ${newMerchant.name}`);
        } catch (merchantError) {
          logger.error({ err: merchantError, merchantName: formData.merchant_name }, 'Failed to create merchant during transaction creation');
          toast.error('Failed to create merchant. Continuing without merchant.');
          // Continue without merchant - it's not critical
        }
      }

      // The merchant, period and item are left out when none is chosen.
      await createTransactionMutation.mutateAsync({
        account_uuid: account.uuid,
        ...(merchantId ? { merchant_id: merchantId } : {}),
        amount: formData.amount as number,
        description: formData.description,
        transaction_date: formData.transaction_date,
        type: formData.type,
        ...(formData.budget_period_id ? { budget_period_id: formData.budget_period_id } : {}),
        ...(formData.budget_item_id ? { budget_item_id: formData.budget_item_id } : {}),
        status: formData.status,
        review_status: formData.review_status
      });

      if (another) {
        toast.success(`Added ${TRANSACTION_TYPE_LABELS[formData.type].toLowerCase()}: ${formData.merchant_name.trim()}, ${ledgerMoney(formData.amount as number)}`);
        // The next one of a pile: the same account (the page's), date and type. Everything
        // else starts as the page opens, the budget period included: the one the kept date
        // falls in now, following the date again, whatever was picked for the last one.
        periodPicked.current = false;
        reset({
          ...createDefaultTransactionForm(),
          transaction_date: formData.transaction_date,
          type: formData.type,
          budget_period_id: periodOf(latestPeriods.current, formData.transaction_date),
        });
        setAdded((count) => count + 1);
      } else {
        toast.success('Transaction created successfully');
        navigate(accountPath);
      }
    } catch (error) {
      logger.error({ err: error }, 'Failed to create transaction');
      toast.error(apiErrorMessage(error, 'Failed to create transaction'));
    }
  };
  const submit = (another: boolean) =>
    handleSubmit(
      (formData) => onSubmit(formData, another),
      (formErrors) => focusFirstError(formErrors, FIELD_ORDER),
    );
  /**
   * The form's submit (Enter in a field, the buttons, Ctrl+Enter), ignored while a save is
   * running or a merchant chosen with "Add …" is still being added (the buttons are disabled
   * then; Ctrl+Enter would save with the merchant chosen before it).
   */
  const save = (another: boolean) => async (event?: React.BaseSyntheticEvent) => {
    event?.preventDefault();
    if (saveRunning.current || saving) return;
    saveRunning.current = true;
    try {
      await submit(another)(event);
    } finally {
      saveRunning.current = false;
    }
  };

  /**
   * Enter in a field submits the form (the browser's own: the submit button's click). Here:
   * Ctrl+Enter or ⌘+Enter saves and stays for the next one, and a held-down Enter saves once.
   * A key pressed in a picker's popover reaches this handler through React (a portal's events
   * bubble to its parent component), though the popover is outside the form: it is the picker's.
   */
  const onFormKeyDown = (event: React.KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== 'Enter' || event.defaultPrevented) return;
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    if (event.repeat) {
      event.preventDefault();
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      void save(true)();
    }
  };

  const handleCancel = () => {
    navigate(accountPath);
  };

  return (
    <PageContainer width="form">
      <PageHeader
        eyebrow="Ledger · Transactions"
        title="Add transaction"
        subtitle={withAccountNumber(account.name, account.account_number)}
        onBack={handleCancel}
        backLabel="Back to the account"
      />

      <FormCard onSubmit={(event) => void save(false)(event)} onKeyDown={onFormKeyDown}>
        <Flex direction="column" gap={scaled(22)} minWidth="0">
          <FormSection>
            <FormField label="Type" htmlFor="add-tx-type" labelId="add-tx-type-label" span="full" error={errors.type?.message}>
              {/* A row lets the switch keep its own width; on a phone it takes the field's. */}
              <Flex direction={{ initial: 'column', sm: 'row' }}>
                <SegmentedControl.Root
                  id="add-tx-type"
                  size="2"
                  aria-labelledby="add-tx-type-label"
                  value={onSwitch ? type : MORE_TYPES}
                  onValueChange={chooseType}
                  className={SEGMENTS}
                >
                  {switchTypes.map((t) => (
                    <SegmentedControl.Item key={t} value={t}>
                      {TRANSACTION_TYPE_LABELS[t]}
                    </SegmentedControl.Item>
                  ))}
                  <SegmentedControl.Item value={transactionType.enum.transfer}>{TRANSACTION_TYPE_LABELS.transfer}</SegmentedControl.Item>
                  <SegmentedControl.Item value={MORE_TYPES}>Other</SegmentedControl.Item>
                </SegmentedControl.Root>
              </Flex>
            </FormField>

            {!onSwitch && (
              <FormField
                label="Record as"
                htmlFor="add-tx-other-type"
                span="full"
                hint="These keep the sign you enter: money leaving the account is a negative amount. A transfer recorded here has this side only; to move money between two of your accounts, choose Transfer above."
              >
                {/* The list is one column wide, as the fields under it are. */}
                <Grid columns={{ initial: '1', sm: '2' }} gapX="4">
                  <Controller
                    control={control}
                    name="type"
                    render={({ field }) => (
                      <FormSelectRoot value={field.value} onValueChange={field.onChange} size="3">
                        <Select.Trigger id="add-tx-other-type" {...fieldErrorProps('add-tx-other-type', undefined, fieldHintId('add-tx-other-type'))} />
                        <Select.Content>
                          {otherTypes.map((t) => (
                            <Select.Item key={t} value={t}>
                              {t === transactionType.enum.transfer ? `${TRANSACTION_TYPE_LABELS[t]} (this account only)` : TRANSACTION_TYPE_LABELS[t]}
                            </Select.Item>
                          ))}
                        </Select.Content>
                      </FormSelectRoot>
                    )}
                  />
                </Grid>
              </FormField>
            )}

            <FormField label="Amount" htmlFor="add-tx-amount" required error={errors.amount?.message}>
              <Controller
                key={added}
                control={control}
                name="amount"
                render={({ field }) => (
                  <CurrencyInput
                    id="add-tx-amount"
                    required
                    {...nullableAmountInput(field.value, field.onChange)}
                    onBlur={field.onBlur}
                    size="3"
                    allowNegative
                    {...fieldErrorProps('add-tx-amount', errors.amount)}
                  />
                )}
              />
            </FormField>

            <FormField
              label="Merchant"
              htmlFor="add-tx-merchant-field"
              labelId="add-tx-merchant"
              required
              hint={
                merchantId
                  ? 'One of your merchants.'
                  : merchantName?.trim()
                    ? `“${merchantName.trim()}” will be added as a new merchant.`
                    : 'Start typing to search or add.'
              }
            >
              <Controller
                control={control}
                name="merchant_name"
                render={({ field }) => (
                  <RadixMerchantSelector
                    id="add-tx-merchant-field"
                    aria-labelledby="add-tx-merchant"
                    aria-describedby={fieldHintId('add-tx-merchant-field')}
                    clearable
                    value={field.value}
                    onChange={(value) => {
                      // A typed name isn't an existing merchant (yet).
                      field.onChange(value);
                      setValue('merchant_id', null);
                    }}
                    onSelectMerchant={(merchant) => {
                      if (!merchant) return;
                      field.onChange(merchant.name);
                      setValue('merchant_id', merchant.id);
                    }}
                    onCreateNew={handleCreateNewMerchant}
                    merchants={merchants}
                    required={true}
                    error={errors.merchant_name?.message}
                    size="3"
                  />
                )}
              />
            </FormField>

            <FormField label="Date" htmlFor="add-tx-date-field" labelId="add-tx-date" required error={errors.transaction_date?.message}>
              <Controller
                control={control}
                name="transaction_date"
                render={({ field }) => (
                  <RadixDatePicker
                    id="add-tx-date-field"
                    aria-labelledby="add-tx-date"
                    aria-describedby={fieldErrorDescribedBy('add-tx-date-field', errors.transaction_date)}
                    value={field.value}
                    onChange={(date) => {
                      field.onChange(date);
                      if (!periodPicked.current) setValue('budget_period_id', periodOf(budgetPeriods, date));
                    }}
                    placeholder="Select transaction date"
                    size="3"
                  />
                )}
              />
            </FormField>
          </FormSection>

          <FormSection title="Budget">
            <FormField label="Budget item" htmlFor="add-tx-budget-item">
              <Controller
                control={control}
                name="budget_item_id"
                render={({ field }) => (
                  <FormSelectRoot
                    value={field.value?.toString() || 'none'}
                    onValueChange={(value) => field.onChange(value === 'none' ? null : Number(value))}
                    size="3"
                  >
                    <Select.Trigger id="add-tx-budget-item" />
                    <Select.Content>
                      <Select.Item value="none">None</Select.Item>
                      {assignableBudgetItems(budgetItems).map(item => (
                        <Select.Item key={item.id} value={item.id.toString()}>
                          {item.name}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </FormSelectRoot>
                )}
              />
            </FormField>

            <FormField label="Budget period" htmlFor="add-tx-budget-period" hint="Follows the date until you pick one.">
              <Controller
                control={control}
                name="budget_period_id"
                render={({ field }) => (
                  <FormSelectRoot
                    value={field.value?.toString() || 'none'}
                    onValueChange={(value) => {
                      periodPicked.current = true;
                      field.onChange(value === 'none' ? null : Number(value));
                    }}
                    size="3"
                  >
                    <Select.Trigger id="add-tx-budget-period" {...fieldErrorProps('add-tx-budget-period', undefined, fieldHintId('add-tx-budget-period'))} />
                    <Select.Content>
                      <Select.Item value="none">None</Select.Item>
                      {assignablePeriods(budgetPeriods, field.value).map(period => (
                        <Select.Item key={period.id} value={period.id.toString()}>
                          {periodOptionLabel(period)}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </FormSelectRoot>
                )}
              />
            </FormField>
          </FormSection>

          <FormSection title="More" collapsible forceOpen={!!errors.description}>
            <FormField label="Description" htmlFor="add-tx-description" span="full" error={errors.description?.message}>
              <TextField.Root id="add-tx-description" size="3" {...register('description')} {...fieldErrorProps('add-tx-description', errors.description)} />
            </FormField>

            <FormField label="Status" htmlFor="add-tx-status">
              <Controller
                control={control}
                name="status"
                render={({ field }) => (
                  <FormSelectRoot value={field.value} onValueChange={field.onChange} size="3">
                    <Select.Trigger id="add-tx-status" />
                    <Select.Content>
                      {TRANSACTION_STATUSES.map((s) => (
                        <Select.Item key={s} value={s}>{TRANSACTION_STATUS_LABELS[s]}</Select.Item>
                      ))}
                    </Select.Content>
                  </FormSelectRoot>
                )}
              />
            </FormField>

            <FormField label="Review status" htmlFor="add-tx-review-status">
              <Controller
                control={control}
                name="review_status"
                render={({ field }) => (
                  <FormSelectRoot value={field.value} onValueChange={field.onChange} size="3">
                    <Select.Trigger id="add-tx-review-status" />
                    <Select.Content>
                      {REVIEW_STATUSES.map((s) => (
                        <Select.Item key={s} value={s}>{REVIEW_STATUS_LABELS[s]}</Select.Item>
                      ))}
                    </Select.Content>
                  </FormSelectRoot>
                )}
              />
            </FormField>
          </FormSection>
        </Flex>

        {/* The buttons stay enabled: a refused submit names what's missing at each field and
            focuses the first one. */}
        <FormActions>
          {/* For a keyboard: a phone has none, and no room for the line. It takes the row's
              free width, at the left end. */}
          <Box display={{ initial: 'none', sm: 'block' }} flexGrow="1">
            <Text as="p" size="1" color="gray">
              Enter in the amount or description adds it; Ctrl+Enter or ⌘+Enter adds it and starts another.
            </Text>
          </Box>
          <Button size="3" type="button" variant="soft" color="gray" onClick={handleCancel}>
            Cancel
          </Button>
          <Button
            size="3"
            type="button"
            variant="soft"
            color="gray"
            disabled={saving}
            aria-keyshortcuts="Control+Enter Meta+Enter"
            onClick={() => void save(true)()}
          >
            Add another
          </Button>
          <Button size="3" type="submit" disabled={saving} loading={saving}>
            Add transaction
          </Button>
        </FormActions>
      </FormCard>
    </PageContainer>
  );
};

export default AddTransactionPage;
