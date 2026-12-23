import React, { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Flex, Grid, Text } from '@radix-ui/themes';
import type { LoanPayoffOrder, LoanPayoffOrderAnswer } from '@nuggets/shared';
import { useLoanPayoffOrderQuery } from '../hooks/queries';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import CurrencyInput from '../components/CurrencyInput';
import { FormField } from '../components/FormSection';
import KeyValueList, { KeyValueRow } from '../components/KeyValueList';
import Notice from '../components/Notice';
import SectionCard from '../components/SectionCard';
import { RowLink } from '../components/TableCard';
import { Money } from '../components/LedgerMoneyFormat';
import { centsToAmount, toCents } from '../utils/currency';
import { payoffDifference, shortMonth } from '../utils/loans';

const ORDERS: Record<LoanPayoffOrder, { title: string; about: string }> = {
  avalanche: { title: 'Highest rate first', about: 'Also called the avalanche. It pays the least interest.' },
  snowball: { title: 'Smallest balance first', about: 'Also called the snowball. The first loan is gone soonest.' },
};

const interestSaved = (now: number | null, then: number | null): number | null => (now === null || then === null ? null : centsToAmount(toCents(now) - toCents(then)));

/** One order: when every loan is paid off, what it saves, and the loans in the order they go. */
const OrderCard: React.FC<{ plan: LoanPayoffOrderAnswer['plans'][number]; now: LoanPayoffOrderAnswer['now'] }> = ({ plan, now }) => {
  const saved = interestSaved(now.interest, plan.interest);
  return (
    <SectionCard title={ORDERS[plan.order].title} description={ORDERS[plan.order].about} padded>
      <Flex direction="column" gap="4">
        <KeyValueList strong>
          <KeyValueRow
            label="Debt-free by"
            value={plan.debt_free_date ? shortMonth(plan.debt_free_date) : 'Never'}
            valueNote={payoffDifference(now.debt_free_date, plan.debt_free_date) ?? undefined}
          />
          <KeyValueRow label="Interest" value={plan.interest === null ? '—' : <Money amount={plan.interest} />} />
          {saved !== null && <KeyValueRow label="Saves" value={<Money amount={saved} />} tone={saved > 0 ? 'green' : 'ink'} />}
        </KeyValueList>
        <Flex asChild direction="column" gap="2" m="0" p="0">
          <ol className="list-none" aria-label="In the order they are paid off">
            {plan.loans.map((loan, at) => (
              <Flex asChild key={loan.uuid} justify="between" gap="3">
                <li>
                  <Text size="2">
                    {at + 1}. <RowLink to={`/loans/${loan.uuid}`}>{loan.name}</RowLink>
                  </Text>
                  <Text size="2" color="gray" className="whitespace-nowrap">
                    {loan.payoff_date ? shortMonth(loan.payoff_date) : 'Never'}
                  </Text>
                </li>
              </Flex>
            ))}
          </ol>
        </Flex>
      </Flex>
    </SectionCard>
  );
};

/** Paying every loan off with one extra amount a month, in either order, beside paying them as now. */
const LoanPayoffOrderPage: React.FC = () => {
  const extraId = useId();
  const [extra, setExtra] = useState<number | null>(100);
  const asked = useDebouncedValue(Math.max(0, extra ?? 0), 300);
  const { data, isPending, isError, error, refetch, isFetching } = useLoanPayoffOrderQuery(asked);

  if (isPending) {
    return (
      <PageContainer>
        <PageLoader label="Working out your loans…" />
      </PageContainer>
    );
  }
  if (isError && !data) {
    return (
      <LoadError title="Couldn’t work out your loans" message="The server didn’t answer, or failed to. Try again in a moment." error={error} onRetry={() => void refetch()} retrying={isFetching} />
    );
  }
  const planned = data.plans[0]?.loans.length ?? 0;
  return (
    <PageContainer>
      <PageHeader
        eyebrow="Planning · Loans"
        title="Pay off faster"
        subtitle="One extra amount a month, on one loan at a time. When a loan is paid off, its payment goes to the next."
        backPath="/loans"
        backLabel="Back to loans"
      />
      <PageStack>
        {planned === 0 ? (
          <EmptyState
            title="No loans to plan"
            description="A loan needs a balance and a bill that pays it."
            action={
              <Button asChild variant="soft" color="gray">
                <Link to="/loans">Back to loans</Link>
              </Button>
            }
          />
        ) : (
          <>
            <Grid columns={{ initial: '1', md: '2' }} gap="5" align="start">
              <SectionCard title="Extra each month" padded>
                <FormField label="On top of today’s payments" htmlFor={extraId}>
                  <CurrencyInput id={extraId} size="3" value={extra} onChange={setExtra} />
                </FormField>
              </SectionCard>
              <SectionCard title="As you pay now" padded>
                <KeyValueList strong>
                  <KeyValueRow label="Debt-free by" value={data.now.debt_free_date ? shortMonth(data.now.debt_free_date) : 'Never'} />
                  <KeyValueRow label="Interest" value={data.now.interest === null ? '—' : <Money amount={data.now.interest} />} />
                </KeyValueList>
              </SectionCard>
            </Grid>
            <Grid columns={{ initial: '1', md: '2' }} gap="5" align="start" aria-live="polite">
              {data.plans.map((plan) => (
                <OrderCard key={plan.order} plan={plan} now={data.now} />
              ))}
            </Grid>
          </>
        )}
        {data.without_bill.length > 0 && (
          <Notice tone="info">
            Left out, with no bill to pay them: {data.without_bill.map((loan) => loan.name).join(', ')}.
          </Notice>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default LoanPayoffOrderPage;
