import React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { z } from 'zod';
import type { Loan } from '@nuggets/shared';
import { useAdjustBalanceMutation } from '../../hooks/queries';
import { useFormReset } from '../../hooks/useFormReset';
import CurrencyInput from '../CurrencyInput';
import FormActions from '../FormActions';
import { FormField } from '../FormSection';
import { fieldErrorProps } from '../forms/FieldError';
import { nullableAmountInput, refuseAmountPastColumn } from '../forms/optionalAmount';
import { apiErrorMessage } from '../../utils/errors';
import { toCents } from '../../utils/currency';

const FIELD_ID = 'loan-owed-now';
const MISSING = 'Enter what you owe, from your lender’s latest statement.';

interface OwedForm {
  owed: number | null;
}

const owedSchema = (present: number | null) =>
  z.object({
    owed: z
      .number({ error: MISSING })
      .nullable()
      .refine((owed) => owed !== null, MISSING)
      .refine((owed) => owed === null || owed >= 0, 'What you owe can’t be below 0.')
      .refine((owed) => owed === null || present === null || toCents(owed) !== toCents(present), 'That is what it says already.')
      .superRefine(refuseAmountPastColumn),
  });

interface UpdateOwedDialogProps {
  loan: Loan;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** What a loan owes now, for an account kept by hand: the account's balance, set to that much owed. */
const UpdateOwedDialog: React.FC<UpdateOwedDialogProps> = ({ loan, open, onOpenChange }) => {
  const adjust = useAdjustBalanceMutation();
  const { control, handleSubmit, reset, formState: { errors } } = useForm<OwedForm>({
    defaultValues: { owed: null },
    resolver: zodResolver(owedSchema(loan.owed)),
  });
  useFormReset(reset, { owed: null }, [open]);

  const save = async ({ owed }: OwedForm) => {
    if (owed === null) return;
    try {
      // A debt's balance is below zero.
      await adjust.mutateAsync({ uuid: loan.account.uuid, targetBalance: owed === 0 ? 0 : -owed });
      toast.success('Balance updated');
      onOpenChange(false);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t update the balance'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="440px">
        <Dialog.Title>Update the balance</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          The account {loan.account.name} records the difference as a balance adjustment, dated today.
        </Dialog.Description>
        <form onSubmit={(event) => void handleSubmit(save)(event)} noValidate>
          <Flex direction="column" gap="4">
            <FormField label="Owed now" htmlFor={FIELD_ID} required error={errors.owed?.message}>
              <Controller
                control={control}
                name="owed"
                render={({ field }) => (
                  <CurrencyInput id={FIELD_ID} ref={field.ref} size="3" onBlur={field.onBlur} {...nullableAmountInput(field.value, field.onChange)} {...fieldErrorProps(FIELD_ID, errors.owed)} />
                )}
              />
            </FormField>
            <FormActions>
              <Dialog.Close>
                <Button size="3" type="button" variant="soft" color="gray">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button size="3" type="submit" loading={adjust.isPending}>
                Update
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default UpdateOwedDialog;
