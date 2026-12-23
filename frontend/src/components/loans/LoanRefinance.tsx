import React, { useId, useState } from 'react';
import { Flex, Text, TextField } from '@radix-ui/themes';
import { MAX_LOAN_TERM_MONTHS, centsAmount, refinanceLoan, type LoanTerms } from '@nuggets/shared';
import CurrencyInput from '../CurrencyInput';
import FormSection, { FormField } from '../FormSection';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import SectionCard from '../SectionCard';
import { Money } from '../LedgerMoneyFormat';
import { centsToAmount, toCents } from '../../utils/currency';
import { monthsText } from '../../utils/dateUtils';
import { shortMonth } from '../../utils/loans';

const readRate = (text: string): number | null => (/^\d{1,2}(\.\d{1,3})?$/.test(text.trim()) ? Number(text) : null);
const readYears = (text: string): number | null => {
  const years = /^\d{1,2}$/.test(text.trim()) ? Number(text) : 0;
  return years >= 1 && years * 12 <= MAX_LOAN_TERM_MONTHS ? years : null;
};

interface LoanRefinanceProps {
  /** The loan as it is paid now. */
  terms: LoanTerms;
  escrow: number;
}

/** Whether refinancing pays: the new payment, when it has paid its closing costs back, and what it saves. */
const LoanRefinance: React.FC<LoanRefinanceProps> = ({ terms, escrow }) => {
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const [rate, setRate] = useState('');
  const [years, setYears] = useState('');
  const [costs, setCosts] = useState<number | null>(null);
  const offerRate = readRate(rate);
  const offerYears = readYears(years);
  const offer = offerRate === null || offerYears === null ? null : refinanceLoan(terms, { rate: offerRate, termMonths: offerYears * 12, costsCents: toCents(costs ?? 0) });
  const breakEven = offer?.breakEvenMonths ?? null;
  return (
    <SectionCard title="Would refinancing pay?" description="The whole balance moved to a new loan." padded>
      <Flex direction="column" gap="4">
        <FormSection>
          <FormField label="New rate (%)" htmlFor={id('rate')}>
            <TextField.Root id={id('rate')} size="2" inputMode="decimal" autoComplete="off" placeholder="5.25" value={rate} onChange={(event) => setRate(event.target.value)} />
          </FormField>
          <FormField label="Over (years)" htmlFor={id('years')}>
            <TextField.Root id={id('years')} size="2" inputMode="numeric" autoComplete="off" placeholder="15" value={years} onChange={(event) => setYears(event.target.value)} />
          </FormField>
          <FormField label="Closing costs" htmlFor={id('costs')} span="full">
            <CurrencyInput id={id('costs')} size="2" value={costs} onChange={setCosts} />
          </FormField>
        </FormSection>
        <Flex direction="column" gap="3" aria-live="polite">
          {offer ? (
            <KeyValueList density="compact" strong>
              <KeyValueRow
                label="New payment"
                value={<Money amount={centsToAmount(offer.paymentCents + toCents(escrow))} />}
                valueNote={
                  offer.paymentChangeCents === 0 ? 'The same as now' : (
                    <>
                      <Money amount={centsAmount(Math.abs(offer.paymentChangeCents))} /> {offer.paymentChangeCents > 0 ? 'more' : 'less'} than now
                    </>
                  )
                }
              />
              <KeyValueRow label="Paid off" value={offer.payoffDate ? shortMonth(offer.payoffDate) : 'Never'} />
              <KeyValueRow label="Pays its costs back in" value={breakEven === null ? 'The payment isn’t lower' : breakEven === 0 ? 'At once' : monthsText(breakEven)} />
              {offer.savesCents !== null && (
                <KeyValueRow
                  label={offer.savesCents >= 0 ? 'Saves in all' : 'Costs more in all'}
                  value={<Money amount={centsAmount(Math.abs(offer.savesCents))} />}
                  tone={offer.savesCents >= 0 ? 'green' : 'red'}
                />
              )}
            </KeyValueList>
          ) : (
            <Text size="2" color="gray">
              Enter a rate and a term to compare it with this loan.
            </Text>
          )}
        </Flex>
      </Flex>
    </SectionCard>
  );
};

export default LoanRefinance;
