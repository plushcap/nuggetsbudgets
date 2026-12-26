import React, { useId } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Select, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { z } from 'zod';
import type { StockVestDetail } from '@nuggets/shared';
import { useUpdateStockVestMutation } from '../../hooks/queries';
import type { StockVestFactsFormData } from '../../types/forms';
import { mediumDate } from '../../utils/dateUtils';
import { decimalTextProblem } from '../../utils/decimalText';
import { apiErrorMessage } from '../../utils/errors';
import { SHARE_PLACES } from '../../utils/stockGrants';
import CurrencyInput from '../CurrencyInput';
import FormActions from '../FormActions';
import FormCard from '../FormCard';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { fieldErrorProps } from '../forms/FieldError';
import { UNREADABLE_AMOUNT_MESSAGE, nullableAmountInput } from '../forms/optionalAmount';
import { sharesText } from '../investments/LotsTable';

const NONE = 'none';

const schemaFor = (vested: number) =>
  z.object({
    price_per_share: z.number({ error: UNREADABLE_AMOUNT_MESSAGE }).positive('A price is above zero.').nullable(),
    shares_withheld: z.string().superRefine((text, ctx) => {
      if (text.trim() === '') return;
      const problem = decimalTextProblem(text, SHARE_PLACES, { allowZero: true }) ?? (Number(text) > vested ? `Only ${sharesText(vested)} shares vested.` : null);
      if (problem) ctx.addIssue({ code: 'custom', message: problem });
    }),
    paycheck_uuid: z.string(),
    holding_event_uuid: z.string(),
  });

const formFrom = ({ vest }: StockVestDetail): StockVestFactsFormData => ({
  price_per_share: vest.price_per_share,
  shares_withheld: vest.shares_withheld === null ? '' : String(vest.shares_withheld),
  paycheck_uuid: vest.paycheck?.uuid ?? NONE,
  holding_event_uuid: vest.holding_event?.uuid ?? NONE,
});

const linkOf = (value: string) => (value === NONE ? null : value);

/**
 * What happened when a vest's day came: the price it was valued at, the shares withheld for tax,
 * the paystub it is on and the shares that reached the brokerage account, the last two picked from
 * what the ledger has near that day.
 */
const VestFactsForm: React.FC<{ detail: StockVestDetail }> = ({ detail }) => {
  const { vest, nearby_paychecks, nearby_holding_events } = detail;
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const update = useUpdateStockVestMutation();
  const {
    control,
    register,
    handleSubmit,
    reset,
    formState: { errors, isDirty },
  } = useForm<StockVestFactsFormData>({ defaultValues: formFrom(detail), resolver: zodResolver(schemaFor(vest.shares)) });

  // The one linked already is offered even when it isn't near the vest's day.
  const paychecks = nearby_paychecks.map((p) => ({ uuid: p.uuid, words: `${mediumDate(p.pay_date)} · ${ledgerMoney(p.gross_pay)} gross` }));
  if (vest.paycheck && !paychecks.some((p) => p.uuid === vest.paycheck?.uuid)) paychecks.unshift({ uuid: vest.paycheck.uuid, words: mediumDate(vest.paycheck.pay_date) });
  const eventWords = (e: { event_date: string; shares: number | null; account: { name: string } }) => `${mediumDate(e.event_date)} · ${e.shares === null ? '' : `${sharesText(e.shares)} shares in `}${e.account.name}`;
  const events = nearby_holding_events.map((e) => ({ uuid: e.uuid, words: eventWords(e) }));
  if (vest.holding_event && !events.some((e) => e.uuid === vest.holding_event?.uuid)) events.unshift({ uuid: vest.holding_event.uuid, words: eventWords(vest.holding_event) });

  const save = async (values: StockVestFactsFormData) => {
    try {
      const saved = await update.mutateAsync({
        uuid: vest.uuid,
        body: {
          price_per_share: values.price_per_share,
          shares_withheld: values.shares_withheld.trim() || null,
          paycheck_uuid: linkOf(values.paycheck_uuid),
          holding_event_uuid: linkOf(values.holding_event_uuid),
        },
      });
      reset(formFrom(saved));
      toast.success('Vest saved');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to save the vest'));
    }
  };

  const link = (name: 'paycheck_uuid' | 'holding_event_uuid', label: string, hint: string, none: string, options: { uuid: string; words: string }[]) => (
    <FormField label={label} htmlFor={id(name)} hint={options.length === 0 ? 'Nothing recorded within three weeks of this day.' : hint}>
      <Controller
        control={control}
        name={name}
        render={({ field }) => (
          <Select.Root size="3" value={field.value} onValueChange={field.onChange}>
            <Select.Trigger id={id(name)} aria-describedby={fieldHintId(id(name))} />
            <Select.Content>
              <Select.Item value={NONE}>{none}</Select.Item>
              {options.map((option) => (
                <Select.Item key={option.uuid} value={option.uuid}>
                  {option.words}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        )}
      />
    </FormField>
  );

  return (
    <FormCard onSubmit={(event) => void handleSubmit(save)(event)} label="What happened">
      <FormSection title="What happened" description="From the vest’s confirmation or your paystub.">
        <FormField label="Price per share" htmlFor={id('price')} error={errors.price_per_share?.message} hint="What your employer valued the shares at.">
          <Controller
            control={control}
            name="price_per_share"
            render={({ field }) => (
              <CurrencyInput id={id('price')} ref={field.ref} size="3" decimals={4} onBlur={field.onBlur} {...nullableAmountInput(field.value, field.onChange)} {...fieldErrorProps(id('price'), errors.price_per_share, fieldHintId(id('price')))} />
            )}
          />
        </FormField>
        <FormField label="Shares withheld for tax" htmlFor={id('withheld')} error={errors.shares_withheld?.message} hint="0 if you paid the tax another way.">
          <TextField.Root id={id('withheld')} size="3" inputMode="decimal" autoComplete="off" {...register('shares_withheld')} {...fieldErrorProps(id('withheld'), errors.shares_withheld, fieldHintId(id('withheld')))} />
        </FormField>
        {link('paycheck_uuid', 'Paystub', 'The paycheck that shows this vest.', 'Not linked', paychecks)}
        {link('holding_event_uuid', 'Shares received', 'Where the kept shares arrived in Investments.', 'Not linked', events)}
      </FormSection>
      <FormActions>
        <Button size="3" type="submit" loading={update.isPending} disabled={!isDirty}>
          Save
        </Button>
      </FormActions>
    </FormCard>
  );
};

export default VestFactsForm;
