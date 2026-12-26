import React, { useId } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { z } from 'zod';
import type { DividendYearFund } from '@nuggets/shared';
import { useUpdateSecurityMutation } from '../../hooks/queries/investments';
import { useFormReset } from '../../hooks/useFormReset';
import { decimalTextProblem } from '../../utils/decimalText';
import { apiErrorMessage } from '../../utils/errors';
import FormActions from '../FormActions';
import { FormField, fieldHintId } from '../FormSection';
import { fieldErrorProps } from '../forms/FieldError';

const schema = z.object({
  percent: z.string().trim().superRefine((percent, context) => {
    if (percent === '') return;
    const problem = decimalTextProblem(percent, 2, { allowZero: true }) ?? (Number(percent) > 100 ? 'Enter a percent from 0 to 100.' : null);
    if (problem) context.addIssue({ code: 'custom', message: problem });
  }),
});

interface QualifiedShareDialogProps {
  fund: DividendYearFund | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** How much of a fund's dividends is qualified, which no bank transaction says: the fund company publishes it each year. */
const QualifiedShareDialog: React.FC<QualifiedShareDialogProps> = ({ fund, open, onOpenChange }) => {
  const id = useId();
  const update = useUpdateSecurityMutation();
  const defaults = { percent: fund?.qualified_percent == null ? '' : String(fund.qualified_percent) };
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<{ percent: string }>({ defaultValues: defaults, resolver: zodResolver(schema) });
  useFormReset(reset, defaults, [open, fund?.security?.uuid]);
  const security = fund?.security;
  if (!security) return null;

  const submit = async ({ percent }: { percent: string }) => {
    try {
      await update.mutateAsync({ uuid: security.uuid, data: { qualified_dividend_percent: percent === '' ? null : Number(percent) } });
      toast.success('Qualified share saved');
      onOpenChange(false);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t save the qualified share'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="440px">
        <Dialog.Title>{`Qualified dividends of ${security.ticker}`}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Qualified dividends are taxed at the lower long-term gains rates. The fund company publishes each fund’s share after the year ends.
        </Dialog.Description>
        <form onSubmit={(event) => void handleSubmit(submit)(event)} noValidate>
          <FormField label="Qualified share" htmlFor={id} hint="Empty counts a fund’s as none, and a company stock’s as all." error={errors.percent?.message}>
            <TextField.Root id={id} size="3" inputMode="decimal" autoComplete="off" {...register('percent')} {...fieldErrorProps(id, errors.percent, fieldHintId(id))}>
              <TextField.Slot side="right">%</TextField.Slot>
            </TextField.Root>
          </FormField>
          <Flex direction="column" mt="4">
            <FormActions>
              <Button type="button" variant="soft" color="gray" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={update.isPending}>
                Save
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default QualifiedShareDialog;
