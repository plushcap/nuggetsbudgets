import type { McpServer } from '@modelcontextprotocol/server';
import { registerTools, type Tool, type ToolContext } from './helpers.js';
import { TASK_TOOLS } from './tasks.js';
import { TRANSACTION_TOOLS } from './transactions.js';
import { MERCHANT_TOOLS } from './merchants.js';
import { BUDGET_ITEM_TOOLS } from './budget_items.js';
import { BUDGET_PERIOD_TOOLS } from './budget_periods.js';
import { ACCOUNT_TOOLS } from './accounts.js';
import { GOAL_TOOLS } from './goals.js';
import { BILL_TOOLS } from './bills.js';
import { LOAN_TOOLS } from './loans.js';
import { TAG_TOOLS } from './tags.js';
import { TAG_RULE_TOOLS } from './tagRules.js';
import { BUDGET_MATCHING_RULE_TOOLS } from './budget_matching_rules.js';
import { TRANSFER_TOOLS } from './transfers.js';
import { INVESTMENT_TOOLS } from './investments.js';
import { CONVERSATION_TOOLS } from './conversations.js';
import { NOTIFICATION_TOOLS } from './notifications.js';
import { SETTINGS_TOOLS } from './settings.js';
import { RETIREMENT_TOOLS } from './retirement.js';
import { PAYCHECK_TOOLS } from './paychecks.js';
import { W2_TOOLS } from './w2s.js';
import { STORE_ORDER_TOOLS } from './storeOrders.js';
import { STOCK_GRANT_TOOLS } from './stockGrants.js';
import { INVESTMENT_ACTIVITY_TOOLS } from './investmentActivity.js';
import { DIVIDEND_TOOLS } from './dividends.js';
import { TAX_FILING_TOOLS } from './taxFilings.js';
import { DOCUMENT_TOOLS } from './documents.js';
import { PAY_YEAR_TOOLS } from './payYears.js';
import { SKILL_TOOLS } from './skills.js';
import { TOKEN_ACCESS_TOOLS } from './tokenAccess.js';

/** Every tool by the area of the app it works in, in the order tools/list answers them: built once, when the modules load. */
export const TOOL_AREAS: readonly { readonly area: string; readonly tools: readonly Tool[] }[] = Object.freeze([
  { area: 'Tasks', tools: TASK_TOOLS },
  { area: 'Transactions', tools: TRANSACTION_TOOLS },
  { area: 'Store orders', tools: STORE_ORDER_TOOLS },
  { area: 'Merchants', tools: MERCHANT_TOOLS },
  { area: 'Budget items and categories', tools: BUDGET_ITEM_TOOLS },
  { area: 'Budget periods', tools: BUDGET_PERIOD_TOOLS },
  { area: 'Accounts', tools: ACCOUNT_TOOLS },
  { area: 'Goals', tools: GOAL_TOOLS },
  { area: 'Bills', tools: BILL_TOOLS },
  { area: 'Loans', tools: LOAN_TOOLS },
  { area: 'Tags', tools: TAG_TOOLS },
  { area: 'Tag and category rules', tools: TAG_RULE_TOOLS },
  { area: 'Budget matching rules', tools: BUDGET_MATCHING_RULE_TOOLS },
  { area: 'Transfers', tools: TRANSFER_TOOLS },
  { area: 'Investments', tools: INVESTMENT_TOOLS },
  { area: 'Agent Chat', tools: CONVERSATION_TOOLS },
  { area: 'Notifications', tools: NOTIFICATION_TOOLS },
  { area: 'Settings', tools: SETTINGS_TOOLS },
  { area: 'Retirement', tools: RETIREMENT_TOOLS },
  { area: 'Paychecks', tools: PAYCHECK_TOOLS },
  { area: 'W-2s', tools: W2_TOOLS },
  { area: 'Stock grants', tools: STOCK_GRANT_TOOLS },
  { area: 'Investment activity', tools: INVESTMENT_ACTIVITY_TOOLS },
  { area: 'Dividends', tools: DIVIDEND_TOOLS },
  { area: 'Tax filings', tools: TAX_FILING_TOOLS },
  { area: 'Documents', tools: DOCUMENT_TOOLS },
  { area: 'Pay years', tools: PAY_YEAR_TOOLS },
  { area: 'Skills', tools: SKILL_TOOLS },
  { area: 'MCP access', tools: TOKEN_ACCESS_TOOLS },
]);

/** Every tool, in the order tools/list answers them. */
export const ALL_TOOLS: readonly Tool[] = Object.freeze(TOOL_AREAS.flatMap(({ tools }) => tools));

/** Register every tool on a request's server, calling the API as that request (`ctx`). */
export function registerAllTools(server: McpServer, ctx: ToolContext): void {
  registerTools(server, ctx, ALL_TOOLS);
}
