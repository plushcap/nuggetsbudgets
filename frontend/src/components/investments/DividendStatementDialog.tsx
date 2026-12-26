import React, { useId } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { z } from 'zod';
import type { DividendYearAccount } from '@nuggets/shared';
import { useDeleteDividendStatementMutation, useSetDividendStatementMutation } from '../../hooks/queries';
import { useFormReset } from '../../hooks/useFormReset';
import { createDefaultDividendStatementForm, type DividendStatementFormData } from '../../types/forms';
import { apiErrorMessage } from '../../utils/errors';
import CurrencyInput from '../CurrencyInput';
import FormActions from '../FormActions';
import { FormField } from '../FormSection';
import { fieldErrorProps } from '../forms/FieldError';
import { UNREADABLE_AMOUNT_MESSAGE, nullableAmountInput, refuseAmountPastColumn } from '../forms/optionalAmount';

const amount = z.number({ error: UNREADABLE_AMOUNT_MESSAGE }).nullable().superRefine(refuseAmountPastColumn);
const schema = z.object({ ordinary_dividends: amount, qualified_dividends: amount, capital_gain_distributions: amount }).superRefine((form, ctx) => {
  if (form.ordinary_dividends === null) ctx.addIssue({ code: 'custom', path: ['ordinary_dividends'], message: 'Enter box 1a, or 0.' });
  else if ((form.qualified_dividends ?? 0) > form.ordinary_dividends) {
    ctx.addIssue({ code: 'custom', path: ['qualified_dividends'], message: 'Box 1b is part of box 1a, so it can’t be more.' });
  }
});

const BOXES = [
  ['ordinary_dividends', 'Total ordinary dividends', 'Box 1a'],
  ['qualified_dividends', 'Qualified dividends', 'Box 1b'],
  ['capital_gain_distributions', 'Total capital gain distributions', 'Box 2a'],
] as const;

interface DividendStatementDialogProps {
  year: number;
  account: DividendYearAccount | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Records an account's 1099-DIV for the year, which the tax estimate then counts in place of what was found. */
const DividendStatementDialog: React.FC<DividendStatementDialogProps> = ({ year, account, open, onOpenChange }) => {
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const save = useSetDividendStatementMutation();
  const remove = useDeleteDividendStatementMutation();
  const defaults = account?.statement ?? createDefaultDividendStatementForm();
  const {
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<DividendStatementFormData>({ defaultValues: defaults, resolver: zodResolver(schema) });
  useFormReset(reset, defaults, [open, account?.uuid]);
  if (!account) return null;

  const submit = async (values: DividendStatementFormData) => {
    try {
      await save.mutateAsync({
        year,
        accountUuid: account.uuid,
        body: { ordinary_dividends: values.ordinary_dividends ?? 0, qualified_dividends: values.qualified_dividends ?? 0, capital_gain_distributions: values.capital_gain_distributions ?? 0 },
      });
      toast.success('1099-DIV saved');
      onOpenChange(false);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t save the 1099-DIV'));
    }
  };
  const clear = async () => {
    try {
      await remove.mutateAsync({ year, accountUuid: account.uuid });
      toast.success('1099-DIV removed');
      onOpenChange(false);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t remove the 1099-DIV'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="440px">
        <Dialog.Title>{`${account.name} 1099-DIV for ${year}`}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          These boxes count in the tax estimate in place of the dividends Nuggets found in the account.
        </Dialog.Description>
        <form onSubmit={(event) => void handleSubmit(submit)(event)} noValidate>
          <Flex direction="column" gap="4">
            {BOXES.map(([name, label, hint]) => (
              <FormField key={name} label={label} hint={hint} htmlFor={id(name)} error={errors[name]?.message}>
                <Controller
                  control={control}
                  name={name}
                  render={({ field }) => (
                    <CurrencyInput id={id(name)} ref={field.ref} size="3" hideOwnHint onBlur={field.onBlur} {...nullableAmountInput(field.value, field.onChange)} {...fieldErrorProps(id(name), errors[name])} />
                  )}
                />
              </FormField>
            ))}
            <FormActions
              {...(account.statement
                ? {
                    start: (
                      <Button type="button" variant="ghost" color="red" onClick={() => void clear()} loading={remove.isPending}>
                        Remove
                      </Button>
                    ),
                  }
                : {})}
            >
              <Button type="button" variant="soft" color="gray" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={save.isPending}>
                Save
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default DividendStatementDialog;
