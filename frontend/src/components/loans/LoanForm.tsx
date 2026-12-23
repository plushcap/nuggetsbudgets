import React, { useId, useState } from 'react';
import { Controller, useFieldArray, useForm, useWatch, type FieldError as FormError, type FieldPath } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Box, Button, Flex, IconButton, SegmentedControl, Select, Text, TextArea, TextField } from '@radix-ui/themes';
import { Plus, X } from 'lucide-react';
import { ACCOUNT_TYPE_LABELS, budgetExpenseType, LOAN_ACCOUNT_TYPES, LOAN_KINDS, LOAN_KIND_LABELS, type Loan, type LoanKind } from '@nuggets/shared';
import { useAccountsQuery, useBudgetItemsQuery, useCategoriesQuery, useLoansQuery } from '../../hooks/queries';
import { useHouseholdToday } from '../../hooks/useHouseholdToday';
import type { BudgetItem } from '../../services/api';
import CategoryPicker from '../CategoryPicker';
import CurrencyInput from '../CurrencyInput';
import FormActions from '../FormActions';
import FormCard from '../FormCard';
import FormSection, { FormField } from '../FormSection';
import RadixBudgetItemSelector from '../RadixBudgetItemSelector';
import RadixDatePicker from '../RadixDatePicker';
import { ledgerMoney } from '../LedgerMoneyFormat';
import FormSelectRoot from '../forms/FormSelectRoot';
import PhotoField from '../forms/PhotoField';
import { fieldErrorDescribedBy, fieldErrorProps } from '../forms/FieldError';
import { UNREADABLE_REQUIRED_AMOUNT_MESSAGE, optionalAmountInput, withUnreadableAmounts } from '../forms/optionalAmount';
import { EMPTY_LIST } from '../../utils/emptyList';
import { ownImageSrc } from '../../utils/safeUrls';
import { withAccountNumber } from '../../utils/accountNumber';
import { accountTypeOf, loanFormSchema, loanFormOf, type LoanFormData } from './loanFormData';

/** The picture a form sends: a new one, none (the stored one removed), or undefined to leave it as it is. */
export type LoanPicture = File | null | undefined;

interface LoanFormProps {
  /** The loan being edited; none for a new one. */
  loan?: Loan;
  saving: boolean;
  onSave: (values: LoanFormData, picture: LoanPicture, today: string) => void;
  onCancel: () => void;
}

/** Whether a budget item can pay a loan: an active bill due every month, on a day, with an amount. The server checks the same. */
const canPay = (item: BudgetItem): boolean =>
  item.isbill &&
  item.expense_type !== budgetExpenseType.enum.Income &&
  (item.status ?? 'active') === 'active' &&
  item.recurring_payment_frequency === 1 &&
  item.recurring_next_payment_date !== null &&
  !!(item.default_budget_amount || item.recurring_payment_amount);

/** What a budget item pays a month, as a loan reads it. */
const billAmount = (item: BudgetItem): number => Math.abs(item.default_budget_amount || item.recurring_payment_amount || 0);

/**
 * A loan's form, to add one and to edit one: what it is, the account its balance is in and the
 * bill that pays it (each chosen, or made with the loan), then its rate, and the rest folded away.
 */
const LoanForm: React.FC<LoanFormProps> = ({ loan, saving, onSave, onCancel }) => {
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const { today } = useHouseholdToday();
  const { data: loansAnswer } = useLoansQuery();
  const { data: accounts = EMPTY_LIST } = useAccountsQuery();
  const { data: budgetItems = EMPTY_LIST } = useBudgetItemsQuery();
  const { data: categories = [] } = useCategoriesQuery();

  const [picture, setPicture] = useState<LoanPicture>(undefined);
  const [preview, setPreview] = useState<string | null>(ownImageSrc(loan?.image_path) ?? null);
  const pickPicture = (file: File) => {
    setPicture(file);
    const reader = new FileReader();
    reader.onloadend = () => setPreview(reader.result as string);
    reader.readAsDataURL(file);
  };

  const {
    control,
    register,
    handleSubmit,
    setValue,
    formState: { errors },
  } = useForm<LoanFormData>({
    defaultValues: loanFormOf(loan),
    resolver: withUnreadableAmounts(zodResolver(loanFormSchema), { owed: UNREADABLE_REQUIRED_AMOUNT_MESSAGE, bill_amount: UNREADABLE_REQUIRED_AMOUNT_MESSAGE }),
  });
  const rates = useFieldArray({ control, name: 'rates' });
  const accountMode = useWatch({ control, name: 'account_mode' });
  const billMode = useWatch({ control, name: 'bill_mode' });
  const billUuid = useWatch({ control, name: 'bill_uuid' });

  // An account or a bill is one loan's: the other loans' aren't offered.
  const others = (loansAnswer?.loans ?? EMPTY_LIST).filter((other) => other.uuid !== loan?.uuid);
  const takenAccounts = new Set(others.map((other) => other.account.uuid));
  const takenBills = new Set(others.map((other) => other.bill?.uuid));
  const loanAccounts = accounts.filter(
    (account) => account.uuid === loan?.account.uuid || (LOAN_ACCOUNT_TYPES.some((type) => type === account.account_type) && !account.close_account && !takenAccounts.has(account.uuid)),
  );
  const bills = budgetItems.filter((item) => item.uuid === loan?.bill?.uuid || (canPay(item) && !takenBills.has(item.uuid)));
  const bill = bills.find((item) => item.uuid === billUuid);

  const amountField = (name: 'original_amount' | 'escrow_amount' | 'owed' | 'bill_amount') => (
    <Controller
      control={control}
      name={name}
      render={({ field }) => <CurrencyInput id={id(name)} {...optionalAmountInput(field)} {...fieldErrorProps(id(name), errors[name])} size="3" />}
    />
  );
  const dayField = (name: 'start_date' | 'next_payment_date' | `rates.${number}.effective_date`, error: FormError | undefined, clearable = false) => (
    <Controller
      control={control}
      name={name as FieldPath<LoanFormData>}
      render={({ field }) => (
        <RadixDatePicker
          id={id(name)}
          aria-labelledby={id(`${name}-label`)}
          aria-describedby={fieldErrorDescribedBy(id(name), error)}
          value={String(field.value ?? '')}
          onChange={field.onChange}
          clearable={clearable}
          size="3"
        />
      )}
    />
  );
  const rateField = (at: number) => (
    <TextField.Root
      id={id(`rate-${at}`)}
      size="3"
      inputMode="decimal"
      autoComplete="off"
      placeholder="6.5"
      {...register(`rates.${at}.rate`)}
      {...fieldErrorProps(id(`rate-${at}`), errors.rates?.[at]?.rate)}
    >
      <TextField.Slot side="right">%</TextField.Slot>
    </TextField.Root>
  );

  return (
    <FormCard onSubmit={(event) => void handleSubmit((values) => onSave(values, picture, today))(event)}>
      <FormSection>
        <PhotoField
          id={id('photo')}
          preview={preview}
          alt="Loan preview"
          onPick={pickPicture}
          onRemove={() => {
            setPicture(loan?.image_path ? null : undefined);
            setPreview(null);
          }}
        />
        <FormField label="Name" htmlFor={id('name')} required error={errors.name?.message}>
          <TextField.Root id={id('name')} size="3" maxLength={100} autoComplete="off" placeholder="e.g. Home mortgage, Car loan" {...fieldErrorProps(id('name'), errors.name)} {...register('name')} />
        </FormField>
        <FormField label="Kind" htmlFor={id('kind')}>
          <Controller
            control={control}
            name="kind"
            render={({ field }) => (
              <FormSelectRoot value={field.value} onValueChange={(kind) => {
                  field.onChange(kind as LoanKind);
                  setValue('account_type', accountTypeOf(kind as LoanKind));
                }} size="3">
                <Select.Trigger id={id('kind')} />
                <Select.Content>
                  {LOAN_KINDS.map((kind) => (
                    <Select.Item key={kind} value={kind}>
                      {LOAN_KIND_LABELS[kind]}
                    </Select.Item>
                  ))}
                </Select.Content>
              </FormSelectRoot>
            )}
          />
        </FormField>
        <FormField label="Interest rate" htmlFor={id('rate-0')} required error={errors.rates?.[0]?.rate?.message}>
          {rateField(0)}
        </FormField>
        <FormField label="Lender’s website" htmlFor={id('website')} error={errors.website?.message}>
          <TextField.Root id={id('website')} size="3" inputMode="url" autoComplete="off" placeholder="https://" {...register('website')} {...fieldErrorProps(id('website'), errors.website)} />
        </FormField>
      </FormSection>

      <FormSection title="Account" description="What you owe is this account’s balance.">
        {!loan && (
          <Box gridColumn="1 / -1">
            <Controller
              control={control}
              name="account_mode"
              render={({ field }) => (
                <SegmentedControl.Root value={field.value} onValueChange={field.onChange} aria-label="The loan’s account">
                  <SegmentedControl.Item value="new">New account</SegmentedControl.Item>
                  <SegmentedControl.Item value="existing">One I have</SegmentedControl.Item>
                </SegmentedControl.Root>
              )}
            />
          </Box>
        )}
        {accountMode === 'existing' ? (
          <FormField
            label="Account"
            htmlFor={id('account_uuid')}
            required
            span="full"
            error={errors.account_uuid?.message}
            hint={loanAccounts.length === 0 ? 'No loan, mortgage or line of credit account is free. Make a new one.' : undefined}
          >
            <Controller
              control={control}
              name="account_uuid"
              render={({ field }) => (
                <FormSelectRoot value={field.value} onValueChange={field.onChange} size="3" disabled={loanAccounts.length === 0}>
                  <Select.Trigger id={id('account_uuid')} placeholder="Choose the account" {...fieldErrorProps(id('account_uuid'), errors.account_uuid)} />
                  <Select.Content>
                    {loanAccounts.map((account) => (
                      <Select.Item key={account.uuid} value={account.uuid}>
                        {withAccountNumber(account.name, account.account_number)}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </FormSelectRoot>
              )}
            />
          </FormField>
        ) : (
          <>
            <FormField label="Account name" htmlFor={id('account_name')} error={errors.account_name?.message} hint="The loan’s name when left empty.">
              <TextField.Root id={id('account_name')} size="3" maxLength={100} autoComplete="off" {...register('account_name')} {...fieldErrorProps(id('account_name'), errors.account_name)} />
            </FormField>
            <FormField label="Type" htmlFor={id('account_type')}>
              <Controller
                control={control}
                name="account_type"
                render={({ field }) => (
                  <FormSelectRoot value={field.value} onValueChange={field.onChange} size="3">
                    <Select.Trigger id={id('account_type')} />
                    <Select.Content>
                      {LOAN_ACCOUNT_TYPES.map((type) => (
                        <Select.Item key={type} value={type}>
                          {ACCOUNT_TYPE_LABELS[type]}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </FormSelectRoot>
                )}
              />
            </FormField>
            <FormField label="Owed today" htmlFor={id('owed')} required error={errors.owed?.message}>
              {amountField('owed')}
            </FormField>
          </>
        )}
      </FormSection>

      <FormSection title="Bill" description="The bill’s monthly amount is the loan’s payment, and it shows on the Bills page.">
        <Box gridColumn="1 / -1">
          <Controller
            control={control}
            name="bill_mode"
            render={({ field }) => (
              <SegmentedControl.Root value={field.value} onValueChange={field.onChange} aria-label="The bill that pays the loan">
                <SegmentedControl.Item value="new">New bill</SegmentedControl.Item>
                <SegmentedControl.Item value="existing">One I have</SegmentedControl.Item>
                <SegmentedControl.Item value="none">None yet</SegmentedControl.Item>
              </SegmentedControl.Root>
            )}
          />
        </Box>
        {billMode === 'new' && (
          <>
            <FormField label="Payment each month" htmlFor={id('bill_amount')} required error={errors.bill_amount?.message} hint="All of it, escrow included.">
              {amountField('bill_amount')}
            </FormField>
            <FormField label="Next payment" htmlFor={id('next_payment_date')} labelId={id('next_payment_date-label')} required error={errors.next_payment_date?.message}>
              {dayField('next_payment_date', errors.next_payment_date)}
            </FormField>
            <FormField label="Bill name" htmlFor={id('bill_name')} error={errors.bill_name?.message} hint="The loan’s name when left empty.">
              <TextField.Root id={id('bill_name')} size="3" maxLength={100} autoComplete="off" {...register('bill_name')} {...fieldErrorProps(id('bill_name'), errors.bill_name)} />
            </FormField>
            <FormField label="Category" htmlFor={id('category')} labelId={id('category-label')}>
              <Controller
                control={control}
                name="bill_category_id"
                render={({ field }) => (
                  <CategoryPicker id={id('category')} aria-labelledby={id('category-label')} value={field.value} onChange={field.onChange} categories={categories} allowNone />
                )}
              />
            </FormField>
          </>
        )}
        {billMode === 'existing' && (
          <FormField
            label="Bill"
            htmlFor={id('bill_uuid')}
            labelId={id('bill_uuid-label')}
            required
            span="full"
            error={errors.bill_uuid?.message}
            hint={bill ? `Pays ${ledgerMoney(billAmount(bill))} a month.` : 'A bill due every month, with an amount and a due date.'}
          >
            <Controller
              control={control}
              name="bill_uuid"
              render={({ field }) => (
                <RadixBudgetItemSelector
                  id={id('bill_uuid')}
                  aria-labelledby={id('bill_uuid-label')}
                  aria-describedby={fieldErrorDescribedBy(id('bill_uuid'), errors.bill_uuid)}
                  value={bill?.id ?? null}
                  onChange={(chosen) => field.onChange(bills.find((item) => item.id === chosen)?.uuid ?? '')}
                  budgetItems={bills}
                  placeholder="Choose the bill"
                />
              )}
            />
          </FormField>
        )}
        {billMode === 'none' && (
          <Text as="p" size="2" color="gray" className="col-span-full">
            Without a bill there is no payment to work with, so no payoff date.
          </Text>
        )}
      </FormSection>

      <FormSection title="Terms (optional)" collapsible defaultOpen={!!loan} forceOpen={!!(errors.original_amount || errors.start_date || errors.term_months || errors.escrow_amount || errors.rates)}>
        <FormField label="Amount borrowed" htmlFor={id('original_amount')} error={errors.original_amount?.message} hint="Shows how much is paid off so far.">
          {amountField('original_amount')}
        </FormField>
        <FormField label="Began on" htmlFor={id('start_date')} labelId={id('start_date-label')} error={errors.start_date?.message}>
          {dayField('start_date', errors.start_date, true)}
        </FormField>
        <FormField label="Term (months)" htmlFor={id('term_months')} error={errors.term_months?.message} hint="A 30-year loan is 360.">
          <TextField.Root id={id('term_months')} size="3" inputMode="numeric" autoComplete="off" placeholder="360" {...register('term_months')} {...fieldErrorProps(id('term_months'), errors.term_months)} />
        </FormField>
        <FormField label="Escrow each month" htmlFor={id('escrow_amount')} error={errors.escrow_amount?.message} hint="The part of the payment that is taxes, insurance or fees.">
          {amountField('escrow_amount')}
        </FormField>
        <Flex direction="column" gap="3" gridColumn="1 / -1">
          {rates.fields.map((field, at) =>
            at === 0 ? null : (
              <Flex key={field.id} gap="3" align="start" wrap="wrap">
                <Box flexGrow="1">
                  <FormField label="Rate changes on" htmlFor={id(`rates.${at}.effective_date`)} labelId={id(`rates.${at}.effective_date-label`)} required error={errors.rates?.[at]?.effective_date?.message}>
                    {dayField(`rates.${at}.effective_date`, errors.rates?.[at]?.effective_date)}
                  </FormField>
                </Box>
                <Box flexGrow="1">
                  <FormField label="To" htmlFor={id(`rate-${at}`)} required error={errors.rates?.[at]?.rate?.message}>
                    {rateField(at)}
                  </FormField>
                </Box>
                <IconButton type="button" variant="ghost" color="gray" mt="6" onClick={() => rates.remove(at)} aria-label="Remove this rate change">
                  <X size={16} aria-hidden="true" />
                </IconButton>
              </Flex>
            ),
          )}
          <Flex align="center" gap="3" wrap="wrap">
            <Button type="button" size="2" variant="soft" color="gray" onClick={() => rates.append({ effective_date: '', rate: '' })}>
              <Plus size={14} aria-hidden="true" />
              Add a rate change
            </Button>
            <Text size="1" color="gray">
              For a rate that isn’t fixed.
            </Text>
          </Flex>
        </Flex>
        <FormField label="Notes" htmlFor={id('notes')} span="full">
          <TextArea id={id('notes')} size="3" rows={3} {...register('notes')} />
        </FormField>
      </FormSection>

      <FormActions>
        <Button size="3" type="button" variant="soft" color="gray" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="3" type="submit" disabled={saving} loading={saving}>
          {loan ? 'Save' : 'Add loan'}
        </Button>
      </FormActions>
    </FormCard>
  );
};

export default LoanForm;
