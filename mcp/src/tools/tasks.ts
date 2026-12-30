import { z } from 'zod';
import { queryString, transactionPageQuerySchema, transactionReviewStatus, type QueryValues } from '@nuggets/shared';
import { apiPath } from '../client.js';
import { defineTools, definedFields } from './helpers.js';

/**
 * "Tasks" in Nuggets are not a separate entity — they are transactions with
 * review_status = 'needs review', a part of a split among them once its parent doesn't need
 * review (the API's `tasks=true`). These tools are domain-named facades over
 * /api/transactions so an agent has a clear classification inbox surface.
 */
export const TASK_TOOLS = defineTools((tool) => {
  tool({
    name: 'list_tasks',
    title: 'List classification tasks',
    description:
      'Return transactions awaiting classification (review_status = "needs review"). Mirrors the website Tasks page. A split transaction that needs review is one task, whatever its parts say; marking it reviewed marks its parts that need review (a flagged part stays flagged). When it doesn’t need review and a part of it does, the part is a task of its own: its split_of names the transaction it is a part of (null on any other row), and it is filed and marked reviewed by its own uuid. Use assignedTo to scope to a specific user; set includeUnassigned to also include tasks with no assignee. Each row carries its category as get_transaction describes it (category_uuid, category_name, category_source, category_rule_name).',
    inputSchema: {
      assignedTo: z.coerce.number().int().positive().optional().describe('Filter to a specific assignee user id.'),
      includeUnassigned: z.boolean().optional().describe('When combined with assignedTo, also include unassigned tasks.'),
      page: z.coerce.number().int().min(1).optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
    },
    readOnly: true,
    routes: ['GET /api/transactions/paginated'],
    handler: async (args, { client }) => {
      // The query GET /api/transactions/paginated reads, keyed by its own schema,
      // and checked with it: a key it doesn't name is a type error, and a value it would refuse
      // is refused here, with its message, before any request goes.
      const assignee: QueryValues<typeof transactionPageQuerySchema> =
        args.assignedTo === undefined
          ? {}
          : args.includeUnassigned
            ? { assigned_to_or_unassigned: args.assignedTo }
            : { assigned_to: args.assignedTo };
      return client.get(
        '/api/transactions/paginated',
        queryString(transactionPageQuerySchema, {
          tasks: 'true',
          page: args.page ?? 1,
          limit: args.limit ?? 25,
          ...assignee,
        })
      );
    },
  });

  tool({
    name: 'accept_task',
    title: 'Accept a classification task',
    description:
      'Classify a transaction and mark it reviewed in a single atomic call. budgetItemId is required — the rest are optional. If both budgetItemId and budgetPeriodId are supplied the backend links the correct budget_period_item automatically. A closed budget period (list_budget_periods: closed_at set) takes no transaction and its transactions are read-only: the call then fails with code BUDGET_PERIOD_CLOSED; don’t retry, leave the transaction for a person. A side of a savings move takes a budget item only while its other side has none (code SAVINGS_MOVE_ONE_SIDE): don’t retry; tell the user which side is filed.',
    inputSchema: {
      uuid: z.string().uuid(),
      budgetItemId: z.coerce.number().int().describe('Required. The budget category to assign.'),
      budgetPeriodId: z.coerce.number().int().optional(),
      merchantId: z.coerce.number().int().nullable().optional(),
      notes: z.string().optional(),
    },
    destructive: true,
    level: 2,
    routes: ['PUT /api/transactions/:uuid'],
    handler: async (args, { client }) =>
      client.put(apiPath`/api/transactions/${args.uuid}`, {
        budget_item_id: args.budgetItemId,
        review_status: transactionReviewStatus.enum.reviewed,
        ...definedFields(args, { budgetPeriodId: 'budget_period_id', merchantId: 'merchant_id', notes: 'notes' }),
      }),
  });
});
