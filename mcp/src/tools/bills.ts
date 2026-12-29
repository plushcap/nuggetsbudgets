import { z } from 'zod';
import { billMonth, billMonthQuery, billResolution, calendarDay, queryString } from '@nuggets/shared';
import { apiPath } from '../client.js';
import { decimalArg } from '../schemas.js';
import { defineTools, definedFields } from './helpers.js';

/**
 * Bills' due dates: what each bill (a budget item with `isbill`) is due to pay in a month, and what
 * paid it. The bill itself, its amount and its schedule, is a budget item: update_budget_item.
 */
export const BILL_TOOLS = defineTools({ untrustedFields: ['note', 'account'] }, (tool) => {
  tool({
    name: 'list_bill_due_dates',
    title: 'List bill due dates',
    description:
      'Return the bills due in a month, this month when none is given: each due date’s uuid, bill, due_date, expected and paid amounts (positive), status (paid, partly_paid, overdue, due_soon, upcoming, skipped), resolution (skipped or paid_manually when a person decided it, else null) and the payments matched to it, with the month’s totals. ' +
      'unplaced lists payments filed under a bill that month which no due date took: a payment is matched only within 10 days of one. No due dates are made for months gone by.',
    inputSchema: { month: billMonth.optional().describe('The month, YYYY-MM.') },
    readOnly: true,
    routes: ['GET /api/bills'],
    handler: async (args, { client }) => client.get('/api/bills', queryString(billMonthQuery, args)),
  });

  tool({
    name: 'resolve_bill_due_date',
    title: 'Skip a bill due date or mark it paid',
    description:
      'Skip one due date of a bill (nothing is owed on it), mark it paid by hand (paid from an account Nuggets doesn’t track), or undo either. Only on the user’s word: an unpaid due date may be a payment really missed. ' +
      'A payment that is in Nuggets is matched by itself once its transaction is filed under the bill, so don’t mark that one by hand. The bill’s other due dates and its schedule stay as they are.',
    inputSchema: {
      uuid: z.string().uuid().describe('The due date’s uuid (list_bill_due_dates, or unpaid_due_dates in update_budget_item’s answer), not the bill’s.'),
      resolution: billResolution.nullable().describe('skipped; paid_manually, with paidDate and paidAmount; or null to undo either.'),
      paidDate: calendarDay.optional().describe('For paid_manually: the day it was paid, YYYY-MM-DD.'),
      paidAmount: decimalArg().optional().describe('For paid_manually: the amount paid, positive.'),
      note: z.string().max(500).optional().describe('Why, shown with the due date. It replaces the note there; left out, that one is cleared.'),
    },
    destructive: true,
    level: 2,
    routes: ['PUT /api/bills/occurrences/:uuid/resolution'],
    handler: async (args, { client }) =>
      client.put(
        apiPath`/api/bills/occurrences/${args.uuid}/resolution`,
        definedFields(args, { resolution: 'resolution', paidDate: 'paid_date', paidAmount: 'paid_amount', note: 'note' }),
      ),
  });
});
