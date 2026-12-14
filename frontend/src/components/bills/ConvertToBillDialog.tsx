import React, { useEffect, useId } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { toast } from 'react-hot-toast';
import { Button, Dialog, Flex, Select } from '@radix-ui/themes';
import FormSelectRoot from '../forms/FormSelectRoot';
import { useBudgetItemUsageQuery, useUpdateBudgetItemMutation } from '../../hooks/queries';
import { ledgerMoney } from '../LedgerMoneyFormat';
import CurrencyInput from '../CurrencyInput';
import { amountRangeProblem, nullableAmountInput } from '../forms/optionalAmount';
import RadixDatePicker, { INVALID_TYPED_DATE_MESSAGE, isTypedDateValid } from '../RadixDatePicker';
import { fieldErrorProps, fieldErrorDescribedBy } from '../forms/FieldError';
import FormSection, { FormField } from '../FormSection';
import FormActions from '../FormActions';
import Notice from '../Notice';
import { DefinitionLockedNote } from '../budget/DefinitionLock';
import { apiErrorMessage } from '../../utils/errors';
import { BILL_SCHEDULES, billKind, billScheduleKey, billScheduleOf } from '../../utils/billSchedule';

interface ConvertValues {
  amount: number | null;
  /** The Frequency chosen: how often it's due, and whether it saves up in an envelope (`BILL_SCHEDULES`). */
  schedule: string;
  dueDate: string;
}

/** A Frequency the list has, else Yearly. */
const scheduleOrYearly = (key: string) => billScheduleOf(key) ?? { months: 12, envelope: true };

interface ConvertToBillDialogProps {
  open: boolean;
  onClose: () => void;
  /** `rollover`: it's an envelope now, so it can only become a monthly bill paid from each month's budget once empty. */
  item: { uuid: string; name: string; rollover?: boolean };
  /** Start from what the item has: an envelope's target amount and date, a monthly item's budget. */
  defaults: { amount?: number | null; dueDate?: string | null; frequency?: number };
}

/**
 * Turn an expense, monthly or envelope, into a bill: give it an amount, how
 * often it's due and its next due date. It keeps its name and history; a bill
 * due less often than monthly, or a monthly one saved in an envelope, saves up
 * as an envelope (an envelope keeps its balance, a monthly item starts with
 * what's left this month). From then on it's tracked on the Bills page and in
 * the forecast.
 */
const ConvertToBillDialog: React.FC<ConvertToBillDialogProps> = ({ open, onClose, item, defaults }) => {
  const fieldId = useId();
  const update = useUpdateBudgetItemMutation();
  // Its usage: its balance, and whether its history fixes its rolling over.
  const usage = useBudgetItemUsageQuery(open ? item.uuid : null);
  // Yearly unless told; an envelope offered as monthly stays one: "Monthly, saved in an envelope".
  const defaultSchedule = billScheduleKey(defaults.frequency ?? 12, !!item.rollover);
  const { control, handleSubmit, reset, formState: { errors } } = useForm<ConvertValues>({
    defaultValues: { amount: null, schedule: defaultSchedule, dueDate: '' },
  });

  useEffect(() => {
    if (open) reset({ amount: defaults.amount || null, schedule: defaultSchedule, dueDate: defaults.dueDate ?? '' });
  }, [open, defaults.amount, defaults.dueDate, defaultSchedule, reset]);

  // Only an empty envelope can stop saving up.
  const balance = usage.data?.balance ?? 0;
  const { envelope } = scheduleOrYearly(useWatch({ control, name: 'schedule' }));
  const holdsMoney = !!item.rollover && !envelope && balance !== 0;
  // Whether it saves up in an envelope: a change of that its history fixes.
  const definitionLocked = usage.data?.definition_locked === true;
  const rolloverLocked = definitionLocked && envelope !== !!item.rollover;
  const blocked = holdsMoney || rolloverLocked;

  const onSubmit = async ({ amount, schedule, dueDate }: ConvertValues) => {
    const { months, envelope } = scheduleOrYearly(schedule);
    try {
      await update.mutateAsync({
        uuid: item.uuid,
        data: {
          isbill: true,
          recurring_payment: true,
          recurring_payment_amount: amount ?? 0,
          recurring_payment_frequency: months,
          recurring_next_payment_date: dueDate,
          subtype: 'Fixed',
          // Whether it saves up, as its Frequency chose. Once its history fixes its kind it keeps
          // the type and rollover it has: neither is sent.
          ...(definitionLocked ? {} : billKind(envelope)),
          rollover_target_amount: amount ?? 0,
        },
      });
      toast.success(`${item.name} is now a bill`);
      onClose();
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t convert it to a bill'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Content maxWidth="480px">
        <Dialog.Title>Convert to a bill</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {item.name} keeps its transactions and budget history, and shows on the Bills page and in the forecast. Unsaved changes on this page aren’t kept.
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <FormSection columns={1}>
              <FormField label="Bill amount" htmlFor="convert-amount" error={errors.amount?.message}>
                <Controller
                  control={control}
                  name="amount"
                  rules={{ validate: (value) => (value != null && value > 0 ? (amountRangeProblem(value) ?? true) : 'Give the bill’s amount.') }}
                  render={({ field }) => (
                    <CurrencyInput id="convert-amount" size="3" {...nullableAmountInput(field.value, field.onChange)} {...fieldErrorProps('convert-amount', errors.amount)} />
                  )}
                />
              </FormField>
              <FormField label="How often it’s due" htmlFor={`${fieldId}-frequency`}>
                <Controller
                  control={control}
                  name="schedule"
                  render={({ field }) => (
                    <FormSelectRoot size="3" value={field.value} onValueChange={field.onChange}>
                      <Select.Trigger id={`${fieldId}-frequency`} />
                      <Select.Content>
                        {BILL_SCHEDULES.map(({ months, envelope, label }) => (
                          <Select.Item key={label} value={billScheduleKey(months, envelope)}>{label}</Select.Item>
                        ))}
                      </Select.Content>
                    </FormSelectRoot>
                  )}
                />
              </FormField>
              <FormField label="Next due date" htmlFor={`${fieldId}-due-date`} labelId={`${fieldId}-next-due`} error={errors.dueDate?.message}>
                <Controller
                  control={control}
                  name="dueDate"
                  rules={{ required: 'Give its next due date.', validate: (value) => isTypedDateValid(value) || INVALID_TYPED_DATE_MESSAGE }}
                  render={({ field }) => (
                    <RadixDatePicker
                      size="3"
                      aria-labelledby={`${fieldId}-next-due`}
                      aria-describedby={fieldErrorDescribedBy(`${fieldId}-due-date`, errors.dueDate)}
                      value={field.value}
                      onChange={(value) => field.onChange(value || '')}
                    />
                  )}
                />
              </FormField>
            </FormSection>
            {rolloverLocked && <DefinitionLockedNote name={item.name} />}
            {holdsMoney && !rolloverLocked && (
              <Notice tone="warn">
                It holds {ledgerMoney(balance)}. A monthly bill paid from each month’s budget doesn’t save up, so transfer that to another budget item from the Budget page first, or pick a frequency that saves up in an envelope.
              </Notice>
            )}
            <FormActions>
              <Dialog.Close><Button size="3" type="button" variant="soft" color="gray">Cancel</Button></Dialog.Close>
              <Button size="3" type="submit" loading={update.isPending} disabled={blocked || usage.isLoading}>Convert</Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default ConvertToBillDialog;
