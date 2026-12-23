import React, { useId, useMemo, useState } from 'react';
import { Button, Flex, Grid, Select, Text, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { MAX_LOAN_PLANS, centsAmount, isCalendarDay, loanTermsOf, paymentToPayOffBy, type Loan, type LoanPlanTerms, type LoanProjection } from '@nuggets/shared';
import { useSaveLoanPlanMutation } from '../../hooks/queries';
import CurrencyInput from '../CurrencyInput';
import FormSection, { FormField } from '../FormSection';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import Notice from '../Notice';
import RadixDatePicker from '../RadixDatePicker';
import SectionCard from '../SectionCard';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import { centsToAmount, toCents } from '../../utils/currency';
import { mediumDate, monthName } from '../../utils/dateUtils';
import { apiErrorMessage } from '../../utils/errors';
import { payoffDifference, planOfTried, shortMonth, type TriedPayment } from '../../utils/loans';

/** Amounts to add to the month's payment in one click. */
const STEPS = [50, 100, 250];

interface LoanCalculatorProps {
  today: string;
  loan: Loan;
  /** How it is paid now, which the calculator starts from. */
  present: TriedPayment;
  tried: TriedPayment;
  /** Whether `tried` is `present`. */
  unchanged: boolean;
  onTry: (tried: TriedPayment) => void;
  now: LoanProjection;
  /** What `tried` comes to; null while its payment can't be worked out. */
  outcome: LoanProjection | null;
}

/** What the tried payment changes: the payoff and the interest, beside the present ones. */
const Outcome: React.FC<{ now: LoanProjection; tried: LoanProjection }> = ({ now, tried }) => {
  const saved = now.interestCents === null || tried.interestCents === null ? null : now.interestCents - tried.interestCents;
  return (
    <Flex direction="column" gap="3" aria-live="polite">
      <KeyValueList density="compact" strong>
        <KeyValueRow
          label="Paid off"
          value={tried.payoffDate ? shortMonth(tried.payoffDate) : 'Never'}
          valueNote={payoffDifference(now.payoffDate, tried.payoffDate) ?? 'The same as now'}
        />
        <KeyValueRow label="Interest still to pay" value={tried.interestCents === null ? '—' : <Money amount={centsAmount(tried.interestCents)} />} />
        {saved !== null && saved !== 0 && (
          <KeyValueRow label={saved > 0 ? 'Interest saved' : 'More interest'} value={<Money amount={centsAmount(Math.abs(saved))} />} tone={saved > 0 ? 'green' : 'red'} />
        )}
      </KeyValueList>
      {!tried.coversInterest && <Notice tone="danger">This payment doesn’t cover the month’s interest, so the loan would grow.</Notice>}
    </Flex>
  );
};

/**
 * What a different payment does to a loan: more each month, once, or once a year, or the payment
 * that has it paid off by a day. Worked out here as it is typed, by the math the server runs;
 * nothing is saved until the plan is.
 */
const LoanCalculator: React.FC<LoanCalculatorProps> = ({ today, loan, present, tried, unchanged, onTry, now, outcome }) => {
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const savePlan = useSaveLoanPlanMutation();
  const [name, setName] = useState('');
  const [payOffBy, setPayOffBy] = useState('');
  const change = (part: Partial<TriedPayment>) => onTry({ ...tried, ...part });
  const more = toCents(tried.monthly) - toCents(present.monthly);

  const day = isCalendarDay(payOffBy) ? payOffBy : null;
  // Found by trying payments, so kept while nothing it reads changes.
  const extras = JSON.stringify({ ...planOfTried(tried), monthly_payment: undefined });
  const neededCents = useMemo(() => {
    const terms = day ? loanTermsOf(loan, today, JSON.parse(extras) as LoanPlanTerms) : null;
    return day && terms ? paymentToPayOffBy(terms, day) : null;
  }, [day, loan, today, extras]);
  const needed = neededCents === null ? null : centsToAmount(neededCents + toCents(loan.escrow_amount));

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      await savePlan.mutateAsync({ uuid: loan.uuid, plan: { name: name.trim(), ...planOfTried(tried) } });
      toast.success(`Saved the plan ${name.trim()}`);
      setName('');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t save the plan'));
    }
  };

  const full = loan.plans.length >= MAX_LOAN_PLANS;
  return (
    <SectionCard title="Try a different payment" description="Nothing changes until you save a plan and use it." padded>
      <Flex direction="column" gap="4">
        <FormField
          label="Payment each month"
          htmlFor={id('monthly')}
          hint={more === 0 ? 'What you pay now.' : `${ledgerMoney(centsAmount(Math.abs(more)))} ${more > 0 ? 'more' : 'less'} than now.`}
        >
          <CurrencyInput id={id('monthly')} size="3" value={tried.monthly || null} onChange={(monthly) => change({ monthly: monthly ?? 0 })} />
        </FormField>
        <Flex gap="2" wrap="wrap" align="center">
          {STEPS.map((step) => (
            <Button key={step} type="button" size="2" variant="soft" color="gray" onClick={() => change({ monthly: centsToAmount(toCents(tried.monthly) + step * 100) })}>
              +{ledgerMoney(step, { wholeUnits: true })}
            </Button>
          ))}
          <Button type="button" size="2" variant="ghost" color="gray" ml="2" disabled={unchanged} onClick={() => onTry(present)}>
            Start over
          </Button>
        </Flex>

        {outcome ? <Outcome now={now} tried={outcome} /> : <Notice tone="warn">Enter a payment above the {ledgerMoney(loan.escrow_amount)} of escrow.</Notice>}

        <FormSection title="One-time payment" collapsible defaultOpen={present.oneTimeAmount > 0}>
          <FormField label="Amount" htmlFor={id('once')}>
            <CurrencyInput id={id('once')} size="2" value={tried.oneTimeAmount || null} onChange={(amount) => change({ oneTimeAmount: amount ?? 0 })} />
          </FormField>
          <FormField label="On" htmlFor={id('once-on')} labelId={id('once-on-label')} hint={tried.oneTimeAmount > 0 && tried.oneTimeDate === '' ? 'Pick its day to count it.' : undefined}>
            <RadixDatePicker
              id={id('once-on')}
              aria-labelledby={id('once-on-label')}
              value={tried.oneTimeDate}
              onChange={(date) => change({ oneTimeDate: date })}
              earliest={today}
              clearable
              size="2"
            />
          </FormField>
        </FormSection>

        <FormSection title="Extra once a year" collapsible defaultOpen={present.yearlyAmount > 0}>
          <FormField label="Amount" htmlFor={id('yearly')}>
            <CurrencyInput id={id('yearly')} size="2" value={tried.yearlyAmount || null} onChange={(amount) => change({ yearlyAmount: amount ?? 0 })} />
          </FormField>
          <FormField label="In" htmlFor={id('yearly-in')}>
            <Select.Root value={String(tried.yearlyMonth)} onValueChange={(month) => change({ yearlyMonth: Number(month) })} size="2">
              <Select.Trigger id={id('yearly-in')} />
              <Select.Content>
                {Array.from({ length: 12 }, (_, at) => at + 1).map((month) => (
                  <Select.Item key={month} value={String(month)}>
                    {monthName(month)}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FormField>
        </FormSection>

        <FormSection title="Pay it off by a date" collapsible columns={1}>
          <FormField label="Paid off by" htmlFor={id('by')} labelId={id('by-label')}>
            <RadixDatePicker id={id('by')} aria-labelledby={id('by-label')} value={payOffBy} onChange={setPayOffBy} earliest={today} clearable size="2" />
          </FormField>
          {day && (
            <Flex align="center" justify="between" gap="3" wrap="wrap">
              <Text size="2">
                {needed === null ? (
                  'That is before the next payment.'
                ) : (
                  <>
                    <Money amount={needed} /> a month pays it off by {mediumDate(day)}.
                  </>
                )}
              </Text>
              {needed !== null && (
                <Button type="button" size="2" variant="soft" onClick={() => change({ monthly: needed })}>
                  Try it
                </Button>
              )}
            </Flex>
          )}
        </FormSection>

        <form onSubmit={(event) => void save(event)}>
          <Grid columns="1fr auto" gap="2" align="end" pt="4" className="border-t border-[var(--hairline-soft)]">
            <FormField
              label="Save this as a plan"
              htmlFor={id('name')}
              hint={full ? `A loan keeps ${MAX_LOAN_PLANS} plans: delete one to save another.` : unchanged ? 'Change the payment first.' : undefined}
            >
              <TextField.Root id={id('name')} size="2" maxLength={60} autoComplete="off" placeholder="e.g. Done by 2030" value={name} onChange={(event) => setName(event.target.value)} />
            </FormField>
            <Button type="submit" size="2" disabled={full || unchanged || !outcome || name.trim() === '' || savePlan.isPending} loading={savePlan.isPending} className="self-center">
              Save
            </Button>
          </Grid>
        </form>
      </Flex>
    </SectionCard>
  );
};

export default LoanCalculator;
