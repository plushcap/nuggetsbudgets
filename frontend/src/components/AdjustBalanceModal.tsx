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
import { centsToAmount, toCents } from '../utils/currency';
import { formatInstantDate } from '../utils/dateUtils';
import { SMALL_TEXT } from './templateStyles';
import { errorMessage } from '../utils/errors';

interface AdjustBalanceModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountUuid: string;
  accountName: string;
  /** The account's current (event-based) balance, in the same pre-signed convention. */
  /** null when the balance is unavailable; the server computes the delta either way. */
  currentBalance: number | null;
  /**
   * The balance the bank last reported, when the account is connected to one. Where it
   * differs from the account's, the dialog opens with it as the new balance, so confirming
   * records the exact difference; changed, it is offered again in one click.
   */
  bankBalance?: number | null | undefined;
  /** When the bank reported it (an instant): said beside the figure filled in from it. */
  bankBalanceDate?: string | null | undefined;
  /**
   * False when the bank's figure is a total this balance can't be set against (a broker's
   * securities plus cash, beside the account's cash alone: `bankTotalIncludesHoldings`). The
   * dialog then starts empty, as it does with no bank balance.
   */
  bankBalanceComparable?: boolean | undefined;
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
        (target) => target === null || Number.isNaN(target) || currentBalance === null || toCents(target) !== toCents(currentBalance),
        'That is the balance it has already.'
      )
      .superRefine(refuseAmountPastColumn),
  });

/**
 * The new balance the dialog opens with: the bank's, when it is one this balance can be set
 * against and the two differ by a cent or more; else none (the field starts empty). Compared in
 * whole cents, and both pre-signed (a debt's are below zero), so the target is the bank's
 * figure as it stands for an asset and a liability alike.
 */
export const bankTargetBalance = (
  currentBalance: number | null,
  bankBalance: number | null | undefined,
  comparable = true,
): number | null => {
  if (!comparable || currentBalance === null || bankBalance === null || bankBalance === undefined) return null;
  if (!Number.isFinite(bankBalance) || !Number.isFinite(currentBalance)) return null;
  const bankCents = toCents(bankBalance);
  return bankCents === toCents(currentBalance) ? null : centsToAmount(bankCents);
};

/**
 * Adjust an account's balance to a user-entered target. Shows the current balance
 * so the entered value is unambiguous for any account type, previews the delta,
 * and posts a single balance-adjustment transaction for the difference.
 *
 * react-hook-form with adjustBalanceSchema. Each time the dialog opens the field starts
 * from the bank's balance when there is one to match (`bankTargetBalance`), and says so;
 * otherwise it starts empty.
 */
const AdjustBalanceModal: React.FC<AdjustBalanceModalProps> = ({
  open,
  onOpenChange,
  accountUuid,
  accountName,
  currentBalance,
  bankBalance,
  bankBalanceDate,
  bankBalanceComparable = true,
}) => {
  const adjust = useAdjustBalanceMutation();
  const schema = useMemo(() => adjustBalanceSchema(currentBalance), [currentBalance]);
  const bankTarget = bankTargetBalance(currentBalance, bankBalance, bankBalanceComparable);
  const {
    control,
    handleSubmit,
    reset,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<AdjustBalanceFormData>({
    defaultValues: { targetBalance: bankTarget },
    resolver: zodResolver(schema) as never,
    shouldFocusError: false,
  });
  // Each time the dialog opens: the bank's balance where there is one to match, else empty.
  useFormReset(reset, { targetBalance: bankTarget }, [open]);
  const targetBalance = useWatch({ control, name: 'targetBalance' });

  // The difference the adjustment records, in whole cents.
  const adjustment =
    targetBalance === null || Number.isNaN(targetBalance) || currentBalance === null
      ? null
      : centsToAmount(toCents(targetBalance) - toCents(currentBalance));
  const noChange = adjustment === 0;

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
      toast.error(errorMessage(err, 'Could not adjust balance'));
    }
  };

  // The bank's figure is worth offering only when it is one this balance can be set against,
  // and isn't the balance already.
  const offerBank =
    bankBalanceComparable && bankBalance !== null && bankBalance !== undefined && (currentBalance === null || toCents(bankBalance) !== toCents(currentBalance))
      ? bankBalance
      : null;
  // Whether the field holds the figure the dialog filled in from the bank: said under it, with
  // the bank's day, until the person types another.
  const holdsBankTarget =
    bankTarget !== null && targetBalance !== null && !Number.isNaN(targetBalance) && toCents(targetBalance) === toCents(bankTarget);
  const bankAsOf = formatInstantDate(bankBalanceDate ?? null, undefined, { month: 'short', day: 'numeric', year: 'numeric' });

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
              {holdsBankTarget && (
                <Text as="p" color="gray" className={SMALL_TEXT}>
                  Filled in from the bank’s balance{bankAsOf ? ` as of ${bankAsOf}` : ''}, so the adjustment is the exact
                  difference. Change it if the account should hold something else.
                </Text>
              )}
              {offerBank !== null && !holdsBankTarget && (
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
