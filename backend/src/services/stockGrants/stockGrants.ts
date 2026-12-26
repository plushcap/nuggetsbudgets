import { isDeepStrictEqual } from 'node:util';
import { sql } from 'kysely';
import {
  STOCK_VEST_FLAT_WITHHOLDING,
  type StockGrant,
  type StockGrantBody,
  type StockGrantDetail,
  type StockGrantList,
  type StockPrice,
  type StockVest,
  type StockVestDetail,
  type StockVestStatus,
  type StockVestUpdateBody,
  type StockWithholding,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { appTimezone, appToday } from '../../utils/appDate.js';
import { refuseIfBusy } from '../../utils/apiError.js';
import { addDays } from '../../utils/calendarDate.js';
import { PER_SHARE, SHARES, assertFits, divRound, numericUnits, perShareText, requestUnits, shareText, shareValueToCents, unitsToNumber } from '../../utils/decimal.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { violates } from '../../utils/errors.js';
import { createLogger } from '../../utils/logger.js';
import { listDocuments, type DocumentRecord } from '../attachments/documents.js';
import { employerIdByUuid } from '../paychecks/employers.js';
import {
  grantNumberTaken,
  invalidReference,
  linkOfAnother,
  StockGrantError,
  stockGrantNotFound,
  stockVestNotFound,
  vestForfeited,
  vestNotDue,
  vestRecorded,
  vestsExceedGrant,
  withheldExceedsVest,
} from './StockGrantError.js';
import { stockPricesOf } from './stockPrices.js';

const logger = createLogger({ service: 'StockGrantService' });

/**
 * A ledger's stock grants (/api/stock-grants) and their vests (/api/stock-vests): what an employer
 * granted a household person, and the days it vests. Shared household data: any member reads and
 * writes them, on the request's tenant transaction (getDb(), RLS). Nothing here is a balance or a
 * holding: shares not vested aren't the household's, and a vested one's shares are counted by the
 * investment event that brought them in, which a vest links to.
 *
 * Whether a vest is upcoming, vested or forfeited is worked out from its day, never stored
 * ({@link statusOf}). A write locks its grant's row first, then checks the grant as it will stand
 * and writes it.
 */

/** Who writes, for the audit columns. */
export interface StockGrantActor {
  userId: number;
}

/** stock_grants_number_key: a person's grant number from an employer, once. */
const GRANT_NUMBER_KEY = 'stock_grants_number_key';

/** The vests with a figure of what was withheld that the estimate for the next one reads, the latest first. */
const WITHHOLDING_VESTS = 6;

/** How far from a vest's day a paycheck or an investment event is offered as its own. */
const NEARBY_DAYS = 21;

/** The events that bring shares into an account. */
const SHARES_IN_EVENTS = ['buy', 'transfer_in', 'historical_import', 'manual_adjustment'];

export const STOCK_GRANT_DOCUMENTS: DocumentRecord = { kind: 'stock_grant', notFound: stockGrantNotFound, noun: 'Stock grant', logKey: 'stockGrantId' };
export const STOCK_VEST_DOCUMENTS: DocumentRecord = { kind: 'stock_vest', notFound: stockVestNotFound, noun: 'Stock vest', logKey: 'stockVestId' };

function statusOf(vest: { vest_date: string; forfeited_on: string | null }, today: string): StockVestStatus {
  if (vest.forfeited_on !== null) return 'forfeited';
  return vest.vest_date <= today ? 'vested' : 'upcoming';
}

const shares = (value: string): bigint => numericUnits(value, SHARES.scale);
const shareNumber = (units: bigint): number => unitsToNumber(units, SHARES.scale);
const nullableNumber = (value: string | null): number | null => (value === null ? null : Number(value));

/** `units` shares at `price`, in dollars. */
const valueAt = (units: bigint, price: string | number): number => centsToNumber(Number(shareValueToCents(units * numericUnits(price, PER_SHARE.scale))));

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

interface GrantRow {
  id: number;
  uuid: string;
  person_id: number;
  person_uuid: string;
  person_name: string;
  employer_id: number;
  employer_uuid: string;
  employer_name: string;
  security_id: number;
  security_uuid: string;
  ticker: string;
  security_name: string;
  grant_date: string;
  grant_number: string | null;
  shares: string;
  notes: string | null;
  created_at: Date;
  updated_at: Date;
  attachment_count: number;
}

interface VestRow {
  id: number;
  uuid: string;
  grant_id: number;
  vest_date: string;
  shares: string;
  price_per_share: string | null;
  shares_withheld: string | null;
  forfeited_on: string | null;
  paycheck_uuid: string | null;
  pay_date: string | null;
  event_uuid: string | null;
  event_date: string | null;
  event_shares: string | null;
  event_account_uuid: string | null;
  event_account_name: string | null;
  attachment_count: number;
}

async function grantRows(uuid: string | null): Promise<GrantRow[]> {
  const { rows } = await sql<GrantRow>`
    SELECT g.id, g.uuid, g.person_id, hp.uuid AS person_uuid, hp.name AS person_name, g.employer_id, e.uuid AS employer_uuid, e.name AS employer_name,
           g.security_id, s.uuid AS security_uuid, s.ticker, s.name AS security_name, g.grant_date, g.grant_number, g.shares, g.notes, g.created_at, g.updated_at,
           (SELECT count(*)::int FROM attachment_links l WHERE l.stock_grant_id = g.id) AS attachment_count
      FROM stock_grants g
      JOIN household_people hp ON hp.id = g.person_id
      JOIN employers e ON e.id = g.employer_id
      JOIN securities s ON s.id = g.security_id
     WHERE ${uuid}::uuid IS NULL OR g.uuid = ${uuid}::uuid
     ORDER BY g.grant_date DESC, g.id DESC
  `.execute(getDb());
  return rows;
}

async function vestRows(grantIds: readonly number[]): Promise<Map<number, VestRow[]>> {
  const byGrant = new Map<number, VestRow[]>();
  if (grantIds.length === 0) return byGrant;
  const { rows } = await sql<VestRow>`
    SELECT v.id, v.uuid, v.grant_id, v.vest_date, v.shares, v.price_per_share, v.shares_withheld, v.forfeited_on,
           p.uuid AS paycheck_uuid, p.pay_date, h.uuid AS event_uuid, h.event_date, h.shares AS event_shares, a.uuid AS event_account_uuid, a.name AS event_account_name,
           (SELECT count(*)::int FROM attachment_links l WHERE l.stock_vest_id = v.id) AS attachment_count
      FROM stock_vests v
      LEFT JOIN paychecks p ON p.id = v.paycheck_id
      LEFT JOIN holding_events h ON h.id = v.holding_event_id
      LEFT JOIN accounts a ON a.id = h.account_id
     WHERE v.grant_id = ANY(${[...grantIds]}::int[])
     ORDER BY v.vest_date, v.id
  `.execute(getDb());
  for (const row of rows) byGrant.set(row.grant_id, [...(byGrant.get(row.grant_id) ?? []), row]);
  return byGrant;
}

const jobKey = (personId: number, employerId: number) => `${personId}:${employerId}`;

/**
 * The share of a vest each person's employer withholds, by {@link jobKey}: over their last
 * WITHHOLDING_VESTS vests there that say (each grant's vests of the same day and before today), one
 * query for them all. One with none isn't in it.
 */
async function pastWithholding(): Promise<Map<string, number>> {
  const { rows } = await sql<{ person_id: number; employer_id: number; rate: string }>`
    SELECT person_id, employer_id, sum(shares_withheld) / sum(shares) AS rate
      FROM (SELECT g.person_id, g.employer_id, v.shares, v.shares_withheld,
                   row_number() OVER (PARTITION BY g.person_id, g.employer_id ORDER BY v.vest_date DESC, v.id DESC) AS place
              FROM stock_vests v JOIN stock_grants g ON g.id = v.grant_id
             WHERE v.shares_withheld IS NOT NULL) latest
     WHERE place <= ${WITHHOLDING_VESTS}
     GROUP BY person_id, employer_id
  `.execute(getDb());
  return new Map(rows.map((row) => [jobKey(row.person_id, row.employer_id), Number(row.rate)]));
}

const rounded = (rate: number): number => Math.round(rate * 1e6) / 1e6;

interface Context {
  today: string;
  prices: Map<number, StockPrice>;
  withholding: Map<string, number>;
}

function withholdingOf(grant: GrantRow, past: Context['withholding']): StockWithholding {
  const rate = past.get(jobKey(grant.person_id, grant.employer_id));
  return { person_uuid: grant.person_uuid, employer_uuid: grant.employer_uuid, rate: rounded(rate ?? STOCK_VEST_FLAT_WITHHOLDING), from_past_vests: rate !== undefined };
}

function vestAnswer(row: VestRow, price: StockPrice | undefined, withheldRate: number, today: string): StockVest {
  const status = statusOf(row, today);
  const count = shares(row.shares);
  let value: number | null = null;
  let after: number | null = null;
  if (status === 'upcoming' && price !== undefined) {
    value = valueAt(count, price.latest);
    after = Math.round(value * (1 - withheldRate) * 100) / 100;
  } else if (status === 'vested' && row.price_per_share !== null) {
    value = valueAt(count, row.price_per_share);
    if (row.shares_withheld !== null) after = valueAt(count - shares(row.shares_withheld), row.price_per_share);
  }
  return {
    uuid: row.uuid,
    vest_date: row.vest_date,
    shares: Number(row.shares),
    status,
    price_per_share: nullableNumber(row.price_per_share),
    shares_withheld: nullableNumber(row.shares_withheld),
    forfeited_on: row.forfeited_on,
    value,
    value_after_withholding: after,
    paycheck: row.paycheck_uuid !== null && row.pay_date !== null ? { uuid: row.paycheck_uuid, pay_date: row.pay_date } : null,
    holding_event:
      row.event_uuid !== null && row.event_date !== null && row.event_account_uuid !== null
        ? { uuid: row.event_uuid, event_date: row.event_date, shares: nullableNumber(row.event_shares), account: { uuid: row.event_account_uuid, name: row.event_account_name ?? '' } }
        : null,
    attachment_count: row.attachment_count,
  };
}

const grantHead = (row: GrantRow) => ({
  uuid: row.uuid,
  person: { uuid: row.person_uuid, name: row.person_name },
  employer: { uuid: row.employer_uuid, name: row.employer_name },
  security: { uuid: row.security_uuid, ticker: row.ticker, name: row.security_name },
  grant_date: row.grant_date,
  grant_number: row.grant_number,
  shares: Number(row.shares),
});

function grantAnswer(row: GrantRow, vests: readonly VestRow[], context: Context): StockGrant {
  const sums: Record<StockVestStatus, bigint> = { vested: 0n, upcoming: 0n, forfeited: 0n };
  for (const vest of vests) sums[statusOf(vest, context.today)] += shares(vest.shares);
  const price = context.prices.get(row.security_id);
  const { rate } = withholdingOf(row, context.withholding);
  return {
    ...grantHead(row),
    vested_shares: shareNumber(sums.vested),
    upcoming_shares: shareNumber(sums.upcoming),
    forfeited_shares: shareNumber(sums.forfeited),
    unscheduled_shares: shareNumber(shares(row.shares) - sums.vested - sums.upcoming - sums.forfeited),
    notes: row.notes,
    attachment_count: row.attachment_count,
    vests: vests.map((vest) => vestAnswer(vest, price, rate, context.today)),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

async function contextFor(grants: readonly GrantRow[]): Promise<Context> {
  const today = await appToday();
  return { today, prices: await stockPricesOf([...new Set(grants.map((grant) => grant.security_id))], today), withholding: await pastWithholding() };
}

/** GET /api/stock-grants: every grant with its vests, the newest first, and what the estimates read. */
export async function listStockGrants(): Promise<StockGrantList> {
  const rows = await grantRows(null);
  const vests = await vestRows(rows.map((row) => row.id));
  const context = await contextFor(rows);
  const jobs = new Map(rows.map((row) => [jobKey(row.person_id, row.employer_id), row]));
  return {
    today: context.today,
    grants: rows.map((row) => grantAnswer(row, vests.get(row.id) ?? [], context)),
    prices: [...context.prices.values()].sort((a, b) => a.security.ticker.localeCompare(b.security.ticker)),
    withholding: [...jobs.values()].map((row) => withholdingOf(row, context.withholding)),
  };
}

/** GET /api/stock-grants/:uuid. */
export async function getStockGrant(uuid: string): Promise<StockGrantDetail> {
  const [row] = await grantRows(uuid);
  if (!row) throw stockGrantNotFound();
  const vests = await vestRows([row.id]);
  const context = await contextFor([row]);
  return {
    today: context.today,
    grant: { ...grantAnswer(row, vests.get(row.id) ?? [], context), attachments: await listDocuments(STOCK_GRANT_DOCUMENTS, row.id) },
    price: context.prices.get(row.security_id) ?? null,
    withholding: withholdingOf(row, context.withholding),
  };
}

/** GET /api/stock-vests/:uuid: the vest, its grant, and what near its day may be its paycheck and its shares' event. */
export async function getStockVest(uuid: string): Promise<StockVestDetail> {
  const found = await getDb().selectFrom('stock_vests as v').innerJoin('stock_grants as g', 'g.id', 'v.grant_id').select('g.uuid').where('v.uuid', '=', uuid).executeTakeFirst();
  if (!found) throw stockVestNotFound();
  const [grant] = await grantRows(found.uuid);
  if (!grant) throw stockVestNotFound();
  const vest = (await vestRows([grant.id])).get(grant.id)?.find((row) => row.uuid === uuid.toLowerCase());
  if (!vest) throw stockVestNotFound();
  const context = await contextFor([grant]);
  const from = addDays(vest.vest_date, -NEARBY_DAYS);
  const to = addDays(vest.vest_date, NEARBY_DAYS);
  const due = vest.vest_date <= context.today;
  const paychecks = !due
    ? []
    : await getDb()
        .selectFrom('paychecks')
        .select(['uuid', 'pay_date', 'gross_pay', 'net_pay'])
        .where('person_id', '=', grant.person_id)
        .where('employer_id', '=', grant.employer_id)
        .where('pay_date', '>=', from)
        .where('pay_date', '<=', to)
        .orderBy('pay_date')
        .orderBy('id')
        .execute();
  const events = !due
    ? []
    : await getDb()
        .selectFrom('holding_events as h')
        .innerJoin('accounts as a', 'a.id', 'h.account_id')
        .select(['h.uuid', 'h.event_date', 'h.event_type', 'h.shares', 'a.uuid as account_uuid', 'a.name as account_name'])
        .where('h.security_id', '=', grant.security_id)
        .where('h.event_type', 'in', SHARES_IN_EVENTS)
        .where('h.event_date', '>=', from)
        .where('h.event_date', '<=', to)
        .orderBy('h.event_date')
        .orderBy('h.id')
        .execute();
  return {
    today: context.today,
    vest: {
      ...vestAnswer(vest, context.prices.get(grant.security_id), withholdingOf(grant, context.withholding).rate, context.today),
      attachments: await listDocuments(STOCK_VEST_DOCUMENTS, vest.id),
    },
    grant: grantHead(grant),
    nearby_paychecks: paychecks.map((row) => ({
      uuid: row.uuid,
      pay_date: row.pay_date,
      gross_pay: centsToNumber(numericToCents(row.gross_pay)),
      net_pay: centsToNumber(numericToCents(row.net_pay)),
    })),
    nearby_holding_events: events.map((row) => ({
      uuid: row.uuid,
      event_date: row.event_date,
      event_type: row.event_type,
      shares: nullableNumber(row.shares),
      account: { uuid: row.account_uuid, name: row.account_name },
    })),
  };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/** pg_advisory_xact_lock's class for a ledger's writes of grants ('STKG'). */
const GRANT_WRITES_LOCK_CLASS = 0x53544b47;

/** One write of the ledger's grants at a time, taken before any row: a write and a split take the same grants, stocks and people in different orders. */
async function lockGrantWrites(): Promise<void> {
  await refuseIfBusy(
    () => sql`SELECT pg_advisory_xact_lock(${GRANT_WRITES_LOCK_CLASS}::int, current_tenant_id())`.execute(getDb()),
    new StockGrantError(409, 'RECORD_BUSY', 'Another stock grant was being saved at the same time, so nothing was saved. Try again.'),
    { logger, message: 'Could not take the stock grants lock in time' },
  );
}

/** The columns of a grant a body names by uuid, each row locked FOR KEY SHARE until the grant is written. */
interface GrantOf {
  personId: number;
  employerId: number;
  securityId: number;
}

async function grantOf(body: StockGrantBody): Promise<GrantOf> {
  const person = await getDb().selectFrom('household_people').select('id').where('uuid', '=', body.person_uuid).forKeyShare().executeTakeFirst();
  if (!person) throw invalidReference('person_uuid', 'household person');
  const employerId = await employerIdByUuid(body.employer_uuid);
  if (employerId === undefined) throw invalidReference('employer_uuid', 'employer');
  const security = await getDb().selectFrom('securities').select('id').where('uuid', '=', body.security_uuid).forKeyShare().executeTakeFirst();
  if (!security) throw invalidReference('security_uuid', 'security');
  return { personId: person.id, employerId, securityId: security.id };
}

/** A vest's columns as they will stand. */
interface VestState {
  vest_date: string;
  shares: bigint;
  price: bigint | null;
  withheld: bigint | null;
  forfeited_on: string | null;
  paycheck_id: number | null;
  holding_event_id: number | null;
}

/** `state` with the facts a body sends: null takes one off, one left out stays. */
async function withFacts(state: VestState, facts: StockVestUpdateBody, at: string): Promise<VestState> {
  const next = { ...state };
  if (facts.price_per_share !== undefined) next.price = facts.price_per_share === null ? null : requestUnits(facts.price_per_share, `${at}price_per_share`, PER_SHARE);
  if (facts.shares_withheld !== undefined) next.withheld = facts.shares_withheld === null ? null : requestUnits(facts.shares_withheld, `${at}shares_withheld`, SHARES);
  if (facts.paycheck_uuid !== undefined) {
    next.paycheck_id = null;
    if (facts.paycheck_uuid !== null) {
      const paycheck = await getDb().selectFrom('paychecks').select('id').where('uuid', '=', facts.paycheck_uuid).forKeyShare().executeTakeFirst();
      if (!paycheck) throw invalidReference(`${at}paycheck_uuid`, 'paycheck');
      next.paycheck_id = paycheck.id;
    }
  }
  if (facts.holding_event_uuid !== undefined) {
    next.holding_event_id = null;
    if (facts.holding_event_uuid !== null) {
      const event = await getDb().selectFrom('holding_events').select('id').where('uuid', '=', facts.holding_event_uuid).forKeyShare().executeTakeFirst();
      if (!event) throw invalidReference(`${at}holding_event_uuid`, 'holding event');
      next.holding_event_id = event.id;
    }
  }
  return next;
}

/** Holds the paychecks and events a body names before the grant's vests: deleting one takes it, then the vests that name it. */
async function lockNamed(facts: readonly StockVestUpdateBody[]): Promise<void> {
  const paychecks = facts.flatMap((vest) => vest.paycheck_uuid ?? []);
  if (paychecks.length > 0) await getDb().selectFrom('paychecks').select('id').where('uuid', 'in', paychecks).orderBy('id').forKeyShare().execute();
  const events = facts.flatMap((vest) => vest.holding_event_uuid ?? []);
  if (events.length > 0) await getDb().selectFrom('holding_events').select('id').where('uuid', 'in', events).orderBy('id').forKeyShare().execute();
}

const isRecorded = (vest: VestState): boolean => vest.price !== null || vest.withheld !== null || vest.paycheck_id !== null || vest.holding_event_id !== null;

/** Refuses vests the tables or the household's day don't allow: recorded before they happened or though forfeited, more withheld than vested, or linked to another person's paycheck or another stock's event. */
async function checkVests(grant: GrantOf, vests: readonly VestState[], today: string): Promise<void> {
  for (const vest of vests) {
    if (vest.withheld !== null && vest.withheld > vest.shares) throw withheldExceedsVest(vest.vest_date);
    if (!isRecorded(vest)) continue;
    if (vest.forfeited_on !== null) throw vestForfeited(vest.vest_date);
    if (vest.vest_date > today) throw vestNotDue(vest.vest_date);
  }
  const paychecks = vests.flatMap((vest) => vest.paycheck_id ?? []);
  if (paychecks.length > 0) {
    const other = await getDb()
      .selectFrom('paychecks')
      .select('pay_date')
      .where('id', 'in', paychecks)
      .where((eb) => eb.or([eb('person_id', '!=', grant.personId), eb('employer_id', '!=', grant.employerId)]))
      .executeTakeFirst();
    if (other) throw linkOfAnother('paycheck_uuid', `The paycheck of ${other.pay_date} is another person’s, or from another employer, so it can’t be this grant’s vest.`);
  }
  const events = vests.flatMap((vest) => vest.holding_event_id ?? []);
  if (events.length > 0) {
    const other = await getDb()
      .selectFrom('holding_events')
      .select('event_date')
      .where('id', 'in', events)
      .where((eb) => eb.or([eb('security_id', 'is', null), eb('security_id', '!=', grant.securityId)]))
      .executeTakeFirst();
    if (other) throw linkOfAnother('holding_event_uuid', `The investment event of ${other.event_date} is of another security, so it can’t be this grant’s vest.`);
  }
}

const vestColumns = (vest: VestState) => ({
  vest_date: vest.vest_date,
  shares: shareText(vest.shares),
  price_per_share: vest.price === null ? null : perShareText(vest.price),
  shares_withheld: vest.withheld === null ? null : shareText(vest.withheld),
  forfeited_on: vest.forfeited_on,
  paycheck_id: vest.paycheck_id,
  holding_event_id: vest.holding_event_id,
});

interface StoredVest {
  id: number;
  uuid: string;
  state: VestState;
}

/** A grant's vests, locked to change them: deleting a paycheck or an event takes its link off a vest without the grant's lock. */
async function storedVests(grantId: number): Promise<StoredVest[]> {
  const rows = await getDb()
    .selectFrom('stock_vests')
    .select(['id', 'uuid', 'vest_date', 'shares', 'price_per_share', 'shares_withheld', 'forfeited_on', 'paycheck_id', 'holding_event_id'])
    .where('grant_id', '=', grantId)
    .orderBy('id')
    .forUpdate()
    .execute();
  return rows.map((row) => ({
    id: row.id,
    uuid: row.uuid,
    state: {
      vest_date: row.vest_date,
      shares: shares(row.shares),
      price: row.price_per_share === null ? null : numericUnits(row.price_per_share, PER_SHARE.scale),
      withheld: row.shares_withheld === null ? null : shares(row.shares_withheld),
      forfeited_on: row.forfeited_on,
      paycheck_id: row.paycheck_id,
      holding_event_id: row.holding_event_id,
    },
  }));
}

/** A vest as it will stand, with the one it was; a new one has none. */
interface PreparedVest {
  kept: StoredVest | null;
  state: VestState;
}

/** The person's last day at the employer (setLastDay), as the vests it forfeited there say it; null while none is. */
async function lastDayAt(grant: GrantOf): Promise<string | null> {
  const row = await getDb()
    .selectFrom('stock_vests as v')
    .innerJoin('stock_grants as g', 'g.id', 'v.grant_id')
    .where('g.person_id', '=', grant.personId)
    .where('g.employer_id', '=', grant.employerId)
    .select((eb) => eb.fn.max('v.forfeited_on').as('last_day'))
    .executeTakeFirst();
  return row?.last_day ?? null;
}

/** The vests a body names as they will stand: each kept one's row with what the body changes, each new one. */
async function prepareVests(body: StockGrantBody, stored: readonly StoredVest[], lastDay: string | null): Promise<PreparedVest[]> {
  const byUuid = new Map(stored.map((vest) => [vest.uuid, vest]));
  const prepared: PreparedVest[] = [];
  for (const [index, vest] of body.vests.entries()) {
    const at = `vests[${index}].`;
    // Taken out once named, so a uuid sent twice names no vest the second time.
    const kept = vest.uuid === undefined ? undefined : byUuid.get(vest.uuid.toLowerCase());
    if (vest.uuid !== undefined && !kept) throw invalidReference(`${at}uuid`, 'vest of this grant');
    if (kept) byUuid.delete(kept.uuid);
    const before: VestState = kept?.state ?? { vest_date: vest.vest_date, shares: 0n, price: null, withheld: null, forfeited_on: null, paycheck_id: null, holding_event_id: null };
    // By the last day at the job the grant is of now: one moved to that day or before did vest.
    const forfeited = lastDay !== null && lastDay < vest.vest_date ? lastDay : null;
    const state = { ...before, vest_date: vest.vest_date, shares: requestUnits(vest.shares, `${at}shares`, SHARES), forfeited_on: forfeited };
    prepared.push({ kept: kept ?? null, state: await withFacts(state, vest, at) });
  }
  return prepared;
}

/** The grant with this number other than `self`, if there is one. */
async function sameNumber(grant: GrantOf, number: string | null | undefined, self: number | null): Promise<string | undefined> {
  if (number == null) return undefined;
  const row = await getDb()
    .selectFrom('stock_grants')
    .select('uuid')
    .where('person_id', '=', grant.personId)
    .where('employer_id', '=', grant.employerId)
    .where('grant_number', '=', number)
    .$if(self !== null, (q) => q.where('id', '!=', self ?? 0))
    .executeTakeFirst();
  return row?.uuid;
}

/** The body checked against the grant's rows: what a create and an update both write. */
async function prepareGrant(body: StockGrantBody, self: { id: number; vests: readonly StoredVest[] } | null) {
  const grant = await grantOf(body);
  const taken = await sameNumber(grant, body.grant_number, self?.id ?? null);
  if (taken !== undefined) throw grantNumberTaken(taken);
  const granted = requestUnits(body.shares, 'shares', SHARES);
  const vests = await prepareVests(body, self?.vests ?? [], await lastDayAt(grant));
  if (vests.reduce((sum, vest) => sum + vest.state.shares, 0n) > granted) throw vestsExceedGrant();
  await checkVests(grant, vests.map((vest) => vest.state), await appToday());
  return {
    columns: {
      person_id: grant.personId,
      employer_id: grant.employerId,
      security_id: grant.securityId,
      grant_date: body.grant_date,
      grant_number: body.grant_number ?? null,
      shares: shareText(granted),
      notes: body.notes ?? null,
    },
    vests,
  };
}

/** Another request gave a grant this number since it was checked: the same 409, without that grant's uuid (the transaction is over). */
async function numberOnce<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (violates(err, 'unique', GRANT_NUMBER_KEY)) throw grantNumberTaken();
    throw err;
  }
}

/** POST /api/stock-grants. */
export async function createStockGrant(body: StockGrantBody, actor: StockGrantActor): Promise<StockGrantDetail> {
  await lockGrantWrites();
  const { columns, vests } = await prepareGrant(body, null);
  const grant = await numberOnce(() =>
    getDb()
      .insertInto('stock_grants')
      .values({ ...columns, created_by_user_id: actor.userId, updated_by_user_id: actor.userId })
      .returning(['id', 'uuid'])
      .executeTakeFirstOrThrow()
  );
  if (vests.length > 0) await getDb().insertInto('stock_vests').values(vests.map((vest) => ({ grant_id: grant.id, ...vestColumns(vest.state) }))).execute();
  logger.info({ stockGrantId: grant.id, vests: vests.length }, 'Stock grant created');
  return getStockGrant(grant.uuid);
}

/** The grant a uuid names, locked to change it, or 404. */
async function lockedGrant(uuid: string): Promise<{ id: number; person_id: number; employer_id: number; security_id: number }> {
  await lockGrantWrites();
  const row = await getDb().selectFrom('stock_grants').select(['id', 'person_id', 'employer_id', 'security_id']).where('uuid', '=', uuid).forUpdate().executeTakeFirst();
  if (!row) throw stockGrantNotFound();
  return row;
}

/**
 * PUT /api/stock-grants/:uuid: the grant and its vests as the body has them. A vest named by its
 * uuid keeps its row (its documents and links stay); one left out is deleted.
 */
export async function updateStockGrant(uuid: string, body: StockGrantBody, actor: StockGrantActor): Promise<StockGrantDetail> {
  const { id } = await lockedGrant(uuid);
  await lockNamed(body.vests);
  const { columns, vests } = await prepareGrant(body, { id, vests: await storedVests(id) });
  const kept = vests.flatMap((vest) => vest.kept?.id ?? []);
  await getDb()
    .deleteFrom('stock_vests')
    .where('grant_id', '=', id)
    .$if(kept.length > 0, (q) => q.where('id', 'not in', kept))
    .execute();
  await numberOnce(() => getDb().updateTable('stock_grants').set({ ...columns, updated_by_user_id: actor.userId }).where('id', '=', id).execute());
  // Two may swap days: the key on a grant's days is checked at COMMIT.
  for (const vest of vests) {
    if (vest.kept === null) await getDb().insertInto('stock_vests').values({ grant_id: id, ...vestColumns(vest.state) }).execute();
    else if (!isDeepStrictEqual(vest.state, vest.kept.state)) await getDb().updateTable('stock_vests').set(vestColumns(vest.state)).where('id', '=', vest.kept.id).execute();
  }
  logger.info({ stockGrantId: id, vests: vests.length }, 'Stock grant replaced');
  return getStockGrant(uuid);
}

/** DELETE /api/stock-grants/:uuid: the grant and its vests; their documents stay in the library. */
export async function deleteStockGrant(uuid: string): Promise<void> {
  const { id } = await lockedGrant(uuid);
  await getDb().deleteFrom('stock_grants').where('id', '=', id).execute();
  logger.info({ stockGrantId: id }, 'Stock grant deleted');
}

/** PATCH /api/stock-vests/:uuid: what happened when it vested. */
export async function updateStockVest(uuid: string, body: StockVestUpdateBody, actor: StockGrantActor): Promise<StockVestDetail> {
  const found = await getDb().selectFrom('stock_vests as v').innerJoin('stock_grants as g', 'g.id', 'v.grant_id').select('g.uuid').where('v.uuid', '=', uuid).executeTakeFirst();
  if (!found) throw stockVestNotFound();
  const grant = await lockedGrant(found.uuid);
  await lockNamed([body]);
  const vest = (await storedVests(grant.id)).find((candidate) => candidate.uuid === uuid.toLowerCase());
  if (!vest) throw stockVestNotFound();
  const state = await withFacts(vest.state, body, '');
  await checkVests({ personId: grant.person_id, employerId: grant.employer_id, securityId: grant.security_id }, [state], await appToday());
  await getDb().updateTable('stock_vests').set(vestColumns(state)).where('id', '=', vest.id).execute();
  await getDb().updateTable('stock_grants').set({ updated_by_user_id: actor.userId }).where('id', '=', grant.id).execute();
  logger.info({ stockVestId: vest.id }, 'Stock vest recorded');
  return getStockVest(uuid);
}

/**
 * POST /api/stock-grants/last-day: the person's last day at the employer. Every vest of theirs there
 * after it is forfeited, and one forfeited before by another last day isn't any more; null brings
 * them all back. Refused when a vest after it is recorded as having happened.
 */
export async function setLastDay(body: { person_uuid: string; employer_uuid: string; last_day: string | null }): Promise<{ forfeited: number }> {
  await lockGrantWrites();
  const person = await getDb().selectFrom('household_people').select('id').where('uuid', '=', body.person_uuid).executeTakeFirst();
  if (!person) throw invalidReference('person_uuid', 'household person');
  const employer = await getDb().selectFrom('employers').select('id').where('uuid', '=', body.employer_uuid).executeTakeFirst();
  if (!employer) throw invalidReference('employer_uuid', 'employer');
  const grants = await getDb()
    .selectFrom('stock_grants')
    .select('id')
    .where('person_id', '=', person.id)
    .where('employer_id', '=', employer.id)
    .orderBy('id')
    .forUpdate()
    .execute();
  if (grants.length === 0) return { forfeited: 0 };
  const ids = grants.map((grant) => grant.id);
  await getDb().updateTable('stock_vests').set({ forfeited_on: null }).where('grant_id', 'in', ids).where('forfeited_on', 'is not', null).execute();
  if (body.last_day === null) return { forfeited: 0 };
  const recorded = await getDb()
    .selectFrom('stock_vests')
    .select('vest_date')
    .where('grant_id', 'in', ids)
    .where('vest_date', '>', body.last_day)
    .where((eb) => eb.or([eb('price_per_share', 'is not', null), eb('shares_withheld', 'is not', null), eb('paycheck_id', 'is not', null), eb('holding_event_id', 'is not', null)]))
    .orderBy('vest_date')
    .executeTakeFirst();
  if (recorded) throw vestRecorded(recorded.vest_date);
  const result = await getDb().updateTable('stock_vests').set({ forfeited_on: body.last_day }).where('grant_id', 'in', ids).where('vest_date', '>', body.last_day).executeTakeFirst();
  const forfeited = Number(result.numUpdatedRows);
  logger.info({ personId: person.id, employerId: employer.id, forfeited }, 'Stock vests forfeited by a last day');
  return { forfeited };
}

/** Holds a stock's grants to split them (splitUpcomingVests), before its own row: a grant's write takes them in that order. */
export async function lockGrantsOf(securityUuid: string): Promise<void> {
  await lockGrantWrites();
  await sql`SELECT g.id FROM stock_grants g JOIN securities s ON s.id = g.security_id WHERE s.uuid = ${securityUuid} ORDER BY g.id FOR UPDATE OF g`.execute(getDb());
}

/**
 * A stock split of a security, dated `date`, applied to the shares still to vest on or after it, and
 * those no vest is planned for, in the grants entered before it: the employer changes them by the same ratio, and the closes since are
 * of the new shares. One entered on that day or later has the shares its statement shows then. A vest
 * recorded as having happened keeps what was recorded. The caller holds the security's row.
 */
export async function splitUpcomingVests(securityId: number, date: string, numerator: bigint, denominator: bigint): Promise<number> {
  const zone = await appTimezone();
  const { rows } = await sql<{ id: number; shares: string }>`
    SELECT id, shares FROM stock_grants
     WHERE security_id = ${securityId} AND (created_at AT TIME ZONE ${zone})::date < ${date}::date
     ORDER BY id FOR UPDATE
  `.execute(getDb());
  let changed = 0;
  for (const grant of rows) {
    const all = await storedVests(grant.id);
    const vests = all.filter((vest) => vest.state.vest_date >= date && !isRecorded(vest.state));
    // The shares granted that no vest has yet split too.
    const unscheduled = shares(grant.shares) - all.reduce((sum, vest) => sum + vest.state.shares, 0n);
    let added = divRound(unscheduled * numerator, denominator) - unscheduled;
    for (const vest of vests) {
      const after = divRound(vest.state.shares * numerator, denominator);
      const next = after > 0n ? after : 1n; // a vest has some shares, however small a reverse split leaves it
      assertFits(next, SHARES, 'A vest\'s shares after the split');
      added += next - vest.state.shares;
      await getDb().updateTable('stock_vests').set({ shares: shareText(next) }).where('id', '=', vest.id).execute();
    }
    if (vests.length === 0 && added === 0n) continue;
    const split = shares(grant.shares) + added;
    const total = split > 0n ? split : 1n;
    assertFits(total, SHARES, 'A grant\'s shares after the split');
    await getDb().updateTable('stock_grants').set({ shares: shareText(total) }).where('id', '=', grant.id).execute();
    changed += vests.length;
  }
  return changed;
}
