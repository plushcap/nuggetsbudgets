import { z } from 'zod';
import { CALENDAR_DAY_YEARS, isCalendarDay, queryBoolean, queryCalendarDay, queryEnum, queryInt, queryPage, queryUuid } from './primitives.js';
import { dayText, nullableDayText, nullableResponseAmount, responseAmount } from './responses.js';
import { TAG_REPORT_FLOW_MEASURES } from './vocabulary.js';

/** Which way the Sankey chart lays its flows: left to right (the default) or right to left. */
export const SANKEY_DIRECTIONS = ['lr', 'rl'] as const;
export type SankeyDirection = (typeof SANKEY_DIRECTIONS)[number];

/** What a Sankey report picks its transactions by: the period they are filed under, or their dates. */
export const SANKEY_BASES = ['budget_period', 'dates'] as const;
export type SankeyBasis = (typeof SANKEY_BASES)[number];

/** Where a Sankey block sits: the report root in the middle, money in on one side, money out on the other. */
export const SANKEY_SIDES = ['root', 'in', 'out'] as const;
export type SankeySide = (typeof SANKEY_SIDES)[number];

/**
 * What a Sankey block is: the report root; a tag of the root's tree; the untagged money of one
 * side; or the balance, `saved` (more came in than went out) or `from_savings` (the other way).
 */
export const SANKEY_NODE_KINDS = ['root', 'tag', 'untagged', 'balance', 'category', 'uncategorized'] as const;
export type SankeyNodeKind = (typeof SANKEY_NODE_KINDS)[number];

/**
 * GET /api/reports/sankey/:rootTagUuid: every field of the report, so a parse
 * checks each and one the schema doesn't name fails the route test (`answerProblem`).
 * Amounts are numbers the server added up in cents.
 *
 * The report counts the money of the window (Actual: the transactions; Planned, `allocated`:
 * the budget items' planned amounts) by each one's tag in the report root, the tag the rules or
 * a person gave it. Each tag's own money is netted, and its block stands on the side its net is
 * on: `in:<tag uuid>` (money in, flowing into the root) or `out:<tag uuid>` (money out, flowing
 * from the root); a parent shows on each side its children are. Untagged money is netted per
 * budget item (money filed under none by its sign) and stands on its side, `in:untagged` and
 * `out:untagged`. The balance (`saved` or `from_savings`) makes both sides equal.
 */
export const sankeyNodeSchema = z.object({
  /** `tag:<root uuid>`, `in:<tag uuid>`, `out:<tag uuid>`, `in:untagged`, `out:untagged`, `saved` or `from_savings`. */
  id: z.string(),
  label: z.string(),
  level: z.number().int(),
  color: z.string(),
  side: z.enum(SANKEY_SIDES),
  kind: z.enum(SANKEY_NODE_KINDS),
  /** The tag's uuid, for the root and tag blocks; null otherwise. */
  tag_uuid: z.uuid().nullable(),
  /** The money flowing through the block, never negative. */
  value: responseAmount,
});
export type SankeyNode = z.infer<typeof sankeyNodeSchema>;
export const sankeyLinkSchema = z.object({
  source: z.string(),
  target: z.string(),
  value: responseAmount,
});
/** One line of what a block's own money is: a budget item's (or unfiled money's) net, and how many it counts. */
export const sankeyDrilldownItemSchema = z.object({
  label: z.string(),
  /** The budget item, or null for money filed under none. */
  budget_item_uuid: z.uuid().nullable(),
  /** Pre-signed: money in positive, money out negative. */
  amount: responseAmount,
  /** Transactions (Actual) or budget periods (Planned) counted. */
  count: z.number().int(),
});
export type SankeyDrilldownItem = z.infer<typeof sankeyDrilldownItemSchema>;
export const sankeyResponseSchema = z.object({
  namespace: z.object({
    uuid: z.uuid(),
    name: z.string(),
    flow_measure: z.enum(TAG_REPORT_FLOW_MEASURES),
    max_depth: z.number().int(),
  }),
  period: z.object({
    start_date: nullableDayText,
    end_date: nullableDayText,
    budget_period_uuid: z.uuid().nullable(),
    /** The budget period's name when the report is one's; null for a range of days. */
    budget_period_name: z.string().nullable(),
    /**
     * What the money is picked by: `budget_period`, what is filed under the period (a split by
     * its own period), as the Budget page counts it, so a closed period's report can't change;
     * `dates`, what is dated in the range, wherever it is filed (Planned: the budget periods
     * wholly inside the range).
     */
    basis: z.enum(SANKEY_BASES),
    /** Planned over a range of days: how many budget periods lie wholly inside it (null otherwise). */
    planned_periods: z.number().int().nullable(),
  }),
  direction: z.enum(SANKEY_DIRECTIONS),
  nodes: z.array(sankeyNodeSchema),
  links: z.array(sankeyLinkSchema),
  totals: z.object({
    /** All money in, and all money out (positive), untagged included when shown. */
    money_in: responseAmount,
    money_out: responseAmount,
    /** Money in less money out: the `saved` block, or minus the `from_savings` one. */
    saved: responseAmount,
    untagged_in: responseAmount,
    untagged_out: responseAmount,
  }),
  /** Each block's own money, keyed by block id: what it adds itself, apart from its children. */
  _drilldown: z.record(z.string(), z.array(sankeyDrilldownItemSchema)),
});
export type SankeyResponse = z.infer<typeof sankeyResponseSchema>;

/**
 * GET /api/reports/money-flow: the money flow by category, the main Sankey. Its blocks are the
 * category tree's (`in:<uuid>` on the income side, `out:<uuid>` on the expense side; a category
 * whose money went the other way stands on the other side), `in:uncategorized` and
 * `out:uncategorized` for money in no category, and the balance (`saved`, `from_savings`), as the
 * tag Sankey's are. Each transaction of the window counts once, under its category (a person's,
 * a rule's, else its budget item's), on its category's side: a category's top-level category
 * says which (its designation; `other` is left out). An income category's money that "goes to"
 * an expense category counts on both sides. Planned counts the budget items' planned amounts by
 * their categories.
 */
export const moneyFlowResponseSchema = sankeyResponseSchema.omit({ namespace: true, direction: true }).extend({
  flow_measure: z.enum(TAG_REPORT_FLOW_MEASURES),
  max_depth: z.number().int(),
});
export type MoneyFlowResponse = z.infer<typeof moneyFlowResponseSchema>;

/**
 * GET /api/reports/money-flow's query: the window (a range of days, or a budget period, which
 * wins), the measure (actual by default), and whether to show the uncategorized money and count
 * transfers filed under a budget item.
 */
export const moneyFlowQuery = z
  .object({
    start_date: queryCalendarDay(),
    end_date: queryCalendarDay(),
    budget_period_uuid: queryUuid(),
    flow_measure: queryEnum(TAG_REPORT_FLOW_MEASURES, { default: 'actual', message: "flow_measure must be 'actual' or 'allocated'" }),
    include_uncategorized: queryBoolean({ default: true }),
    include_transfers: queryBoolean({ default: false }),
  })
  .refine((q) => q.start_date !== undefined || q.end_date !== undefined || q.budget_period_uuid !== undefined, {
    message: 'Provide start_date+end_date or budget_period_uuid',
  });
export type MoneyFlowQuery = z.infer<typeof moneyFlowQuery>;

/**
 * GET /api/reports/sankey/:rootTagUuid's query: the window, as a range of days
 * (either end open: the transactions dated in it) or a budget period (the transactions filed
 * under it, and its allocations; it wins over dates sent with it), which way to lay the
 * chart, whether to show the untagged node and count transfers, and a flow measure that
 * overrides the namespace's own. A malformed day or period uuid reached SQL (a 500); a
 * direction was echoed back as sent.
 */
export const sankeyReportQuery = z
  .object({
    start_date: queryCalendarDay(),
    end_date: queryCalendarDay(),
    budget_period_uuid: queryUuid(),
    direction: queryEnum(SANKEY_DIRECTIONS, { default: 'lr' }),
    include_untagged: queryBoolean({ default: true }),
    include_transfers: queryBoolean({ default: false }),
    flow_measure_override: queryEnum(TAG_REPORT_FLOW_MEASURES, { message: "flow_measure_override must be 'actual' or 'allocated'" }),
  })
  .refine((q) => q.start_date !== undefined || q.end_date !== undefined || q.budget_period_uuid !== undefined, {
    message: 'Provide start_date+end_date or budget_period_uuid',
  });
export type SankeyReportQuery = z.infer<typeof sankeyReportQuery>;

// ---- The household reports: Monthly statement, Spending by merchant, Envelope balances, Reimbursable ----
//
// Each is one GET under /api/reports, member level, read under the ledger's RLS. Amounts are
// numbers the server added up in whole cents (or NUMERIC text), pre-signed as the ledger
// writes them: income and money back above zero, spending below.

/** A budget period as a report names it. */
export const reportPeriodSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  year: z.number().int(),
  month_number: z.number().int(),
  start_date: dayText,
  end_date: dayText,
  /** Whether it is closed (read-only); its figures are worked out the same way either way. */
  closed: z.boolean(),
});
export type ReportPeriod = z.infer<typeof reportPeriodSchema>;

/**
 * One budget item's line of a statement: its period item's figures as the Budget page shows
 * them (calculate_budget/actual/transfers/remaining_for_period_item).
 */
export const statementLineSchema = z.object({
  budget_item_uuid: z.uuid(),
  period_item_uuid: z.uuid(),
  name: z.string(),
  /** What the period plans for it (its budget events, transfers included). */
  budget: responseAmount,
  /** What actually moved under it in the period (pre-signed). */
  actual: responseAmount,
  /** Money moved to or from it between items. */
  transfers: responseAmount,
  /** What is left: an envelope's counts every period before this one too. */
  remaining: responseAmount,
});
export type StatementLine = z.infer<typeof statementLineSchema>;

const statementTotalsSchema = z.object({
  budget: responseAmount,
  actual: responseAmount,
  transfers: responseAmount,
  remaining: responseAmount,
});

/** A group of expense lines: one type and subtype ("Monthly" · "Fixed"), with its subtotal. */
export const statementGroupSchema = z.object({
  type: z.string(),
  subtype: z.string(),
  totals: statementTotalsSchema,
  lines: z.array(statementLineSchema),
});

/**
 * GET /api/reports/monthly-statement: one budget period's statement. `summary` is the
 * period's "Actual" remaining and its parts (calculateActualRemaining, the figures the
 * Budget page, Close-Out and the Reports hub show); the sections are the Budget page's
 * (deriveBudgetSections) with its subtotals (computeAllSubtotals).
 */
export const monthlyStatementResponseSchema = z.object({
  period: reportPeriodSchema,
  summary: z.object({
    /** What the income items plan. */
    planned_income: responseAmount,
    actual_income: responseAmount,
    /** What monthly expense items spent (pre-signed: below zero). */
    monthly_actual: responseAmount,
    /** What monthly expense items plan. */
    planned_monthly: responseAmount,
    envelope_budget: responseAmount,
    /** Actual income less monthly spending and envelope plans: the period's net. */
    actual_remaining: responseAmount,
    fixed_remaining: responseAmount,
    estimated_remaining: responseAmount,
  }),
  income: z.object({ totals: statementTotalsSchema, lines: z.array(statementLineSchema) }),
  spending: z.object({ totals: statementTotalsSchema, groups: z.array(statementGroupSchema) }),
  /**
   * The envelope account's transfers filed under the period (Close-Out's and the Budget page's
   * figure): their net (into the account above zero) and count. null without an envelope account.
   */
  envelope_transfers: z.object({ account_name: z.string(), net: responseAmount, count: z.number().int() }).nullable(),
});
export type MonthlyStatementResponse = z.infer<typeof monthlyStatementResponseSchema>;

/** A query value a report can't do without: absent or empty is refused as malformed is (400, naming the field). */
const required = <T extends z.ZodType>(schema: T) => z.preprocess((value) => (value === '' ? undefined : value), schema);
const requiredQueryUuid = (field: string) => required(z.uuid({ error: `${field} must be a uuid.` }));
const requiredQueryDay = (field: string) => {
  const message = `${field} must be a real date, as YYYY-MM-DD, from ${CALENDAR_DAY_YEARS.min} to ${CALENDAR_DAY_YEARS.max}.`;
  return required(z.string({ error: message }).refine(isCalendarDay, { error: message }));
};

/** GET /api/reports/monthly-statement's query: the period, by uuid. */
export const monthlyStatementQuery = z.object({
  budget_period_uuid: requiredQueryUuid('budget_period_uuid'),
});

/** The most a page of the report lists may hold, and the default. */
export const REPORT_PAGE_LIMITS = { defaultLimit: 25, maxLimit: 200 } as const;

const dateRange = {
  start_date: requiredQueryDay('start_date'),
  end_date: requiredQueryDay('end_date'),
};

/**
 * GET /api/reports/spending-by-merchant's query: an inclusive range of days (a budget period's
 * own days, when the page is on one) and a page of the ranking.
 */
export const spendingByMerchantQuery = z
  .object({ ...dateRange, ...queryPage(REPORT_PAGE_LIMITS) })
  .refine((q) => q.start_date <= q.end_date, {
    message: 'start_date must be on or before end_date',
    path: ['end_date'],
  });

/** One merchant's line: its net over the range (below zero: spending), how often, and when last. */
export const merchantSpendingLineSchema = z.object({
  merchant_uuid: z.uuid(),
  name: z.string(),
  /** SUM(amount): spending below zero, a refund taking from it. */
  net: responseAmount,
  transaction_count: z.number().int(),
  /** The day of its latest transaction in the range. */
  last_date: dayText,
});
export type MerchantSpendingLine = z.infer<typeof merchantSpendingLineSchema>;

/**
 * GET /api/reports/spending-by-merchant: merchants ranked by what was spent with them over the
 * range, the most first. A merchant's figure is its page's net (the pre-signed sum of its
 * transactions, a split once by its parent) over income and expense rows only: no transfers,
 * card payments, opening balances or balance adjustments. Only merchants with net spending
 * (below zero) are ranked.
 */
export const spendingByMerchantResponseSchema = z.object({
  start_date: dayText,
  end_date: dayText,
  /** Every ranked merchant's net, added up (below zero). */
  total_net: responseAmount,
  /** How many merchants are ranked. */
  merchant_count: z.number().int(),
  /** Expenses without a merchant (pre-signed; income without one is left out), and how many. */
  no_merchant: z.object({ net: responseAmount, transaction_count: z.number().int() }),
  /** The ten most, whatever the page: the chart's. */
  top: z.array(merchantSpendingLineSchema),
  page: z.number().int(),
  limit: z.number().int(),
  merchants: z.array(merchantSpendingLineSchema),
});
export type SpendingByMerchantResponse = z.infer<typeof spendingByMerchantResponseSchema>;

/** How many periods the envelope report reaches back, at most and by default. */
export const ENVELOPE_REPORT_PERIODS = { default: 12, max: 120 } as const;

/** GET /api/reports/envelope-balances's query: the last period shown, and how many periods up to it. */
export const envelopeBalancesQuery = z.object({
  budget_period_uuid: requiredQueryUuid('budget_period_uuid'),
  periods: queryInt({ min: 1, max: ENVELOPE_REPORT_PERIODS.max, default: ENVELOPE_REPORT_PERIODS.default }),
});

/**
 * GET /api/reports/envelope-balances: each envelope's balance at the end of each period of the
 * range (its period item's calculated remaining, calculate_remaining_for_period_items: what the
 * Budget page and Close-Out show for that period), and what the range budgeted and spent.
 * An envelope is a budget item of type Envelope, as Close-Out's reconciliation counts them.
 */
export const envelopeBalancesResponseSchema = z.object({
  /** The periods of the range, oldest first. */
  periods: z.array(reportPeriodSchema),
  /** The period before the range, whose balances the range starts from; null for the first period there is. */
  before: reportPeriodSchema.nullable(),
  envelopes: z.array(
    z.object({
      budget_item_uuid: z.uuid(),
      name: z.string(),
      /** Its balance at each period's end, in `periods`' order; null where it had no period item. */
      balances: z.array(nullableResponseAmount),
      /** Its balance at the end of `before`; null without one. */
      start_balance: nullableResponseAmount,
      /** What its period items in the range budgeted (transfers included) and spent (pre-signed). */
      budgeted: responseAmount,
      spent: responseAmount,
    }),
  ),
  /** Every envelope's balance added up, per period; and the range's totals. */
  totals: z.object({
    balances: z.array(responseAmount),
    start_balance: responseAmount,
    budgeted: responseAmount,
    spent: responseAmount,
  }),
});
export type EnvelopeBalancesResponse = z.infer<typeof envelopeBalancesResponseSchema>;

/**
 * The name the Reimbursable report looks for when no tag is chosen: a tag called this (any
 * case), with a sub-tag for each person or employer that pays expenses back.
 */
export const REIMBURSABLE_TAG_NAME = 'Reimbursable';

/** GET /api/reports/reimbursable's query: the tag (else the one named Reimbursable) and a page of what is still owed. */
export const reimbursableQuery = z.object({
  tag_uuid: queryUuid(),
  ...queryPage(REPORT_PAGE_LIMITS),
});

const reimbursableFiguresSchema = z.object({
  /** What was spent (the tagged transactions below zero), as a positive amount. */
  spent: responseAmount,
  /** What came back (the tagged transactions above zero). */
  paid_back: responseAmount,
  /**
   * spent less paid back, netted (below zero when more came back). For a group, what it still
   * owes; for the totals, the tag page's net, in which one group's overpayment offsets another's
   * debt. What is still owed in all is `outstanding.amount`.
   */
  owed: responseAmount,
  transaction_count: z.number().int(),
});

/**
 * GET /api/reports/reimbursable: what a tag's expenses came to, what was paid back (money in
 * carrying the same tag) and what is still owed, all time, per sub-tag, and the expenses not
 * paid back yet: each group's repayments settle its oldest expenses first.
 */
export const reimbursableResponseSchema = z.object({
  /** The tag read; null when none was chosen and none is named Reimbursable. */
  tag: z.object({ uuid: z.uuid(), name: z.string(), color: z.string().nullable(), chosen_by_name: z.boolean() }).nullable(),
  totals: reimbursableFiguresSchema,
  /** Each direct sub-tag's branch, then the tag itself (what carries it alone); groups with nothing are left out. */
  groups: z.array(reimbursableFiguresSchema.extend({ tag_uuid: z.uuid(), name: z.string(), is_parent: z.boolean() })),
  outstanding: z.object({
    /** How many expenses are still owed in all, and what they come to (positive): every group's owed above zero, added up. */
    total: z.number().int(),
    amount: responseAmount,
    page: z.number().int(),
    limit: z.number().int(),
    /** Newest first. */
    rows: z.array(
      z.object({
        transaction_uuid: z.uuid(),
        transaction_date: dayText,
        description: z.string().nullable(),
        merchant_name: z.string().nullable(),
        account_name: z.string().nullable(),
        /** The expense (below zero). */
        amount: responseAmount,
        /** What of it is still owed (positive; all of it, or the part a repayment didn't cover). */
        owed: responseAmount,
        group: z.string(),
      }),
    ),
  }),
});
export type ReimbursableResponse = z.infer<typeof reimbursableResponseSchema>;
