import React from 'react';
import { Badge, Button, Flex, IconButton, Table, Text } from '@radix-ui/themes';
import { Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { centsAmount, loanTermsOf, projectLoan, type Loan, type LoanPlan } from '@nuggets/shared';
import { useDeleteLoanPlanMutation, useFollowLoanPlanMutation } from '../../hooks/queries';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import { mediumDate } from '../../utils/dateUtils';
import { apiErrorMessage } from '../../utils/errors';
import { paymentOfPlan, shortMonth, type TriedPayment } from '../../utils/loans';

const MONTH = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' });

/** A plan's payments on top of the month's: "$2,000.00 on Mar 1, 2027 · $500.00 every April". */
const extraWords = (plan: LoanPlan): string =>
  [
    plan.one_time_amount !== null && plan.one_time_date !== null && `${ledgerMoney(plan.one_time_amount)} on ${mediumDate(plan.one_time_date)}`,
    plan.yearly_amount !== null && plan.yearly_month !== null && `${ledgerMoney(plan.yearly_amount)} every ${MONTH.format(new Date(Date.UTC(2026, plan.yearly_month - 1, 1)))}`,
  ]
    .filter(Boolean)
    .join(' · ');

interface LoanPlansProps {
  today: string;
  loan: Loan;
  confirmAsync: UseConfirmationReturn['confirmAsync'];
  /** Show a plan on the chart and in the calculator. */
  onTry: (tried: TriedPayment) => void;
}

/** The loan's saved payoff plans side by side. Using one makes its payment the bill's monthly amount. */
const LoanPlans: React.FC<LoanPlansProps> = ({ today, loan, confirmAsync, onTry }) => {
  const follow = useFollowLoanPlanMutation();
  const remove = useDeleteLoanPlanMutation();
  const { bill } = loan;
  if (loan.plans.length === 0 || !bill) return null;

  const use = async (plan: LoanPlan) => {
    const confirmed = await confirmAsync({
      title: `Use the plan ${plan.name}`,
      message: `${bill.name} becomes ${ledgerMoney(plan.monthly_payment)} a month: its default budget amount, and what the Bills page expects. Months already in the budget keep their amounts, and your bank’s automatic payment is yours to change.`,
      confirmText: 'Use this plan',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    try {
      await follow.mutateAsync({ uuid: loan.uuid, planUuid: plan.uuid });
      toast.success(`Now following ${plan.name}`);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t use the plan'));
    }
  };

  const confirmDelete = async (plan: LoanPlan) => {
    const confirmed = await confirmAsync({
      title: 'Delete plan',
      message: plan.in_use ? `Delete the plan ${plan.name}? The bill keeps its amount; the plan’s extra payments are no longer counted.` : `Delete the plan ${plan.name}?`,
      variant: 'danger',
      confirmText: 'Delete',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync({ uuid: loan.uuid, planUuid: plan.uuid });
      toast.success('Plan deleted');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t delete the plan'));
    }
  };

  return (
    <TableCard title="Saved plans" description="Compare them, then use one: its payment becomes the bill’s monthly amount." minWidth="620px">
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>Plan</Table.ColumnHeaderCell>
          <MoneyHeaderCell>Each month</MoneyHeaderCell>
          <Table.ColumnHeaderCell>Paid off</Table.ColumnHeaderCell>
          <MoneyHeaderCell>Interest</MoneyHeaderCell>
          <ActionsHeaderCell />
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {loan.plans.map((plan) => {
          const terms = loanTermsOf(loan, today, plan);
          const projection = terms && projectLoan(terms);
          const extras = extraWords(plan);
          return (
            <TableRow key={plan.uuid} align="center">
              <Table.RowHeaderCell>
                <Flex align="center" gap="2" wrap="wrap">
                  <Text weight="medium">{plan.name}</Text>
                  {plan.in_use && <Badge>In use</Badge>}
                </Flex>
                {extras && (
                  <Text as="div" color="gray" className="note-text">
                    {extras}
                  </Text>
                )}
              </Table.RowHeaderCell>
              <MoneyCell>
                <Money amount={plan.monthly_payment} />
              </MoneyCell>
              <Table.Cell className="whitespace-nowrap">{projection?.payoffDate ? shortMonth(projection.payoffDate) : 'Never'}</Table.Cell>
              <MoneyCell>{projection?.interestCents == null ? '—' : <Money amount={centsAmount(projection.interestCents)} />}</MoneyCell>
              <ActionsCell>
                <Button size="2" variant="soft" color="gray" onClick={() => onTry(paymentOfPlan(loan, plan))} aria-label={`Show ${plan.name} on the chart`}>
                  Show
                </Button>
                {!plan.in_use && (
                  <Button size="2" variant="soft" onClick={() => void use(plan)} disabled={follow.isPending} aria-label={`Use this plan: ${plan.name}`}>
                    Use this plan
                  </Button>
                )}
                <IconButton size="2" variant="ghost" color="gray" ml="2" onClick={() => void confirmDelete(plan)} aria-label={`Delete ${plan.name}`}>
                  <Trash2 size={15} aria-hidden="true" />
                </IconButton>
              </ActionsCell>
            </TableRow>
          );
        })}
      </Table.Body>
    </TableCard>
  );
};

export default LoanPlans;
