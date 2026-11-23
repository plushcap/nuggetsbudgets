import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { calendarDay, transactionType, transferCreateSchema } from '@nuggets/shared';
import { registerTool, type ToolContext } from './helpers.js';

/**
 * Transfers create two linked transactions in a single backend call:
 *   - Source account: negative `amount`
 *   - Destination account: positive `amount`
 *
 * The two rows reference each other via `transfer_transaction_id` so the UI
 * (and any future logic) can treat them as a pair.
 *
 * Type semantics:
 *   - `transfer` — moving your own money between accounts (e.g. checking → savings); the budget ignores it
 *   - `payment`  — paying down a liability account (e.g. checking → credit card)
 *   - `savings move` — money set aside into savings or drawn back out, whose one side may be
 *     filed under a budget item (fromBudgetItemUuid or toBudgetItemUuid), and that side counts in
 *     the budget as an expense or an income does
 *
 * The backend auto-creates / reuses a synthetic merchant
 * (`Transfer: <Destination Account>`, `Payment: <Destination Account>` or
 * `Savings move: <Destination Account>`) so the pair shows up sensibly in transaction lists.
 */
export function registerTransferTools(server: McpServer, ctx: ToolContext): void {
  registerTool(server, ctx, {
    name: 'create_transfer',
    title: 'Create a transfer, payment or savings move between accounts',
    description:
      'Move money between two accounts. Creates a pair of linked transactions: a negative on the source and a positive on the destination, both pre-marked reviewed. Use type "transfer" for moving your own money (checking → savings) when the budget should ignore it, type "payment" for paying down a liability account (checking → credit card), and type "savings move" for money set aside into savings or drawn back out that should count in the budget: give the budget item for the one side it files under (fromBudgetItemUuid for the source side, e.g. a Savings expense line on checking; toBudgetItemUuid for the destination side, e.g. a "From savings" income line on checking), with budgetPeriodUuid. It is any line but a Transfer one, which counts in no budget total (code SAVINGS_MOVE_ITEM_KIND). That side counts in the budget as an expense or an income does; a savings move with no budget item is ignored like a transfer. Never both sides: 400. The backend creates/reuses a synthetic merchant per destination so the pair groups together in lists. `amount` is always positive — the backend signs each side. Both pre-existing accounts must be different.',
    inputSchema: {
      sourceAccountUuid: z.string().uuid().describe('Account the money leaves from. Will receive a negative transaction.'),
      destinationAccountUuid: z.string().uuid().describe('Account the money lands in. Will receive a positive transaction.'),
      amount: z.coerce.number().positive().describe('Positive magnitude. Backend negates the source side automatically.'),
      transactionDate: calendarDay.describe('YYYY-MM-DD'),
      type: z
        .enum(transferCreateSchema.shape.type.options)
        .describe('"transfer" between your own accounts (the budget ignores it); "payment" to pay down a liability; "savings move" for money into or out of savings that counts in the budget on the side given a budget item.'),
      description: z.string().optional(),
      budgetPeriodUuid: z.string().uuid().optional().describe('Optional — attach both linked transactions to this budget period. Needed with a budget item (code BUDGET_PERIOD_REQUIRED). Not a closed one (code BUDGET_PERIOD_CLOSED; don’t retry).'),
      fromBudgetItemUuid: z
        .string()
        .uuid()
        .optional()
        .describe('Savings move only: the budget item the source side (the account the money leaves) is filed under, e.g. a Savings expense line when saving from checking. That side counts in the budget. Not with toBudgetItemUuid.'),
      toBudgetItemUuid: z
        .string()
        .uuid()
        .optional()
        .describe('Savings move only: the budget item the destination side (the account the money reaches) is filed under, e.g. a "From savings" income line when drawing savings into checking. That side counts in the budget. Not with fromBudgetItemUuid.'),
    },
    destructive: false,
    handler: async (args, { client }) => {
      if (args.sourceAccountUuid === args.destinationAccountUuid) {
        throw new Error('sourceAccountUuid and destinationAccountUuid must differ.');
      }
      if (args.fromBudgetItemUuid !== undefined && args.toBudgetItemUuid !== undefined) {
        throw new Error('A savings move is filed under a budget item on one side at most: give fromBudgetItemUuid or toBudgetItemUuid, not both.');
      }
      if ((args.fromBudgetItemUuid !== undefined || args.toBudgetItemUuid !== undefined) && args.type !== transactionType.enum['savings move']) {
        throw new Error('Only a savings move is filed under a budget item: use type "savings move", or leave the budget item out.');
      }
      const body: Record<string, unknown> = {
        source_account_uuid: args.sourceAccountUuid,
        destination_account_uuid: args.destinationAccountUuid,
        amount: args.amount,
        transaction_date: args.transactionDate,
        type: args.type,
      };
      if (args.description !== undefined) body.description = args.description;
      if (args.budgetPeriodUuid !== undefined) body.budget_period_uuid = args.budgetPeriodUuid;
      if (args.fromBudgetItemUuid !== undefined) body.from_budget_item_uuid = args.fromBudgetItemUuid;
      if (args.toBudgetItemUuid !== undefined) body.to_budget_item_uuid = args.toBudgetItemUuid;
      return client.post('/api/transfer', body);
    },
  });
}
