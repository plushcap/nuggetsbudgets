import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerTools, type Tool, type ToolContext } from './helpers.js';
import { TASK_TOOLS } from './tasks.js';
import { TRANSACTION_TOOLS } from './transactions.js';
import { MERCHANT_TOOLS } from './merchants.js';
import { BUDGET_ITEM_TOOLS } from './budget_items.js';
import { BUDGET_PERIOD_TOOLS } from './budget_periods.js';
import { ACCOUNT_TOOLS } from './accounts.js';
import { GOAL_TOOLS } from './goals.js';
import { TAG_TOOLS } from './tags.js';
import { TAG_RULE_TOOLS } from './tagRules.js';
import { BUDGET_MATCHING_RULE_TOOLS } from './budget_matching_rules.js';
import { TRANSFER_TOOLS } from './transfers.js';
import { INVESTMENT_TOOLS } from './investments.js';
import { ANNOTATION_TOOLS } from './annotations.js';
import { NOTIFICATION_TOOLS } from './notifications.js';
import { SETTINGS_TOOLS } from './settings.js';
import { RETIREMENT_TOOLS } from './retirement.js';
import { RETIREMENT_BASIS_TOOLS } from './retirementBasis.js';
import { PAYCHECK_TOOLS } from './paychecks.js';
import { W2_TOOLS } from './w2s.js';
import { PAY_YEAR_TOOLS } from './payYears.js';

/** Every tool, in the order tools/list answers them: built once, when the modules load. */
export const ALL_TOOLS: readonly Tool[] = Object.freeze([
  ...TASK_TOOLS,
  ...TRANSACTION_TOOLS,
  ...MERCHANT_TOOLS,
  ...BUDGET_ITEM_TOOLS,
  ...BUDGET_PERIOD_TOOLS,
  ...ACCOUNT_TOOLS,
  ...GOAL_TOOLS,
  ...TAG_TOOLS,
  ...TAG_RULE_TOOLS,
  ...BUDGET_MATCHING_RULE_TOOLS,
  ...TRANSFER_TOOLS,
  ...INVESTMENT_TOOLS,
  ...ANNOTATION_TOOLS,
  ...NOTIFICATION_TOOLS,
  ...SETTINGS_TOOLS,
  ...RETIREMENT_TOOLS,
  ...RETIREMENT_BASIS_TOOLS,
  ...PAYCHECK_TOOLS,
  ...W2_TOOLS,
  ...PAY_YEAR_TOOLS,
]);

/** Register every tool on a request's server, calling the API as that request (`ctx`). */
export function registerAllTools(server: McpServer, ctx: ToolContext): void {
  registerTools(server, ctx, ALL_TOOLS);
}
