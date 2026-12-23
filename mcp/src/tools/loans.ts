import { z } from 'zod';
import { loanPaymentsQuery, loanPayoffOrderQuery, loanWhatIfQuery, queryString } from '@nuggets/shared';
import { apiPath } from '../client.js';
import { decimalArg } from '../schemas.js';
import { defineTools } from './helpers.js';

const uuid = z.string().uuid();
/** A calendar date, as the loan routes read one. */
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date (YYYY-MM-DD)');
const wholeNumber = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const HOW_IT_IS_WORKED_OUT =
  'What is owed is the loan’s account balance, and its payment is its bill’s default monthly amount (escrow included). Interest is worked out once a month, so a loan that charges by the day differs a little: these are estimates, not the lender’s figures.';

/**
 * Loans: what each owes and when it is paid off, what its payments went to, and what paying more
 * would change. All of them read: a plan is put to use in the app.
 */
export const LOAN_TOOLS = defineTools((tool) => {
  tool({
    name: 'list_loans',
    title: 'List loans',
    description:
      'Return every loan (archived ones too; see status) with what is owed, its rate (percent a year), its bill, its outlook (the payment, payoff date, payments and interest left as it is paid now; null without a bill or once paid off), how it stands against its original schedule (schedule.months_ahead, below 0 is behind) and its saved payoff plans (the one in_use is paid at the bill’s amount). ' +
      `outlook.payoff_date is null, and covers_interest false, when the payment never pays it off: say so. ${HOW_IT_IS_WORKED_OUT}`,
    inputSchema: {},
    readOnly: true,
    routes: ['GET /api/loans'],
    handler: async (_args, { client }) => client.get('/api/loans'),
  });

  tool({
    name: 'get_loan',
    title: 'Get loan',
    description:
      'Fetch a loan by UUID, as list_loans gives it, with what was owed at each month end so far, and today (history). Its instructions field holds context written for agents: read it first.',
    inputSchema: { uuid },
    readOnly: true,
    routes: ['GET /api/loans/:uuid'],
    handler: async (args, { client }) => client.get(apiPath`/api/loans/${args.uuid}`),
  });

  tool({
    name: 'list_loan_payments',
    title: 'List loan payments',
    description:
      'Return the latest payments filed under a loan’s bill, newest first, each split into interest, escrow, principal and extra principal. The split is worked out from the loan’s rate and what was owed the day before; its figures are null where that isn’t known.',
    inputSchema: { uuid, limit: wholeNumber(1, 600).optional() },
    readOnly: true,
    routes: ['GET /api/loans/:uuid/payments'],
    handler: async ({ uuid: loan, limit }, { client }) => client.get(apiPath`/api/loans/${loan}/payments`, queryString(loanPaymentsQuery, { limit })),
  });

  tool({
    name: 'try_loan_payments',
    title: 'Try other loan payments',
    description:
      'Work out what paying a loan another way would change; nothing is saved. Give any of: monthlyPayment (the whole payment, escrow included, in place of the bill’s), oneTimeAmount with oneTimeDate, yearlyAmount with yearlyMonth (1 to 12), payoffDate (answers payment_for_payoff_date, the monthly payment that pays it off by then), and refinanceRate with refinanceMonths and refinanceCosts (closing costs). ' +
      `Returns now (as it is paid) and tried, each with its payoff date, payments and interest left, and the refinance’s payment, break-even months and savings. A loan with no bill is refused LOAN_HAS_NO_BILL. ${HOW_IT_IS_WORKED_OUT}`,
    inputSchema: {
      uuid,
      monthlyPayment: decimalArg().optional(),
      oneTimeAmount: decimalArg().optional(),
      oneTimeDate: calendarDate.optional(),
      yearlyAmount: decimalArg().optional(),
      yearlyMonth: wholeNumber(1, 12).optional(),
      payoffDate: calendarDate.optional(),
      refinanceRate: z.coerce.number().min(0).max(100).optional(),
      refinanceMonths: wholeNumber(1, 600).optional(),
      refinanceCosts: decimalArg().optional(),
    },
    readOnly: true,
    routes: ['GET /api/loans/:uuid/what-if'],
    handler: async (args, { client }) =>
      client.get(
        apiPath`/api/loans/${args.uuid}/what-if`,
        queryString(loanWhatIfQuery, {
          monthly_payment: args.monthlyPayment,
          one_time_amount: args.oneTimeAmount,
          one_time_date: args.oneTimeDate,
          yearly_amount: args.yearlyAmount,
          yearly_month: args.yearlyMonth,
          payoff_date: args.payoffDate,
          refinance_rate: args.refinanceRate,
          refinance_months: args.refinanceMonths,
          refinance_costs: args.refinanceCosts,
        }),
      ),
  });

  tool({
    name: 'compare_loan_payoff_orders',
    title: 'Compare loan payoff orders',
    description:
      'Compare paying every active loan as now with putting one extra amount a month (extraMonthly, on top of every loan’s own payment) toward one loan at a time: avalanche (highest rate first, the least interest) and snowball (smallest balance first). As a loan is paid off, its payment goes to the next. Returns each order’s debt-free date, interest and the loans in the order they are paid off, and the loans left out because no bill pays them. ' +
      HOW_IT_IS_WORKED_OUT,
    inputSchema: { extraMonthly: decimalArg().optional() },
    readOnly: true,
    routes: ['GET /api/loans/payoff-order'],
    handler: async ({ extraMonthly }, { client }) => client.get('/api/loans/payoff-order', queryString(loanPayoffOrderQuery, { extra_monthly: extraMonthly })),
  });
});
