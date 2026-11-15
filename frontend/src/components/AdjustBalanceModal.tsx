import React, { useMemo } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Dialog, Flex, Text, Button } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import CurrencyInput from './CurrencyInput';
import { nullableAmountInput, refuseAmountPastColumn } from './forms/optionalAmount';
import { fieldErrorProps } from './forms/FieldError';
import { FormField } from './FormSection';
import FormActions from './FormActions';
import KeyValueList, { KeyValueRow } from './KeyValueList';
import { Money, ledgerMoney } from './LedgerMoneyFormat';
import { useAdjustBalanceMutation } from '../hooks/queries';
import { useFormReset } from '../hooks/useFormReset';

interface AdjustBalanceModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountUuid: string;
  accountName: string;
  /** The account's current (event-based) balance, in the same pre-signed convention. */
  /** null when the balance is unavailable; the server computes the delta either way. */
  currentBalance: number | null;
  /**
   * The balance the bank last reported, when the account is connected to one: offered as the
   * new balance in one click. The field still starts empty.
   */
  bankBalance?: number | null | undefined;
}

interface AdjustBalanceFormData {
  /** null until a balance is entered. */
  targetBalance: number | null;
}


const FIELD_ID = 'adjust-target-balance';

/** A new balance, entered, and (when the current one is known) different from it. */
export const adjustBalanceSchema = (currentBalance: number | null) =>
  z.object({
    // NaN is text the box can't read (nullableAmountInput): refused as no balance is.
    targetBalance: z
      .number({ error: 'Enter the balance the account should have.' })
      .nullable()
      .refine((target) => target !== null, 'Enter the balance the account should have.')
      .refine(
        (target) => target === null || currentBalance === null || Math.abs(target - currentBalance) >= 0.01,
        'That is the balance it has already.'
      )
      .superRefine(refuseAmountPastColumn),
  });

/**
 * Adjust an account's balance to a user-entered target. Shows the current balance
 * so the entered value is unambiguous for any account type, previews the delta,
 * and posts a single balance-adjustment transaction for the difference.
 *
 * react-hook-form with adjustBalanceSchema; the field starts empty each time the
 * dialog opens.
 */
const AdjustBalanceModal: React.FC<AdjustBalanceModalProps> = ({
  open,
  onOpenChange,
  accountUuid,
  accountName,
  currentBalance,
  bankBalance,
}) => {
  const adjust = useAdjustBalanceMutation();
  const schema = useMemo(() => adjustBalanceSchema(currentBalance), [currentBalance]);
  const {
    control,
    handleSubmit,
    reset,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<AdjustBalanceFormData>({
    defaultValues: { targetBalance: null },
    resolver: zodResolver(schema) as never,
    shouldFocusError: false,
  });
  // The field starts empty each time the dialog opens.
  useFormReset(reset, { targetBalance: null }, [open]);
  const targetBalance = useWatch({ control, name: 'targetBalance' });

  const adjustment =
    targetBalance === null || Number.isNaN(targetBalance) || currentBalance === null
      ? null
      : Math.round((targetBalance - currentBalance) * 100) / 100;
  const noChange = adjustment !== null && Math.abs(adjustment) < 0.01;

  const onSubmit = async ({ targetBalance: target }: AdjustBalanceFormData) => {
    try {
      const result = await adjust.mutateAsync({ uuid: accountUuid, targetBalance: target as number });
      if (result.adjusted) {
        toast.success(`Balance adjusted to ${ledgerMoney(result.balance)}`);
      } else {
        toast(result.message ?? 'Balance already matches; no adjustment created.');
      }
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not adjust balance');
    }
  };

  // The bank's figure is worth offering only when it is one, and isn't the balance already.
  const offerBank =
    bankBalance !== null && bankBalance !== undefined && (currentBalance === null || Math.abs(bankBalance - currentBalance) >= 0.01)
      ? bankBalance
      : null;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="440px">
        <Dialog.Title>Adjust balance</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Enter the balance you want {accountName} to reflect. A single balance-adjustment
          transaction will be added for the difference.
        </Dialog.Description>

        <form onSubmit={handleSubmit(onSubmit, () => document.getElementById(FIELD_ID)?.focus())} noValidate>
          <Flex direction="column" gap="4">
            <KeyValueList density="compact">
              <KeyValueRow
                label="Current balance"
                value={currentBalance === null ? 'Unavailable' : <Money amount={currentBalance} />}
                {...(currentBalance === null ? { tone: 'gray' as const } : {})}
              />
              {offerBank !== null && <KeyValueRow label="At the bank" value={<Money amount={offerBank} />} />}
            </KeyValueList>

            <FormField label="New balance" htmlFor={FIELD_ID} error={errors.targetBalance?.message}>
              <Controller
                control={control}
                name="targetBalance"
                render={({ field }) => (
                  <CurrencyInput
                    id={FIELD_ID}
                    {...nullableAmountInput(field.value, field.onChange)}
                    onBlur={field.onBlur}
                    allowNegative
                    placeholder="0.00"
                    {...fieldErrorProps(FIELD_ID, errors.targetBalance)}
                  />
                )}
              />
              {offerBank !== null && (
                <Flex>
                  <Button
                    type="button"
                    size="1"
                    variant="ghost"
                    onClick={() => setValue('targetBalance', offerBank, { shouldDirty: true, shouldValidate: true })}
                  >
                    Use the bank’s balance
                  </Button>
                </Flex>
              )}
            </FormField>

            {adjustment !== null && (
              <KeyValueList density="compact">
                <KeyValueRow
                  total
                  label="Adjustment"
                  value={noChange ? <Text color="gray">No change</Text> : <Money amount={adjustment} tone="signed" plusSign negative="sign" />}
                />
              </KeyValueList>
            )}

            <FormActions>
              <Dialog.Close>
                <Button type="button" size="3" variant="soft" color="gray">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button type="submit" size="3" disabled={isSubmitting || adjust.isPending}>
                {adjust.isPending ? 'Adjusting…' : 'Adjust balance'}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default AdjustBalanceModal;
