import { sql } from 'kysely';
import {
  DEFAULT_RETIREMENT_SETTINGS,
  RETIREMENT_LIMITS,
  assetType,
  budgetExpenseType,
  contributionLimitOfSubtype,
  planHorizonYears,
  budgetItemStatus,
  budgetPriority,
  cashFlowEndKind,
  cashFlowProblem,
  cashFlowFrequency,
  cashFlowStartKind,
  defaultAccountIncluded,
  defaultSpendingFate,
  employerContributionTreatment,
  assetMixSchema,
  milestoneKind,
  mergeScenario,
  phasesProblem,
  retirementPlanSettingsPatchSchema,
  mergeRetirementSettings,
  retirementModelWarnings,
  retirementPlanSettingsSchema,
  securityType,
  spendingAmountBasis,
  suggestedTaxTreatment,
  taxTreatment,
  transactionType,
  type AssetMix,
  type CashFlowDirection,
  type CashFlowEnd,
  type CashFlowFrequency,
  type CashFlowKind,
  type CashFlowStart,
  type HouseholdRelationship,
  type InflationClass,
  type EmployerContributionTreatment,
  type ModelAccountTreatment,
  type RetirementAllocation,
  type RetirementAllocationSource,
  type RetirementModel,
  type RetirementModelAccount,
  type RetirementModelAnswer,
  type RetirementMilestone,
  type RetirementPlanSettings,
  type RetirementPlanSettingsPatch,
  type RetirementRowOrigin,
  type SpendingAmountBasis,
  type SpendingFate,
  type TaxTreatment,
} from '@nuggets/shared';
import { statementRecordsByPerson } from './SocialSecurityStatementService.js';
import { getDb } from '../../db/withTenant.js';
import { appToday } from '../../utils/appDate.js';
import { addMonths, firstOfMonth } from '../../utils/calendarDate.js';
import { createLogger } from '../../utils/logger.js';
import { numericToCents } from '../../utils/money.js';
import { accountBalanceService } from '../AccountBalanceService.js';
import {
  accountSettingsOf,
  cashFlowsOf,
  defaultAccountSettings,
  defaultPlanPerson,
  defaultSpendingValues,
  planByUuid,
  planPeopleOf,
  rowAnswer,
  spendingItemsOf,
  type CashFlowRow,
} from './RetirementPlanService.js';
import { accountReading, keptAccountIds, readSplit } from './accountReading.js';

const logger = createLogger({ service: 'RetirementModelService' });

/**
 * The engine's input for a plan (GET /api/retirement/plans/:uuid/model): the household's people,
 * accounts, spending and cash flows, read live from the ledger, with the plan's rows and, for a
 * scenario, the scenario's merged over the base's (mergeScenario in @nuggets/shared). Money is
 * integer cents in today's dollars. Read only: nothing is written or stored.
 *
 * - Balances: AccountBalanceService (the one balance definition). When they can't be computed
 *   the accounts are left out of the model, each with a warning.
 * - Allocation, a fact of the account's (the same in every plan and scenario): when the account's
 *   `use_look_through` is on and it has priced holdings, the open lots' market value by each
 *   security's asset-class composition (its latest `fund_compositions` snapshot, dimension
 *   asset_class), else by its security_type, with the oldest price or snapshot date used as its
 *   as-of; otherwise the account's `asset_mix` (read off a statement, as of `asset_mix_as_of`);
 *   otherwise by treatment (cash all cash, others 60/40), with an ASSET_MIX_MISSING warning for an
 *   included non-cash account.
 * - Fee: the holdings' value-weighted expense ratio (a security without one counts as none),
 *   whenever the account has priced holdings, whichever the mix's source; else none.
 * - Gains fraction (the federal tax mode's long-term gains share of a taxable withdrawal): for an
 *   account with taxable money and priced open lots, the lots' unrealized gain (market value less
 *   the remaining shares' cost basis) over the larger of the balance and the lots' value, 0 to 1 (a
 *   loss is 0: the plan doesn't harvest losses); else null, and the plan's gains share applies.
 * - A budget item's actual figure: its average spend over the last 12 complete calendar months
 *   before the household's today (its transactions dated in them, filed under a period or not, the
 *   period closed or not), over the calendar months
 *   since the item began; a bill without history uses its schedule (amount ÷ months between
 *   payments); any other item without history its plan amount (default_budget_amount).
 */

/** The share of an asset-class composition's value (`Domestic Stock`, `Foreign Bond`, `Cash`, …) that is stock, bond or cash. */
function assetClassOf(value: string): keyof RetirementAllocation {
  const v = value.toLowerCase();
  if (/cash|money market/.test(v)) return 'cash';
  if (/bond|fixed|preferred|convertible/.test(v)) return 'bond';
  return 'stock';
}

/** A security with no composition, by its type: stock, ETF, mutual fund (and crypto, other) as stock. */
function securityTypeClass(type: string): keyof RetirementAllocation {
  if (type === securityType.enum.bond) return 'bond';
  if (type === securityType.enum.money_market) return 'cash';
  return 'stock';
}

const SIXTY_FORTY: RetirementAllocation = { stock: 0.6, bond: 0.4, cash: 0 };
const ALL_CASH: RetirementAllocation = { stock: 0, bond: 0, cash: 1 };

interface Holdings {
  valueCents: number;
  allocation: RetirementAllocation;
  feePercent: number;
  /** The open priced lots' market value less their remaining cost basis, in cents. */
  gainCents: number;
  /** The oldest of the held securities' latest price dates and the composition snapshots used. */
  asOf: string | null;
  /** The oldest of the held securities' latest price dates. */
  pricesAsOf: string | null;
}

const older = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : a < b ? a : b);

/** Each account's holdings: market value, allocation and value-weighted fee. Accounts without open lots of value are absent. */
async function holdingsOf(accountIds: number[]): Promise<Map<number, Holdings>> {
  const out = new Map<number, Holdings>();
  if (accountIds.length === 0) return out;
  const { rows } = await sql<{ account_id: number; security_id: number; security_type: string; expense_ratio: string | null; market_value: string | null; price_date: string | null; cost_basis: string | null }>`
    SELECT tl.account_id, tl.security_id, s.security_type, s.expense_ratio_percentage AS expense_ratio,
           round(SUM(tl.shares_remaining) * lp.close, 2) AS market_value, lp.price_date::text AS price_date,
           round(SUM(tl.shares_remaining * tl.cost_basis_per_share), 2) AS cost_basis
      FROM tax_lots tl
      JOIN securities s ON s.id = tl.security_id
      LEFT JOIN LATERAL (
        SELECT close, price_date FROM security_prices sp WHERE sp.security_id = tl.security_id ORDER BY sp.price_date DESC LIMIT 1
      ) lp ON true
     WHERE tl.is_open = true AND tl.account_id = ANY(${accountIds}::int[])
     GROUP BY tl.account_id, tl.security_id, s.security_type, s.expense_ratio_percentage, lp.close, lp.price_date
  `.execute(getDb());
  const held = rows.map((r) => ({ ...r, cents: numericToCents(r.market_value) })).filter((r) => r.cents > 0);
  if (held.length === 0) return out;

  const securityIds = [...new Set(held.map((h) => h.security_id))];
  const { rows: comp } = await sql<{ security_id: number; dimension_value: string; weight_percentage: string; snapshot_date: string }>`
    SELECT fc.security_id, fc.dimension_value, fc.weight_percentage, fc.snapshot_date::text AS snapshot_date
      FROM fund_compositions fc
      JOIN (
        SELECT security_id, MAX(snapshot_date) AS latest FROM fund_compositions
         WHERE dimension = 'asset_class' AND security_id = ANY(${securityIds}::int[])
         GROUP BY security_id
      ) m ON m.security_id = fc.security_id AND m.latest = fc.snapshot_date
     WHERE fc.dimension = 'asset_class'
  `.execute(getDb());
  const mixOf = new Map<number, RetirementAllocation>();
  const snapshotOf = new Map<number, string>();
  for (const c of comp) {
    const mix = mixOf.get(c.security_id) ?? { stock: 0, bond: 0, cash: 0 };
    mix[assetClassOf(c.dimension_value)] += Number(c.weight_percentage);
    mixOf.set(c.security_id, mix);
    snapshotOf.set(c.security_id, c.snapshot_date);
  }

  const sums = new Map<number, { value: number; stock: number; bond: number; cash: number; fee: number; gain: number; asOf: string | null; pricesAsOf: string | null }>();
  for (const h of held) {
    const sum = sums.get(h.account_id) ?? { value: 0, stock: 0, bond: 0, cash: 0, fee: 0, gain: 0, asOf: null, pricesAsOf: null };
    const weights = mixOf.get(h.security_id);
    const total = weights ? weights.stock + weights.bond + weights.cash : 0;
    sum.asOf = older(sum.asOf, h.price_date);
    sum.pricesAsOf = older(sum.pricesAsOf, h.price_date);
    if (weights && total > 0) {
      sum.stock += (h.cents * weights.stock) / total;
      sum.bond += (h.cents * weights.bond) / total;
      sum.cash += (h.cents * weights.cash) / total;
      sum.asOf = older(sum.asOf, snapshotOf.get(h.security_id) ?? null);
    } else {
      sum[securityTypeClass(h.security_type)] += h.cents;
    }
    sum.value += h.cents;
    sum.fee += h.cents * Number(h.expense_ratio ?? 0);
    sum.gain += h.cents - numericToCents(h.cost_basis);
    sums.set(h.account_id, sum);
  }
  for (const [accountId, s] of sums) {
    out.set(accountId, {
      valueCents: s.value,
      allocation: { stock: s.stock / s.value, bond: s.bond / s.value, cash: s.cash / s.value },
      feePercent: s.fee / s.value,
      gainCents: s.gain,
      asOf: s.asOf,
      pricesAsOf: s.pricesAsOf,
    });
  }
  return out;
}

/** A taxable withdrawal's long-term gains share from the account's lots (see the header), or null without priced lots or taxable money. */
function gainsFraction(treatment: string, taxSplit: Partial<Record<string, number>> | null, held: Holdings | undefined, balanceCents: number): number | null {
  const taxableMoney = treatment === taxTreatment.enum.taxable || (treatment === taxTreatment.enum.mixed && (taxSplit?.['taxable'] ?? 0) > 0);
  if (!taxableMoney || !held || held.valueCents <= 0) return null;
  return Math.min(1, Math.max(0, held.gainCents / Math.max(balanceCents, held.valueCents)));
}

interface Baseline {
  actualCents: number;
  months: number;
  source: 'history' | 'bill' | 'planned';
  plannedCents: number;
}

/**
 * Each budget item's monthly figures: its actual average over the last 12 complete months (spend
 * as a positive figure for an Expense item, income for an Income one), the bill or plan fallback,
 * and its plan amount.
 */
async function baselinesOf(
  items: Array<{ id: number; expense_type: string | null; isbill: boolean; default_budget_amount: string | null; recurring_payment_amount: string | null; recurring_payment_frequency: number | null }>,
  today: string,
): Promise<Map<number, Baseline>> {
  const out = new Map<number, Baseline>();
  if (items.length === 0) return out;
  const monthStart = firstOfMonth(today);
  const windowStart = addMonths(monthStart, -12);
  // By transaction date: a month counts whether or not the ledger has a budget period for it.
  const { rows: sums } = await sql<{ id: number; total: string | null; transactions: number; first_month: string | null; created_month: string }>`
    WITH spent AS (
      SELECT t.budget_item_id, SUM(t.amount) AS total, count(*)::int AS transactions,
             date_trunc('month', MIN(t.transaction_date))::date AS first_month
        FROM transactions t
       WHERE t.budget_item_id = ANY(${items.map((i) => i.id)}::int[])
         AND t.transaction_date >= ${windowStart}::date AND t.transaction_date < ${monthStart}::date
         AND t.type IN (${sql.lit(transactionType.enum.expense)}, ${sql.lit(transactionType.enum.income)})
         AND (t.is_split_parent IS NULL OR t.is_split_parent = false)
       GROUP BY t.budget_item_id
    )
    SELECT bi.id, s.total, COALESCE(s.transactions, 0) AS transactions, s.first_month::text AS first_month,
           date_trunc('month', bi.created_at AT TIME ZONE app_timezone())::date::text AS created_month
      FROM budget_items bi
      LEFT JOIN spent s ON s.budget_item_id = bi.id
     WHERE bi.id = ANY(${items.map((i) => i.id)}::int[])
  `.execute(getDb());
  // The divisor is calendar months: from the month the item began (the earlier of the month it was
  // created and the month of its first transaction in the window, but not before the window) to
  // this month. A part month at its start counts as a whole one.
  const rows = sums.map((r) => {
    const began = r.first_month !== null && r.first_month < r.created_month ? r.first_month : r.created_month;
    const from = began < windowStart ? windowStart : began;
    return { ...r, months: Math.max(0, monthsBetween(from, monthStart)) };
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const item of items) {
    const row = byId.get(item.id);
    const plannedCents = Math.abs(numericToCents(item.default_budget_amount));
    const sign = item.expense_type === budgetExpenseType.enum.Expense ? -1 : 1;
    if (row && row.transactions > 0 && row.months > 0) {
      const average = Math.round((sign * numericToCents(row.total)) / row.months);
      out.set(item.id, { actualCents: Math.max(0, average), months: row.months, source: 'history', plannedCents });
      continue;
    }
    const frequency = item.recurring_payment_frequency ?? 0;
    const billCents = Math.abs(numericToCents(item.recurring_payment_amount));
    if (item.isbill && frequency >= 1 && billCents > 0) {
      // A year's payments (amount × 12 ÷ months between payments), a month.
      out.set(item.id, { actualCents: Math.round(billCents / frequency), months: 0, source: 'bill', plannedCents });
      continue;
    }
    out.set(item.id, { actualCents: plannedCents, months: 0, source: 'planned', plannedCents });
  }
  return out;
}

/** Calendar months from one 'YYYY-MM-DD' day's month to another's. */
const monthsBetween = (from: string, to: string): number =>
  (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));

/** A stored settings document read as the schema reads it; one that no longer reads (a key since removed) falls back, logged. */
function readSettings(planId: number, stored: unknown): RetirementPlanSettingsPatch {
  const parsed = retirementPlanSettingsPatchSchema.safeParse(stored ?? {});
  if (parsed.success) return parsed.data;
  logger.warn({ planId, issues: parsed.error.issues.map((i) => i.path.join('.')) }, 'A retirement plan\'s stored settings do not read; using the defaults for them');
  return {};
}

type AccountMeta = RetirementModelAnswer['accounts'][number];
type SpendingMeta = RetirementModelAnswer['spending'][number];


const centsOrNull = (value: string | null): number | null => (value === null ? null : numericToCents(value));

/** An account's stored mix in percent, or null when unset or it doesn't read (then the default applies, with a warning). */
function storedMix(stored: unknown): AssetMix | null {
  if (stored === null || stored === undefined) return null;
  const parsed = assetMixSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

/**
 * The model answer. `modelWarnings: false` leaves out retirementModelWarnings (the warnings of the
 * model itself, which run a projection): the routes have them worked out in a worker thread
 * (modelWarningsOf), off the main thread and after the transaction.
 */
export async function buildRetirementModel(planUuid: string, { modelWarnings = true } = {}): Promise<RetirementModelAnswer> {
  const plan = await planByUuid(planUuid);
  const base = plan.parent_plan_id === null ? plan : await getDb()
    .selectFrom('retirement_plans')
    .select(['id', 'uuid', 'name', 'parent_plan_id', 'settings'])
    .where('id', '=', plan.parent_plan_id)
    .executeTakeFirstOrThrow();
  const scenario = plan.parent_plan_id === null ? null : plan;
  const planIds = scenario ? [base.id, scenario.id] : [base.id];
  const today = await appToday();

  // One after another: they share the request's connection.
  const people = await getDb().selectFrom('household_people').select(['id', 'uuid', 'name', 'birth_date', 'relationship', 'sort_order']).orderBy('sort_order').orderBy('birth_date').orderBy('id').execute();
  const accounts = await getDb()
      .selectFrom('accounts')
      .select(['id', 'uuid', 'name', 'type', 'account_type', 'subtype', 'tax_treatment', 'owner_person_id', 'tax_split', 'tax_split_as_of', 'asset_mix', 'asset_mix_as_of', 'use_look_through', 'close_account', 'hide_account'])
      // Liabilities aren't in a plan in this phase.
      .where((eb) => eb.or([eb('type', 'is', null), eb('type', '!=', assetType.enum.Liability)]))
      .orderBy('name')
      .orderBy('id')
      .execute();
  const budgetItems = await getDb()
      .selectFrom('budget_items as bi')
      .leftJoin('categories as c', 'c.id', 'bi.category_id')
      .select(['bi.id', 'bi.uuid', 'bi.name', 'bi.expense_type', 'bi.priority', 'bi.isbill', 'bi.default_budget_amount', 'bi.recurring_payment_amount', 'bi.recurring_payment_frequency', 'c.name as category_name'])
      .where('bi.expense_type', 'in', [budgetExpenseType.enum.Expense, budgetExpenseType.enum.Income])
      .where((eb) => eb.or([eb('bi.status', 'is', null), eb('bi.status', '!=', budgetItemStatus.enum.archived)]))
      .orderBy('c.name')
      .orderBy('bi.name')
      .orderBy('bi.id')
      .execute();
  const planPeople = await planPeopleOf(planIds);
  const accountRows = await accountSettingsOf(planIds);
  const spendingRows = await spendingItemsOf(planIds);
  const flowRows = await cashFlowsOf(planIds);
  const statements = await statementRecordsByPerson();

  const personUuid = new Map(people.map((p) => [p.id, p.uuid]));
  const uuidOfPerson = (id: number | null): string | null => (id === null ? null : (personUuid.get(id) ?? null));

  // A stored document whose phases no longer pass the check still reads (merged, unchecked): the page can fix it.
  const basePatch = readSettings(base.id, base.settings);
  const baseParsed = retirementPlanSettingsSchema.safeParse(basePatch);
  const baseSettings = baseParsed.success ? baseParsed.data : mergeRetirementSettings(DEFAULT_RETIREMENT_SETTINGS, basePatch);
  const scenarioSettings = scenario ? readSettings(scenario.id, scenario.settings) : null;

  const rowsOf = <T extends { plan_id: number }>(rows: T[], planId: number) => rows.filter((r) => r.plan_id === planId);
  const accountByUuid = new Map(accounts.map((a) => [a.uuid, a]));
  const categoryOfItem = new Map(budgetItems.map((i) => [i.uuid, i.category_name]));
  const merged = mergeScenario(
    {
      settings: baseSettings,
      people: rowsOf(planPeople, base.id),
      accounts: rowsOf(accountRows, base.id),
      spending: rowsOf(spendingRows, base.id),
      cash_flows: rowsOf(flowRows, base.id),
    },
    scenario && scenarioSettings
      ? {
          settings: scenarioSettings,
          people: rowsOf(planPeople, scenario.id),
          accounts: rowsOf(accountRows, scenario.id),
          spending: rowsOf(spendingRows, scenario.id),
          cash_flows: rowsOf(flowRows, scenario.id),
        }
      : null,
    // A scenario's row for something the base has no row for lays its changes over the defaults.
    {
      // The defaults' amounts are decimal text, as the rows' are.
      people: (_row) => defaultPlanPerson() as Partial<typeof _row>,
      accounts: (row) => {
        const account = accountByUuid.get(row.account_uuid);
        return account ? (defaultAccountSettings({ ...account, tax_treatment: account.tax_treatment as TaxTreatment | null }) as Partial<typeof row>) : {};
      },
      spending: (row) => defaultSpendingValues(categoryOfItem.get(row.budget_item_uuid) ?? null) as Partial<typeof row>,
    },
  );
  const warnings: RetirementModelAnswer['warnings'] = [];
  let settings: RetirementPlanSettings = merged.settings ?? DEFAULT_RETIREMENT_SETTINGS;
  // The base's phases may since have moved past the scenario's: the scenario's don't fit them any more.
  if (scenario && phasesProblem(settings) && !phasesProblem(baseSettings)) {
    settings = { ...settings, phases: baseSettings.phases };
    warnings.push({
      code: 'SETTINGS_INVALID',
      account_uuid: null,
      message: 'This scenario’s spending phases no longer fit the base plan’s (slow-go must start before no-go), so the base plan’s phases are used. Change the phases on the Assumptions tab.',
    });
  }

  // People: every household person; the plan's are in_plan.
  const planPersonOf = new Map(merged.people.map((r) => [r.person_uuid, r]));
  const modelPeople = people.map((p) => {
    const row = planPersonOf.get(p.uuid);
    return {
      uuid: p.uuid,
      name: p.name,
      birth_date: p.birth_date,
      relationship: p.relationship as HouseholdRelationship,
      in_plan: row !== undefined,
      retirement_age_months: row ? row.retirement_age_months : null,
      annual_salary_cents: row ? numericToCents(row.annual_salary) : 0,
      salary_growth_percent: row ? Number(row.salary_growth_percent) : 0,
      ss_benefit_at_fra_cents: row ? centsOrNull(row.ss_benefit_at_fra) : null,
      ss_claim_age_months: row ? row.ss_claim_age_months : null,
      planning_age_years: row ? row.planning_age_years : 95,
      death_age_years: row ? row.death_age_years : null,
      // An adult's SSA Statement: the plan computes their benefit from its earnings record.
      ss_earnings: statements.get(p.id) ?? null,
    };
  });
  const peopleMeta = people.map((p) => {
    const row = planPersonOf.get(p.uuid);
    return { person_uuid: p.uuid, person_id: p.id, source: (row?.source ?? 'default') as RetirementRowOrigin, overridden_fields: row?.source === 'scenario' ? row.overridden_fields : [] };
  });

  // Accounts.
  const balances = await accountBalanceService.tryGetBalances(accounts.map((a) => a.id));
  const holdings = await holdingsOf(accounts.map((a) => a.id));
  const accountRowOf = new Map(merged.accounts.map((r) => [r.account_uuid, r]));
  const modelAccounts: RetirementModelAccount[] = [];
  const accountsMeta: RetirementModelAnswer['accounts'] = [];
  const readingOf = (account: (typeof accounts)[number]) => accountReading(account, balances);
  // At most RETIREMENT_LIMITS.plan_accounts included (stored before the limit, or a ledger whose
  // accounts are included by default): ranked by keptAccountIds (those the plan chose first, then the
  // largest balances); the rest left out, said, and marked.
  const defaultIncludedOf = (account: (typeof accounts)[number]) => defaultAccountIncluded({ ...account, tax_treatment: account.tax_treatment as TaxTreatment | null });
  const candidates = accounts.filter((account) => {
    const row = accountRowOf.get(account.uuid);
    return readingOf(account).inModel && (row ? row.included : defaultIncludedOf(account));
  });
  const trimmed = new Set<number>();
  if (candidates.length > RETIREMENT_LIMITS.plan_accounts) {
    const kept = keptAccountIds(
      candidates.map((account) => {
        const row = accountRowOf.get(account.uuid);
        const chose = row !== undefined && row.included && (!defaultIncludedOf(account) || (row.source === 'scenario' && row.overridden_fields.includes('included')));
        return { id: account.id, explicit: chose, balanceCents: readingOf(account).balanceCents ?? 0 };
      }),
    );
    const over = candidates.filter((account) => !kept.has(account.id));
    for (const account of over) trimmed.add(account.id);
    const names = over.map((a) => a.name);
    warnings.push({
      code: 'PLAN_ACCOUNT_LIMIT',
      account_uuid: null,
      message: `This plan includes ${candidates.length} accounts, more than the ${RETIREMENT_LIMITS.plan_accounts} a plan may, so it leaves out ${over.length}: ${names.slice(0, 10).join(', ')}${names.length > 10 ? `, and ${names.length - 10} more (see Accounts)` : ''}. Those the plan’s settings choose to include are kept first, then the largest balances. Leave out the accounts the plan doesn’t need on the Accounts tab.`,
    });
  }
  for (const account of accounts) {
    const row = accountRowOf.get(account.uuid);
    const stored = account.tax_treatment as TaxTreatment | null;
    const suggested = suggestedTaxTreatment(account);
    const { treatment, outOfRange, balanceCents, mixed, taxSplit, inModel } = readingOf(account);
    const leftOutForLimit = trimmed.has(account.id);
    const held = holdings.get(account.id);
    // The account's mix as read off a statement, unless it asks for the holdings' look-through (and has priced holdings).
    const mixPercent = storedMix(account.asset_mix);
    const lookThroughUnavailable = account.use_look_through && !held;
    let allocation: RetirementAllocation;
    let allocationSource: RetirementAllocationSource;
    let allocationAsOf: string | null;
    if (account.use_look_through && held) {
      allocation = held.allocation;
      allocationSource = 'look_through';
      allocationAsOf = held.asOf;
    } else if (mixPercent) {
      allocation = { stock: mixPercent.stock / 100, bond: mixPercent.bond / 100, cash: mixPercent.cash / 100 };
      allocationSource = 'account';
      allocationAsOf = account.asset_mix_as_of;
    } else {
      allocation = treatment === taxTreatment.enum.cash ? ALL_CASH : SIXTY_FORTY;
      allocationSource = 'default';
      allocationAsOf = null;
    }
    if (outOfRange) {
      warnings.push({ code: 'BALANCE_UNAVAILABLE', account_uuid: account.uuid, message: `The balance of ${account.name} is larger than a plan can read, so the plan leaves it out. Check its transactions.` });
    } else if (balanceCents === null) {
      warnings.push({ code: 'BALANCE_UNAVAILABLE', account_uuid: account.uuid, message: `The balance of ${account.name} couldn't be computed, so the plan leaves it out.` });
    } else if (mixed && taxSplit === null) {
      warnings.push({ code: 'TAX_SPLIT_INVALID', account_uuid: account.uuid, message: `The tax split of ${account.name} doesn't add up, so the plan leaves it out. Edit the account's split.` });
    }
    const included = (row ? row.included : defaultAccountIncluded({ ...account, tax_treatment: stored })) && !leftOutForLimit;
    if (inModel && included && allocationSource === 'default' && treatment !== taxTreatment.enum.cash) {
      warnings.push({
        code: 'ASSET_MIX_MISSING',
        account_uuid: account.uuid,
        message: lookThroughUnavailable
          ? `${account.name} is set to use its holdings' look-through but has no priced holdings, and has no mix of its own, so the plan assumes 60% stock and 40% bonds. Set its mix from a statement.`
          : `${account.name} has no mix of its own, so the plan assumes 60% stock and 40% bonds. Set its mix from a statement.`,
      });
    }
    if (inModel && balanceCents !== null) {
      modelAccounts.push({
        uuid: account.uuid,
        name: account.name,
        balance_cents: balanceCents,
        tax_treatment: treatment as ModelAccountTreatment,
        owner_person_uuid: uuidOfPerson(account.owner_person_id),
        included,
        annual_contribution_cents: row ? numericToCents(row.annual_contribution) : 0,
        annual_employer_contribution_cents: row ? numericToCents(row.annual_employer_contribution) : 0,
        allocation,
        fee_percent: held?.feePercent ?? 0,
        expected_return_percent: row && row.expected_return_percent !== null ? Number(row.expected_return_percent) : null,
        tax_split: taxSplit,
        tax_split_as_of: mixed ? account.tax_split_as_of : null,
        contribution_split: mixed && row ? readSplit(row.contribution_split) : null,
        employer_contribution_treatment: (row?.employer_contribution_treatment ?? employerContributionTreatment.enum.traditional) as EmployerContributionTreatment,
        gains_fraction: gainsFraction(treatment, taxSplit, held, balanceCents),
        // Which IRS limit a traditional or Roth account's contributions are capped at: an IRA's, or a workplace plan's.
        contribution_limit: contributionLimitOfSubtype(account.subtype),
      });
    }
    accountsMeta.push({
      account_uuid: account.uuid,
      name: account.name,
      account_type: account.account_type,
      subtype: account.subtype,
      source: row?.source ?? 'default',
      in_model: inModel,
      left_out_for_limit: leftOutForLimit,
      balance_cents: balanceCents,
      balance_unavailable: balanceCents === null,
      tax_treatment: stored,
      suggested_tax_treatment: suggested,
      owner_person_uuid: uuidOfPerson(account.owner_person_id),
      allocation_source: allocationSource,
      allocation_as_of: allocationAsOf,
      // The holdings' prices date their value and the fee, whichever the mix's source.
      prices_as_of: held?.pricesAsOf ?? null,
      holdings_value_cents: held?.valueCents ?? 0,
      has_holdings: held !== undefined,
      asset_mix: mixPercent,
      asset_mix_as_of: account.asset_mix_as_of,
      use_look_through: account.use_look_through,
      look_through_unavailable: lookThroughUnavailable,
      settings: row ? apiRow<typeof row, NonNullable<AccountMeta['settings']>>(row) : null,
    });
  }

  // Spending: Expense items; Income items are hints for the salary figure.
  const baselines = await baselinesOf(budgetItems, today);
  const spendingRowOf = new Map(merged.spending.map((r) => [r.budget_item_uuid, r]));
  const modelSpending: RetirementModel['spending'] = [];
  const spendingMeta: RetirementModelAnswer['spending'] = [];
  const incomeItems: RetirementModelAnswer['income_items'] = [];
  for (const item of budgetItems) {
    const baseline = baselines.get(item.id) ?? { actualCents: 0, months: 0, source: 'planned' as const, plannedCents: 0 };
    if (item.expense_type === budgetExpenseType.enum.Income) {
      incomeItems.push({ budget_item_uuid: item.uuid, name: item.name, actual_monthly_cents: baseline.actualCents, history_months: baseline.months, planned_monthly_cents: baseline.plannedCents });
      continue;
    }
    const row = spendingRowOf.get(item.uuid);
    const fallback = defaultSpendingFate({ category_name: item.category_name });
    const basis = (row?.amount_basis ?? fallback.amount_basis) as SpendingAmountBasis;
    const monthly =
      basis === spendingAmountBasis.enum.custom
        ? numericToCents(row?.custom_monthly_amount ?? null)
        : basis === spendingAmountBasis.enum.planned
          ? baseline.plannedCents
          : baseline.actualCents;
    modelSpending.push({
      budget_item_uuid: item.uuid,
      name: item.name,
      monthly_cents: monthly,
      essential: item.priority === budgetPriority.enum.Essential,
      fate: (row?.fate ?? fallback.fate) as SpendingFate,
      change_percent: row && row.change_percent !== null ? Number(row.change_percent) : null,
      milestone: row ? milestoneOf(row.milestone_kind, uuidOfPerson(row.milestone_person_id), row.milestone_age_years, row.milestone_date) : null,
      inflation_class: (row?.inflation_class ?? fallback.inflation_class) as InflationClass,
      follows_curve: row?.follows_curve ?? fallback.follows_curve,
    });
    spendingMeta.push({
      budget_item_uuid: item.uuid,
      name: item.name,
      category_name: item.category_name,
      priority: item.priority,
      source: row?.source ?? 'default',
      actual_monthly_cents: baseline.actualCents,
      actual_source: baseline.source,
      history_months: baseline.months,
      planned_monthly_cents: baseline.plannedCents,
      row: row ? apiRow<typeof row, NonNullable<SpendingMeta['row']>>(row) : null,
    });
  }

  // Cash flows, as merged; the base flows a scenario removes, for its "Use base". A scenario's
  // change the base has since moved under (its start past the change's end, say) doesn't fit
  // together: it is left out, with a warning, until it is edited or given back to the base.
  const leftOut = new Map<string, { flow: RetirementModel['cash_flows'][number]; problem: string }>();
  for (const f of merged.cash_flows) {
    const problem = cashFlowProblem(f);
    if (!problem) continue;
    leftOut.set(f.uuid, { flow: cashFlowOf(f, uuidOfPerson), problem: problem.message });
    warnings.push({
      code: 'CASH_FLOW_INVALID',
      account_uuid: null,
      cash_flow_uuid: f.uuid,
      message: `${f.name} is left out of the projection: this scenario’s change of it no longer fits the base plan’s flow (${problem.message}) Edit it in this scenario, or use the base plan’s.`,
    });
  }
  const modelFlows = merged.cash_flows.filter((f) => !leftOut.has(f.uuid)).map((f) => cashFlowOf(f, uuidOfPerson));
  const removed = scenario
    ? rowsOf(flowRows, scenario.id)
        .filter((f) => f.excluded && f.overrides_cash_flow_uuid !== null)
        .map((f) => ({ base_cash_flow_uuid: f.overrides_cash_flow_uuid as string, exclusion_uuid: f.uuid }))
    : [];

  const model: RetirementModel = {
    start_date: today,
    people: modelPeople,
    accounts: modelAccounts,
    spending: modelSpending,
    cash_flows: modelFlows,
    settings,
  };
  // What the model itself may not mean: a death age already passed, a pension that stops at a death,
  // a surplus with nowhere to go. Those run the projection once: not for a plan past the limits,
  // which the projection route refuses (a birth date stored before they were checked).
  const horizon = planHorizonYears(model);
  const inPlan = model.people.filter((p) => p.in_plan).length;
  if (horizon > RETIREMENT_LIMITS.horizon_years || inPlan > RETIREMENT_LIMITS.plan_people) {
    warnings.push({
      code: 'PLAN_TOO_LARGE',
      account_uuid: null,
      message:
        horizon > RETIREMENT_LIMITS.horizon_years
          ? `This plan would run ${horizon} years, more than the ${RETIREMENT_LIMITS.horizon_years} a plan may, so it can’t be projected. Check the birth dates and planning ages of its people.`
          : `This plan models ${inPlan} people, more than the ${RETIREMENT_LIMITS.plan_people} a plan may, so it can’t be projected. Take someone out of it.`,
    });
  } else if (modelWarnings) {
    warnings.push(...retirementModelWarnings(model));
  }
  return {
    plan: { uuid: plan.uuid, name: plan.name, is_scenario: scenario !== null, base_plan_uuid: base.uuid },
    model,
    people: peopleMeta,
    accounts: accountsMeta,
    spending: spendingMeta,
    income_items: incomeItems,
    cash_flows: merged.cash_flows.map((f) => {
      const left = leftOut.get(f.uuid);
      return {
        uuid: f.uuid,
        source: f.source,
        overrides_cash_flow_uuid: f.overrides_cash_flow_uuid,
        overridden_fields: f.overrides_cash_flow_uuid !== null ? f.overridden_fields : [],
        ...(left ? { left_out: left } : {}),
      };
    }),
    removed_cash_flows: removed,
    warnings,
  };
}

/** A merged row as the API sends it: without the merge's `source` or its numeric keys (rowAnswer), its instants as ISO text. */
function apiRow<T extends { source: string; created_at: Date; updated_at: Date }, Out>(row: T): Out {
  const { source: _source, created_at, updated_at, ...rest } = row;
  return { ...rowAnswer(rest), created_at: created_at.toISOString(), updated_at: updated_at.toISOString() } as Out;
}

/** A stored milestone (kind, person, age, date) as the model's. */
function milestoneOf(kind: string | null, personUuid: string | null, ageYears: number | null, date: string | null): RetirementMilestone | null {
  if (kind === milestoneKind.enum.retirement) return { kind: 'retirement', person_uuid: personUuid };
  if (kind === milestoneKind.enum.person_age && personUuid !== null && ageYears !== null) return { kind: 'person_age', person_uuid: personUuid, age_years: ageYears };
  if (kind === milestoneKind.enum.date && date !== null) return { kind: 'date', date };
  return null;
}

function cashFlowOf(f: CashFlowRow, uuidOfPerson: (id: number | null) => string | null): RetirementModel['cash_flows'][number] {
  const start: CashFlowStart =
    f.start_kind === cashFlowStartKind.enum.now
      ? { kind: 'now' }
      : (milestoneOf(f.start_kind, uuidOfPerson(f.start_person_id), f.start_age_years, f.start_date) ?? { kind: 'now' });
  const oneTime = f.frequency === cashFlowFrequency.enum.once && f.every_n_years === null;
  const end: CashFlowEnd | null = oneTime
    ? null
    : f.end_kind === cashFlowEndKind.enum.never
      ? { kind: 'never' }
      : (milestoneOf(f.end_kind, uuidOfPerson(f.end_person_id), f.end_age_years, f.end_date) ?? { kind: 'never' });
  return {
    uuid: f.uuid,
    name: f.name,
    direction: f.direction as CashFlowDirection,
    kind: f.kind as CashFlowKind,
    amount_cents: numericToCents(f.amount),
    frequency: f.frequency as CashFlowFrequency,
    every_n_years: f.every_n_years,
    start,
    end,
    inflation_class: f.inflation_class as InflationClass,
    cola_percent: f.cola_percent === null ? null : Number(f.cola_percent),
    essential: f.essential,
    owner_person_uuid: uuidOfPerson(f.owner_person_id),
    taxable: f.taxable,
    survivor_percent: f.survivor_percent === null ? null : Number(f.survivor_percent),
  };
}
