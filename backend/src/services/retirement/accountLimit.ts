import { RETIREMENT_LIMITS, assetType } from '@nuggets/shared';
import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { accountBalanceService } from '../AccountBalanceService.js';
import { planAccountInclusion, type InclusionAccount, type InclusionRow, type PlanAccountInclusion } from './accountReading.js';
import { accountsPushedOut } from './RetirementError.js';

/**
 * The 40-account limit's guard (RETIREMENT_LIMITS.plan_accounts). The model never includes more
 * than the limit: past it, it keeps the plan's choices, then the largest balances
 * (planAccountInclusion), and leaves out the rest with a warning. A write that can include an
 * account (a plan's row that includes one, a reset of a row, a change of an account's facts that
 * makes it one the model can have or includes it by default) must not push out an account the
 * model keeps now: the guard works out each plan's inclusion before the write and after it, in the
 * request's transaction, and refuses (409 PLAN_ACCOUNT_LIMIT, naming them) when an account kept
 * before is still included after but no longer kept. The refusal rolls the write back.
 *
 * Which plans: a base plan's row, the base alone (a scenario past the limit is trimmed with the
 * warning, as before); a scenario's row, that scenario; an account's facts, every plan.
 *
 * The account written may be turned back on: an account a plan's row turns off, at the limit, lets
 * another in; turning it on again pushes that one out, which is not refused. So the accounts kept
 * before are protected only when they are kept too with the written row's own `included` choice
 * taken away (a base row following the account's default, a scenario's row the base's): an account
 * kept only because this row left the written one out is not protected. The written account itself
 * is protected while it was kept before (a reset that would leave it out is refused), and a write
 * that asks to include it (`including`) is refused when the limit would still leave it out, rather
 * than answer a "yes" the model doesn't keep.
 *
 * Two guarded writes at once (an account's facts and a plan's row, say) would each read the plans
 * before the other's write and both pass, together pushing a kept account out: every guarded write
 * takes {@link lockAccountLimit} first, so the second reads the first's write.
 *
 * Creating an account is not guarded: refusing to add an account over a retirement plan would be
 * hostile. A new account the default includes can take a plan past the limit; the model then
 * trims it as ever and says so (the PLAN_ACCOUNT_LIMIT warning, naming what it leaves out).
 */

/** pg_advisory_xact_lock's class for a ledger's retirement plans' account limit ('RPAL'). */
const ACCOUNT_LIMIT_LOCK_CLASS = 0x5250414c;

/**
 * The ledger's lock on its plans' account limit, held to the end of the transaction. Every write
 * the limit guards takes it before it reads what the limit counts, and before it locks an account's
 * row (a plan's row takes the account's FOR KEY SHARE, an account's facts FOR UPDATE: the lock
 * always comes first, so neither waits on the other in a cycle). Taking it again is a no-op. A wait
 * past the lock timeout is the 409 RECORD_BUSY every lock conflict answers.
 */
export async function lockAccountLimit(): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(${ACCOUNT_LIMIT_LOCK_CLASS}::int, current_tenant_id())`.execute(getDb());
}

/** A plan the guard checks: a base plan (parent null) or a scenario. */
export interface LimitPlan {
  id: number;
  parent_plan_id: number | null;
  name: string;
}

/**
 * The row a write is of, whose own `included` choice the protection leaves out. `including`: the
 * write asks to include the account (included: true), so it is refused too when the account would
 * still be left out by the limit (a "yes" that changes nothing would only mislead).
 */
export interface WrittenRow {
  planId: number;
  accountId: number;
  including?: boolean;
}

interface Snapshot {
  accounts: (InclusionAccount & { name: string; uuid: string })[];
  rows: (InclusionRow & { plan_id: number })[];
}

async function snapshot(plans: readonly LimitPlan[]): Promise<Snapshot> {
  const accounts = await getDb()
    .selectFrom('accounts')
    .select(['id', 'uuid', 'name', 'type', 'account_type', 'subtype', 'tax_treatment', 'tax_split', 'close_account', 'hide_account'])
    .where((eb) => eb.or([eb('type', 'is', null), eb('type', '!=', assetType.enum.Liability)]))
    .orderBy('id')
    .execute();
  const planIds = [...new Set(plans.flatMap((p) => (p.parent_plan_id === null ? [p.id] : [p.id, p.parent_plan_id])))];
  const rows = await getDb()
    .selectFrom('retirement_account_settings')
    .select(['plan_id', 'account_id', 'included', 'included_chosen', 'overridden_fields'])
    .where('plan_id', 'in', planIds)
    .execute();
  return { accounts, rows };
}

/** A plan's inclusion in a snapshot; `reset`, with the written row's own `included` choice taken away. */
function inclusionOf(state: Snapshot, balances: Map<number, number> | null, plan: LimitPlan, reset: WrittenRow | null = null): PlanAccountInclusion {
  const baseId = plan.parent_plan_id ?? plan.id;
  const withoutChoice = (row: Snapshot['rows'][number]): InclusionRow => {
    if (!reset || row.plan_id !== reset.planId || row.account_id !== reset.accountId) return row;
    return { ...row, included_chosen: false, overridden_fields: row.overridden_fields.filter((f) => f !== 'included') };
  };
  const baseRows = state.rows.filter((r) => r.plan_id === baseId).map(withoutChoice);
  const scenarioRows = plan.parent_plan_id === null ? null : state.rows.filter((r) => r.plan_id === plan.id).map(withoutChoice);
  return planAccountInclusion(state.accounts, balances, baseRows, scenarioRows);
}

/**
 * The base plan and the accounts its model includes: the model's own inclusion
 * (planAccountInclusion, past the limit only those it keeps), over the accounts and balances it
 * reads. The account page's "In the retirement plan" and Investments' Overview read it, so they say
 * what the plan does. Null without a base plan.
 */
export async function basePlanInclusion(): Promise<{ plan: { id: number; uuid: string; name: string }; kept: Set<number> } | null> {
  const plan = await getDb().selectFrom('retirement_plans').select(['id', 'uuid', 'name', 'parent_plan_id']).where('parent_plan_id', 'is', null).executeTakeFirst();
  if (!plan) return null;
  const state = await snapshot([plan]);
  const balances = await accountBalanceService.tryGetBalances(state.accounts.map((a) => a.id));
  return { plan: { id: plan.id, uuid: plan.uuid, name: plan.name }, kept: inclusionOf(state, balances, plan).kept };
}

/** Every plan of the ledger: the base and its scenarios. */
export async function allPlans(): Promise<LimitPlan[]> {
  return getDb().selectFrom('retirement_plans').select(['id', 'parent_plan_id', 'name']).orderBy('parent_plan_id', (ob) => ob.nullsFirst()).orderBy('id').execute();
}

/**
 * Run `write` (in the request's transaction), then refuse it when it pushes an account the model
 * kept out of one of `plans` (see above). `written` names the plan row the write is of, if any.
 * Its answer is the write's.
 */
export async function guardAccountLimit<T>(plans: readonly LimitPlan[], written: WrittenRow | null, write: () => Promise<T>): Promise<T> {
  if (plans.length === 0) return write();
  await lockAccountLimit();
  const before = await snapshot(plans);
  // Balances don't move by a plan's write or an account's facts: read once.
  const balances = await accountBalanceService.tryGetBalances(before.accounts.map((a) => a.id));
  const result = await write();
  const after = await snapshot(plans);
  const limit = RETIREMENT_LIMITS.plan_accounts;
  for (const plan of plans) {
    const now = inclusionOf(after, balances, plan);
    // Within the limit the model keeps everything it includes: no one is pushed out.
    if (now.included.size <= limit) continue;
    const was = inclusionOf(before, balances, plan);
    const reset = written !== null && written.planId === plan.id ? inclusionOf(before, balances, plan, written) : null;
    const pushed = [...was.kept].filter((id) => {
      const protectedId = reset === null || reset.kept.has(id) || id === written?.accountId;
      return protectedId && now.included.has(id) && !now.kept.has(id);
    });
    if (reset !== null && written?.including === true && now.included.has(written.accountId) && !now.kept.has(written.accountId) && !pushed.includes(written.accountId)) {
      pushed.push(written.accountId);
    }
    if (pushed.length > 0) {
      const named = after.accounts.filter((a) => pushed.includes(a.id));
      throw accountsPushedOut(
        named.map((a) => ({ uuid: a.uuid, name: a.name })),
        { name: plan.name, isScenario: plan.parent_plan_id !== null, ofFacts: written === null },
        limit,
      );
    }
  }
  return result;
}
