import React from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button, Flex } from '@radix-ui/themes';
import {
  LAYOFF_GAP_MONTHS_MAX,
  SINGLE_STOCK_MIN_SHARE,
  STOCK_GRANT_AFTER_VEST,
  STOCK_GRANT_COUNTS,
  STOCK_GRANT_PRICES,
  type RetirementModel,
  type RetirementModelSingleStock,
  type RetirementModelStockPrice,
  type RetirementPlanSettings,
} from '@nuggets/shared';
import FormCard from '../FormCard';
import FormSection, { ToggleField } from '../FormSection';
import FormActions from '../FormActions';
import Notice, { NoticeLink } from '../Notice';
import { PageStack } from '../PageContainer';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { createRetirementWorkForm, type RetirementNextJob, type RetirementWorkFormData } from '../../types/forms';
import { useFormReset } from '../../hooks/useFormReset';
import { EMPTY_LIST } from '../../utils/emptyList';
import { centsToAmount } from '../../utils/currency';
import { mediumDate } from '../../utils/dateUtils';
import { AmountField, DateField, SelectField, TextNumberField, amountText, amountValue, choicesOf, numberText, personChoices } from './formParts';
import StockGrantsAnswer from './StockGrantsAnswer';
import { workingPeople } from './overviewFigures';
import { usePlanChanges } from './planChanges';
import { monthYear } from './retirementText';
import type { RetirementTabProps } from './types';

const COUNT_LABELS: Record<RetirementWorkFormData['count'], string> = { none: 'None: only what has vested', until: 'Those vesting by a date', all: 'All of them' };
const PRICE_LABELS: Record<RetirementWorkFormData['price'], string> = {
  lower_of_median_and_today: 'Middle of the past year, or today’s if lower',
  median: 'Middle of the past year (median)',
  average: 'Average of the past year',
  today: 'Today’s',
  own: 'My own',
};
const AFTER_VEST_LABELS: Record<RetirementWorkFormData['after_vest'], string> = { sell: 'Sell, and use or save the money', keep: 'Keep the shares' };
const NEXT_JOB_LABELS: Record<RetirementNextJob, string> = { same: 'The same salary', other: 'Another salary', none: 'No next job' };

const workSchema = z
  .object({
    count: z.enum(STOCK_GRANT_COUNTS),
    count_until: z.string(),
    last_days: z.record(z.string(), z.string()),
    price: z.enum(STOCK_GRANT_PRICES),
    own_prices: z.record(z.string(), numberText('Price', 0.0001, 99_999_999, { decimals: 4, optional: true })),
    price_drops: z.record(z.string(), numberText('Fall', 0, 100, { decimals: 3, optional: true })),
    after_vest: z.enum(STOCK_GRANT_AFTER_VEST),
    laid_off: z.boolean(),
    person_uuid: z.string(),
    last_day: z.string(),
    severance: amountValue('Severance', { optional: true }),
    months_without_pay: numberText('Months without pay', 0, LAYOFF_GAP_MONTHS_MAX, { decimals: 0 }),
    next_job: z.enum(['same', 'other', 'none']),
    next_salary: amountValue('Next salary', { optional: true }),
  })
  .superRefine((form, context) => {
    const need = (path: keyof RetirementWorkFormData, message: string) => context.addIssue({ code: 'custom', path: [path], message });
    if (form.count === 'until' && form.count_until === '') need('count_until', 'Choose the last day to count');
    if (!form.laid_off) return;
    if (form.last_day === '') need('last_day', 'Choose the last day of work');
    if (form.next_job === 'other' && !form.next_salary) need('next_salary', 'Enter the next job’s salary');
  });

/** The boxes that hold something, over what the plan has for people and stocks the form doesn't show. */
function filled<T>(kept: Record<string, T>, boxes: Record<string, string>, value: (text: string) => T): Record<string, T> {
  const out = { ...kept };
  for (const [uuid, text] of Object.entries(boxes)) {
    if (text.trim() === '') delete out[uuid];
    else out[uuid] = value(text.trim());
  }
  return out;
}

/** The plan's settings with the form's in them. */
export function workSettings(form: RetirementWorkFormData, settings: RetirementPlanSettings): RetirementPlanSettings {
  const { stock_grants: grants } = settings;
  return {
    ...settings,
    stock_grants: {
      count: form.count,
      count_until: form.count === 'until' ? form.count_until : null,
      last_days: filled(grants.last_days, form.last_days, (day) => day),
      price: form.price,
      own_prices: filled(grants.own_prices, form.own_prices, (price) => price),
      after_vest: form.after_vest,
      // A fall of 0% is none.
      price_drops: Object.fromEntries(Object.entries(filled(grants.price_drops, form.price_drops, Number)).filter(([, percent]) => percent > 0)),
    },
    // Switched off, its figures stay for the next time it is on.
    layoff: !form.laid_off
      ? { ...settings.layoff, enabled: false }
      : {
          enabled: true,
          person_uuid: form.person_uuid || null,
          last_day: form.last_day || null,
          severance: amountText(form.severance ?? 0) ?? '0.00',
          months_without_pay: Number(form.months_without_pay),
          next_salary: form.next_job === 'same' ? null : form.next_job === 'none' ? '0.00' : amountText(form.next_salary),
        },
  };
}

/** The stocks a fall can be tried on: each granted, each that is a large part of the savings, and any with a fall set. */
function fallingStocks(model: RetirementModel): { uuid: string; ticker: string }[] {
  const { settings, stock_grants: grants, single_stocks: held = [] } = model;
  const granted = grants?.securities ?? [];
  const savings = model.accounts.reduce((sum, account) => (account.included ? sum + Math.max(0, account.balance_cents) : sum), 0);
  const large = ({ holdings }: RetirementModelSingleStock) => savings > 0 && holdings.reduce((sum, one) => sum + one.value_cents, 0) >= SINGLE_STOCK_MIN_SHARE * savings;
  return [...granted, ...held.filter((stock) => !granted.some((g) => g.uuid === stock.uuid) && (large(stock) || settings.stock_grants.price_drops[stock.uuid] !== undefined))];
}

/** "Today $231.00 (Dec 24, 2026) · middle $220.10 · average $215.40". */
function priceLine(price: RetirementModelStockPrice | null): string {
  if (!price) return 'No price yet.';
  const money = (cents: number) => ledgerMoney(centsToAmount(cents));
  return `Today ${money(price.latest_cents)} (${mediumDate(price.latest_date)}) · middle of the year ${money(price.median_cents)} · average ${money(price.average_cents)}`;
}

/**
 * Job & stock: whether the plan counts stock grants (RSUs) that haven't vested, at what price, and
 * what a fall in a stock or a layoff would do. Saved in the plan shown, or tried in a new scenario.
 */
const RetirementWork: React.FC<RetirementTabProps> = ({ answer, plan, base, isScenario, choosePlan, run, today }) => {
  const { model } = answer;
  const stocks = model.stock_grants?.securities ?? EMPTY_LIST;
  const prices = new Map(stocks.map((s) => [s.uuid, s.price]));
  const falling = fallingStocks(model);
  const vesting = model.people.filter((person) => model.stock_grants?.vests.some((vest) => vest.person_uuid === person.uuid));
  const working = workingPeople(model);
  const initial = createRetirementWorkForm(
    model.settings,
    vesting.map((p) => p.uuid),
    stocks.map((s) => s.uuid),
    falling.map((s) => s.uuid),
    working.map((p) => p.uuid),
  );
  const { control, handleSubmit, reset, formState, setValue } = useForm<RetirementWorkFormData>({ defaultValues: initial, resolver: zodResolver(workSchema) as never });
  useFormReset(reset, initial, [plan.uuid, JSON.stringify(initial)]);
  const changes = usePlanChanges({ plan, base, isScenario, choosePlan });
  const [count, price, laidOff, nextJob, lastDay] = useWatch({ control, name: ['count', 'price', 'laid_off', 'next_job', 'last_day'] });
  const { errors } = formState;
  const id = (name: string) => `retirement-work-${name}`;

  const save = (form: RetirementWorkFormData) => changes.apply({ settings: workSettings(form, model.settings) });
  const tryIt = (form: RetirementWorkFormData) => changes.tryInScenario(form.laid_off ? `Laid off ${monthYear(form.last_day)}` : 'Stock grants', { settings: workSettings(form, model.settings) });

  return (
    <PageStack roomy>
      <Flex direction="column" gap="4" maxWidth="880px" width="100%">
        <StockGrantsAnswer model={model} run={run} />
        {stocks.length === 0 && (
          <Notice variant="bar" tone="info" title="No stock grants recorded" actions={<NoticeLink to="/paychecks/stock-grants">Stock grants →</NoticeLink>}>
            Record RSUs and when they vest, and the plan can count them here.
          </Notice>
        )}
        <FormCard onSubmit={handleSubmit(save)} label="Job and stock">
          {stocks.length > 0 && (
            <>
              <FormSection heading="title" title="Shares still to vest" description="They aren’t yours until they vest, so the plan leaves them out unless you count them. Counted, they stop when their owner retires.">
                <SelectField control={control} name="count" id={id('count')} label="Count" choices={choicesOf(COUNT_LABELS)} />
                <SelectField control={control} name="after_vest" id={id('after-vest')} label="After a vest" choices={choicesOf(AFTER_VEST_LABELS)} />
                {count === 'until' && <DateField control={control} name="count_until" id={id('until')} label="Count vests until" error={errors.count_until} earliest={today} />}
                {count !== 'none' &&
                  vesting.map((person) => (
                    <DateField
                      key={person.uuid}
                      control={control}
                      name={`last_days.${person.uuid}`}
                      id={id(`last-day-${person.uuid}`)}
                      label={`${person.name}’s last day at the job`}
                      hint="Later vests are left out; the salary goes on. Empty: until retirement."
                      error={errors.last_days?.[person.uuid]}
                      earliest={today}
                      clearable
                    />
                  ))}
              </FormSection>
              <FormSection heading="title" title="Share price" description="In today’s dollars, for every vest: the plan has a share price keep up with inflation and no more.">
                <SelectField control={control} name="price" id={id('price')} label="Price a share at" choices={choicesOf(PRICE_LABELS)} />
                {price === 'own' &&
                  stocks.map((stock) => (
                    <TextNumberField
                      key={stock.uuid}
                      control={control}
                      name={`own_prices.${stock.uuid}`}
                      id={id(`own-${stock.uuid}`)}
                      label={`${stock.ticker} price`}
                      unit="a share"
                      hint={priceLine(stock.price)}
                      error={errors.own_prices?.[stock.uuid]}
                    />
                  ))}
              </FormSection>
            </>
          )}
          {falling.length > 0 && (
            <FormSection heading="title" title="What if a stock falls?" description="Taken off the shares you hold and the ones still to vest, from the start of the plan. Empty for no fall.">
              {falling.map((stock) => (
                <TextNumberField
                  key={stock.uuid}
                  control={control}
                  name={`price_drops.${stock.uuid}`}
                  id={id(`drop-${stock.uuid}`)}
                  label={`${stock.ticker} falls by`}
                  unit="%"
                  {...(price === 'own' || !prices.has(stock.uuid) ? {} : { hint: priceLine(prices.get(stock.uuid) ?? null) })}
                  error={errors.price_drops?.[stock.uuid]}
                />
              ))}
            </FormSection>
          )}
          <FormSection heading="title" title="What if I’m laid off?" description="Pay, contributions and vests stop after the last day. Contributions don’t start again with the next job.">
            <ToggleField
              label="Plan for a layoff"
              checked={laidOff}
              disabled={!laidOff && working.length === 0}
              {...(working.length === 0 ? { hint: 'Nobody in the plan has a salary and a retirement age.' } : {})}
              onCheckedChange={(checked) => setValue('laid_off', checked, { shouldDirty: true })}
            />
            {laidOff && (
              <>
                <SelectField control={control} name="person_uuid" id={id('person')} label="Who" choices={personChoices(working)} />
                <DateField control={control} name="last_day" id={id('last-day')} label="Last day of work" error={errors.last_day} earliest={today} />
                <AmountField control={control} name="severance" id={id('severance')} label="Severance, before tax" hint="Paid once, taxed as wages." error={errors.severance} />
                <SelectField control={control} name="next_job" id={id('next-job')} label="The next job pays" choices={choicesOf(NEXT_JOB_LABELS)} />
                {nextJob !== 'none' && <TextNumberField control={control} name="months_without_pay" id={id('gap')} label="Months without pay" unit="months" error={errors.months_without_pay} />}
                {nextJob === 'other' && <AmountField control={control} name="next_salary" id={id('next-salary')} label="Next salary" unit="/ year" error={errors.next_salary} />}
              </>
            )}
          </FormSection>
          <FormActions>
            <Button type="button" size="3" variant="soft" disabled={!formState.isDirty || changes.busy} onClick={() => void handleSubmit(tryIt)()}>
              Try in a scenario
            </Button>
            <Button type="submit" size="3" loading={changes.busy}>
              {isScenario ? 'Save to this scenario' : 'Save to this plan'}
            </Button>
          </FormActions>
        </FormCard>
        {laidOff && lastDay !== '' && isScenario === false && (
          <Notice variant="line" tone="info">
            Saved to this plan, the layoff becomes part of your main answer. A scenario keeps the two side by side.
          </Notice>
        )}
      </Flex>
    </PageStack>
  );
};

export default RetirementWork;
