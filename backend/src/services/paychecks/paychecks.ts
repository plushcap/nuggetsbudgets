import { sql, type RawBuilder } from 'kysely';
import {
  PAYCHECK_EFFECTS,
  paycheckAmount,
  paycheckEffect,
  paycheckTotals,
  type PaycheckBulkCreateBody,
  type PaycheckBulkResponse,
  type PaycheckCreateBody,
  type PaycheckDepositResponse,
  type PaycheckDepositsBody,
  type PaycheckEffect,
  type PaycheckEffectTotals,
  type PaycheckGroupTotal,
  type PaycheckLatestQuery,
  type PaycheckLineItemInput,
  type PaycheckLineItemResponse,
  type PaycheckLineItemsBody,
  type PaycheckListItem,
  type PaycheckListQuery,
  type PaycheckListResponse,
  type PaycheckReport,
  type PaycheckResponse,
  type PaycheckSummaryQuery,
  type PaycheckUpdateBody,
} from '@nuggets/shared';
import { getDb, withSavepoint } from '../../db/withTenant.js';
import { errorCode, violates } from '../../utils/errors.js';
import { centsToAmount, invalidAmountAnswer, numericToCents, readCents } from '../../utils/money.js';
import { createLogger } from '../../utils/logger.js';
import { isBusyRefusal } from '../../utils/apiError.js';
import { DomainError } from '../domainErrors.js';
import { categoryRef, categoryRefColumns, categoryRefJoins, resolveCategories, takesHours, type CategoryRefColumns, type FiledCategory } from './categories.js';
import { employerIdByUuid } from './employers.js';
import { rememberRules } from './rules.js';
import { assertPayYearsOpen, payDateYear } from '../payYears/locks.js';
import type { DocumentRecord } from '../attachments/documents.js';
import {
  PaycheckError,
  duplicatePaycheck,
  paycheckPaysVest,
  groupNotCategory,
  hoursNotAllowed,
  invalidReference,
  paycheckNotFound,
  paycheckNotSaved,
  refusingTextTooLong,
  totalsMismatch,
} from './PaycheckError.js';

const logger = createLogger({ service: 'PaycheckService' });

/**
 * A ledger's paychecks (/api/paychecks): each paystub's gross-to-net detail, apart from the
 * accounts and the budget. Shared household data: any member reads and writes them. Every query
 * runs on the request's tenant transaction (getDb(), RLS); nothing here writes a transaction or a
 * budget event, so a closed budget period doesn't stop it.
 *
 * A closed pay year does (payYears/locks.ts): a paycheck paid in a closed year of its person is
 * read-only, so creating one there, changing or deleting one (its header, its line items), or
 * moving one's pay date or person into or out of a closed year is refused 409 PAY_YEAR_CLOSED.
 * Linking its deposits and attaching its documents change no figure, and stay open.
 *
 * A paycheck and its line items are written in one transaction, and the database checks at
 * COMMIT that the line items whose group adds to gross pay add up to gross pay and gross pay plus
 * those whose group comes off net pay is net pay (paychecks_totals). The service checks the same
 * first, with paycheckTotals, so the refusal (409 PAYCHECK_TOTALS_MISMATCH) can say what the line
 * items make; and it has the database check before it answers ({@link checkTotalsNow}), so a bulk
 * call's row fails in its own savepoint rather than at the COMMIT of all of them.
 *
 * Each uuid a body names resolves in this ledger, else 400 INVALID_REFERENCE naming the field
 * (another ledger's row answers as no row): the person, the employer, each line item's category
 * (a category, never a group: 400 GROUP_NOT_CATEGORY) and each deposit's transaction. A line
 * item's effect is its category's group's; hours and a rate only under a group that adds to gross
 * pay (400 HOURS_NOT_ALLOWED). Filing a line item makes its employer's rule for the description,
 * the first time (rules.ts). A text too long for its column is refused (400), never a 500: the
 * schemas' limits and paycheckMatchText keep them inside, and refusingTextTooLong is the net
 * under them.
 */

/** The deferred triggers that check a paycheck's totals (the migration's constraint triggers). */
const TOTALS_CONSTRAINT = 'paychecks_totals';
/** What trg_paycheck_line_items_category raises: hours under a group that doesn't add to gross, a group where a category goes. */
const LINE_ITEM_HOURS_CONSTRAINT = 'paycheck_line_items_hours';
const LINE_ITEM_CATEGORY_CONSTRAINT = 'paycheck_line_items_category';
/** UNIQUE (tenant_id, person_id, employer_id, pay_date, sequence). */
const IDENTITY_KEY = 'paychecks_identity_key';

/** Who writes, for the audit columns. */
export interface PaycheckActor {
  userId: number;
}

/** An amount the body sent, in cents, or 400 INVALID_AMOUNT naming the field (the schema leaves the scale to readCents). */
function centsOf(value: number | string, field: string): number {
  const read = readCents(value);
  if ('problem' in read) {
    const answer = invalidAmountAnswer(field, read.problem);
    throw new PaycheckError(400, answer.code, answer.error, { field });
  }
  return read.cents;
}

/** A decimal the schema has checked (its scale and precision), as text for its NUMERIC column. */
const decimalText = (value: number | string | null | undefined): string | null => (value === null || value === undefined ? null : String(value).trim());

interface PreparedLineItem {
  filed: FiledCategory;
  description: string;
  amountCents: number;
  ytdCents: number | null;
  hours: string | null;
  rate: string | null;
}

/** Each line item's category resolved (in one query), amounts read, and hours and rate allowed only under a group that adds to gross pay, in order. */
async function prepareLineItems(lineItems: readonly PaycheckLineItemInput[], field = 'line_items'): Promise<PreparedLineItem[]> {
  const filed = await resolveCategories(lineItems.map((item, i) => ({ uuid: item.category_uuid, field: `${field}[${i}].category_uuid` })));
  return lineItems.map((item, i) => {
    const at = `${field}[${i}]`;
    const category = filed[i];
    if (!category) throw new Error('A line item without its category');
    const hours = decimalText(item.hours);
    const rate = decimalText(item.rate);
    if ((hours !== null || rate !== null) && !takesHours(category.effect)) throw hoursNotAllowed(at);
    return {
      filed: category,
      description: item.description,
      amountCents: centsOf(item.amount, `${at}.amount`),
      ytdCents: item.ytd_amount === null || item.ytd_amount === undefined ? null : centsOf(item.ytd_amount, `${at}.ytd_amount`),
      hours,
      rate,
    };
  });
}

/** Refused (409 PAYCHECK_TOTALS_MISMATCH) unless `lineItems` make the gross and net pay given, to the cent. */
function refuseTotals(lineItems: readonly { effect: PaycheckEffect; amountCents: number }[], grossCents: number, netCents: number): void {
  const totals = paycheckTotals(lineItems.map((item) => ({ effect: item.effect, amount: centsToAmount(item.amountCents) })));
  if (totals.grossCents !== grossCents || totals.netCents !== netCents) throw totalsMismatch(totals, { grossCents, netCents });
}

const effectsOf = (lineItems: readonly PreparedLineItem[]) => lineItems.map((item) => ({ effect: item.filed.effect, amountCents: item.amountCents }));

/**
 * The database's totals check, now rather than at COMMIT: a paycheck's lines that don't add up
 * fail the statement that wrote them, in its savepoint or request, as a 409. Back to deferred
 * after, so the next paycheck's header can be written before its lines.
 */
async function checkTotalsNow(): Promise<void> {
  try {
    await sql`SET CONSTRAINTS paychecks_totals, paycheck_line_items_totals IMMEDIATE`.execute(getDb());
  } catch (err) {
    if (violates(err, 'check', TOTALS_CONSTRAINT)) {
      throw new PaycheckError(409, 'PAYCHECK_TOTALS_MISMATCH', 'The paycheck’s line items don’t add up to its gross and net pay.');
    }
    throw err;
  }
  await sql`SET CONSTRAINTS paychecks_totals, paycheck_line_items_totals DEFERRED`.execute(getDb());
}

interface PreparedHeader {
  personId: number;
  employerId: number;
  payDate: string;
  periodStart: string | null;
  periodEnd: string | null;
  sequence: number;
  grossCents: number;
  netCents: number;
  notes: string | null;
}

/** The header's person and employer resolved (400 INVALID_REFERENCE), and its amounts read; `sequence` is the create's (1 by default) or, on an update without one, the paycheck's own. */
async function prepareHeader(body: PaycheckUpdateBody, sequence: number): Promise<PreparedHeader> {
  const person = await getDb().selectFrom('household_people').select('id').where('uuid', '=', body.person_uuid).forKeyShare().executeTakeFirst();
  if (!person) throw invalidReference('person_uuid', 'household person');
  const employerId = await employerIdByUuid(body.employer_uuid);
  if (employerId === undefined) throw invalidReference('employer_uuid', 'employer');
  return {
    personId: person.id,
    employerId,
    payDate: body.pay_date,
    periodStart: body.period_start ?? null,
    periodEnd: body.period_end ?? null,
    sequence,
    grossCents: centsOf(body.gross_pay, 'gross_pay'),
    netCents: centsOf(body.net_pay, 'net_pay'),
    notes: body.notes ?? null,
  };
}

/** The ledger's transactions the uuids name (each once), locked FOR KEY SHARE, or 400 INVALID_REFERENCE naming `field`. */
async function depositIds(uuids: readonly string[], field: string): Promise<number[]> {
  const wanted = [...new Set(uuids)];
  if (wanted.length === 0) return [];
  const rows = await getDb().selectFrom('transactions').select(['id', 'uuid']).where('uuid', 'in', wanted).forKeyShare().execute();
  const byUuid = new Map(rows.map((row) => [row.uuid, row.id]));
  return wanted.map((uuid) => {
    const id = byUuid.get(uuid);
    if (id === undefined) throw invalidReference(`${field}[${uuids.indexOf(uuid)}]`, 'transaction');
    return id;
  });
}

/** The paycheck with this identity other than `self`, if there is one. */
async function sameIdentity(header: PreparedHeader, self: number | null): Promise<string | undefined> {
  const row = await getDb()
    .selectFrom('paychecks')
    .select('uuid')
    .where('person_id', '=', header.personId)
    .where('employer_id', '=', header.employerId)
    .where('pay_date', '=', header.payDate)
    .where('sequence', '=', header.sequence)
    .$if(self !== null, (q) => q.where('id', '!=', self ?? 0))
    .executeTakeFirst();
  return row?.uuid;
}

/**
 * The line items written. The database checks their categories again, locked (its triggers): a
 * group whose effect changed, or a category that became a group, after {@link prepareLineItems}
 * read them but before this statement is the same refusal the service gives, not a 500.
 */
async function insertLineItems(paycheckId: number, lineItems: readonly PreparedLineItem[], firstPosition: number): Promise<void> {
  if (lineItems.length === 0) return;
  try {
    await getDb()
      .insertInto('paycheck_line_items')
      .values(
        lineItems.map((item, i) => ({
          paycheck_id: paycheckId,
          category_id: item.filed.category_id,
          description: item.description,
          amount: centsToAmount(item.amountCents),
          ytd_amount: item.ytdCents === null ? null : centsToAmount(item.ytdCents),
          hours: item.hours,
          rate: item.rate,
          position: firstPosition + i,
        })),
      )
      .execute();
  } catch (err) {
    if (violates(err, 'check', LINE_ITEM_HOURS_CONSTRAINT)) throw hoursNotAllowed('line_items');
    if (violates(err, 'check', LINE_ITEM_CATEGORY_CONSTRAINT)) throw groupNotCategory('line_items');
    throw err;
  }
}

async function linkDeposits(paycheckId: number, transactionIds: readonly number[], actor: PaycheckActor): Promise<void> {
  if (transactionIds.length === 0) return;
  await getDb()
    .insertInto('paycheck_deposits')
    .values(transactionIds.map((transactionId) => ({ paycheck_id: paycheckId, transaction_id: transactionId, created_by_user_id: actor.userId })))
    .onConflict((oc) => oc.columns(['tenant_id', 'paycheck_id', 'transaction_id']).doNothing())
    .execute();
}

/**
 * Writes one paycheck. Refused 409 DUPLICATE_PAYCHECK, with its uuid, when that person, employer,
 * pay date and sequence are one already: checked before its line items' categories and its
 * deposits are, so an import run again finds its paychecks though a category or a deposit's
 * transaction has gone since.
 */
function writePaycheck(body: PaycheckCreateBody, actor: PaycheckActor): Promise<{ id: number; uuid: string }> {
  return refusingTextTooLong(() => writeNewPaycheck(body, actor));
}

async function writeNewPaycheck(body: PaycheckCreateBody, actor: PaycheckActor): Promise<{ id: number; uuid: string }> {
  const header = await prepareHeader(body, body.sequence);
  const already = await sameIdentity(header, null);
  if (already !== undefined) throw duplicatePaycheck(already);
  // After the duplicate check: an import run again finds its paychecks in a closed year as `exists`.
  await assertPayYearsOpen([{ personId: header.personId, taxYear: payDateYear(header.payDate) }]);
  const lineItems = await prepareLineItems(body.line_items);
  refuseTotals(effectsOf(lineItems), header.grossCents, header.netCents);
  const deposits = await depositIds(body.deposit_transaction_uuids, 'deposit_transaction_uuids');
  const inserted = await getDb()
    .insertInto('paychecks')
    .values({
      person_id: header.personId,
      employer_id: header.employerId,
      pay_date: header.payDate,
      period_start: header.periodStart,
      period_end: header.periodEnd,
      sequence: header.sequence,
      gross_pay: centsToAmount(header.grossCents),
      net_pay: centsToAmount(header.netCents),
      notes: header.notes,
      created_by_user_id: actor.userId,
      updated_by_user_id: actor.userId,
    })
    .onConflict((oc) => oc.columns(['tenant_id', 'person_id', 'employer_id', 'pay_date', 'sequence']).doNothing())
    .returning(['id', 'uuid'])
    .executeTakeFirst();
  if (!inserted) {
    const existing = await sameIdentity(header, null);
    if (existing === undefined) throw new Error('A paycheck conflicted with one that is not there');
    throw duplicatePaycheck(existing);
  }
  await insertLineItems(inserted.id, lineItems, 0);
  await linkDeposits(inserted.id, deposits, actor);
  await rememberRules(header.employerId, lineItems, actor.userId);
  await checkTotalsNow();
  return inserted;
}

/** POST /api/paychecks: a paycheck with every line item, and the deposits it went to. */
export async function createPaycheck(body: PaycheckCreateBody, actor: PaycheckActor): Promise<PaycheckResponse> {
  const { id } = await writePaycheck(body, actor);
  return paycheckById(id);
}

/**
 * A bulk row's database error that is its own values' (a data exception or an integrity
 * violation: SQLSTATE class 22 or 23), logged, as the row's refusal: its savepoint is rolled back,
 * so the other rows stay. Undefined for anything else (the connection, a lock), which fails the call.
 */
function rowRefusal(err: unknown, index: number): PaycheckError | undefined {
  if (!/^2[23]/.test(errorCode(err) ?? '')) return undefined;
  logger.warn({ err, index }, 'A paycheck of a bulk import could not be saved');
  return paycheckNotSaved();
}

/** A bulk row's closed pay year, from its PAY_YEAR_CLOSED refusal's details; nulls for any other. */
function closedYearOf(refusal: DomainError): { person_uuid: string | null; tax_year: number | null } {
  if (refusal.code !== 'PAY_YEAR_CLOSED') return { person_uuid: null, tax_year: null };
  const { person_uuid: person, tax_year: year } = refusal.details;
  return { person_uuid: typeof person === 'string' ? person : null, tax_year: typeof year === 'number' ? year : null };
}

/**
 * POST /api/paychecks/bulk: each paycheck in a savepoint of its own, one after the other, so a
 * refused one leaves the others saved. A row's result is `created`, `exists` (that person,
 * employer, pay date and sequence were there: nothing changed, the uuid is theirs) or `refused`
 * with the refusal's code and message (a value the database refused, 400 PAYCHECK_NOT_SAVED; a
 * paycheck paid in a closed pay year, 409 PAY_YEAR_CLOSED, with the year's person_uuid and
 * tax_year). Anything else (the connection, a lock, a pay year busy past the lock timeout: 409
 * RECORD_BUSY) fails the whole call, rather than each row of that year waiting out the timeout again.
 */
export async function createPaychecks(body: PaycheckBulkCreateBody, actor: PaycheckActor): Promise<PaycheckBulkResponse> {
  const results: PaycheckBulkResponse['results'] = [];
  const none = { code: null, error: null, person_uuid: null, tax_year: null };
  for (const [index, paycheck] of body.paychecks.entries()) {
    try {
      const { uuid } = await withSavepoint(() => writePaycheck(paycheck, actor));
      results.push({ index, status: 'created', uuid, ...none });
    } catch (err) {
      const refusal = err instanceof DomainError ? err : rowRefusal(err, index);
      if (refusal === undefined || isBusyRefusal(refusal)) throw err;
      if (refusal.code === 'DUPLICATE_PAYCHECK') {
        results.push({ index, status: 'exists', uuid: String(refusal.details.uuid), ...none });
      } else {
        results.push({ index, status: 'refused', uuid: null, code: refusal.code, error: refusal.message, ...closedYearOf(refusal) });
      }
    }
  }
  const count = (status: string) => results.filter((r) => r.status === status).length;
  logger.info({ created: count('created'), exists: count('exists'), refused: count('refused') }, 'Paychecks imported');
  return { results, created: count('created'), exists: count('exists'), refused: count('refused') };
}

interface LockedPaycheck {
  id: number;
  person_id: number;
  employer_id: number;
  pay_date: string;
  sequence: number;
  gross_pay: string;
  net_pay: string;
}

/** The paycheck a uuid names, locked FOR UPDATE to change it, or 404. */
async function lockedPaycheck(uuid: string): Promise<LockedPaycheck> {
  const row = await getDb()
    .selectFrom('paychecks')
    .select(['id', 'person_id', 'employer_id', 'pay_date', 'sequence', 'gross_pay', 'net_pay'])
    .where('uuid', '=', uuid)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw paycheckNotFound();
  return row;
}

/** The pay year a paycheck is in: its person's, its pay date's. */
const yearOf = (paycheck: { person_id: number; pay_date: string }) => ({ personId: paycheck.person_id, taxYear: payDateYear(paycheck.pay_date) });

/** PUT /api/paychecks/:uuid: the header and every line item replaced (the deposits stay; PUT …/deposits sets them). Without a `sequence`, it keeps its own. */
export function updatePaycheck(uuid: string, body: PaycheckUpdateBody, actor: PaycheckActor): Promise<PaycheckResponse> {
  return refusingTextTooLong(() => rewritePaycheck(uuid, body, actor));
}

async function rewritePaycheck(uuid: string, body: PaycheckUpdateBody, actor: PaycheckActor): Promise<PaycheckResponse> {
  const paycheck = await lockedPaycheck(uuid);
  const header = await prepareHeader(body, body.sequence ?? paycheck.sequence);
  // The year it is in and the year it goes to (a pay date or a person changed): neither closed.
  await assertPayYearsOpen([yearOf(paycheck), { personId: header.personId, taxYear: payDateYear(header.payDate) }]);
  const lineItems = await prepareLineItems(body.line_items);
  refuseTotals(effectsOf(lineItems), header.grossCents, header.netCents);
  const other = await sameIdentity(header, paycheck.id);
  if (other !== undefined) throw duplicatePaycheck(other);
  if (header.personId !== paycheck.person_id || header.employerId !== paycheck.employer_id) {
    const vest = await getDb().selectFrom('stock_vests').select('vest_date').where('paycheck_id', '=', paycheck.id).orderBy('vest_date').executeTakeFirst();
    if (vest) throw paycheckPaysVest(vest.vest_date);
  }
  try {
    await withSavepoint(() =>
      getDb()
        .updateTable('paychecks')
        .set({
          person_id: header.personId,
          employer_id: header.employerId,
          pay_date: header.payDate,
          period_start: header.periodStart,
          period_end: header.periodEnd,
          sequence: header.sequence,
          gross_pay: centsToAmount(header.grossCents),
          net_pay: centsToAmount(header.netCents),
          notes: header.notes,
          updated_by_user_id: actor.userId,
        })
        .where('id', '=', paycheck.id)
        .execute(),
    );
  } catch (err) {
    // Another request gave a paycheck this identity since the check above.
    if (violates(err, 'unique', IDENTITY_KEY)) {
      const raced = await sameIdentity(header, paycheck.id);
      if (raced !== undefined) throw duplicatePaycheck(raced);
    }
    throw err;
  }
  await getDb().deleteFrom('paycheck_line_items').where('paycheck_id', '=', paycheck.id).execute();
  await insertLineItems(paycheck.id, lineItems, 0);
  await rememberRules(header.employerId, lineItems, actor.userId);
  await checkTotalsNow();
  return paycheckById(paycheck.id);
}

async function setPay(paycheckId: number, grossCents: number, netCents: number, actor: PaycheckActor): Promise<void> {
  await getDb()
    .updateTable('paychecks')
    .set({ gross_pay: centsToAmount(grossCents), net_pay: centsToAmount(netCents), updated_by_user_id: actor.userId })
    .where('id', '=', paycheckId)
    .execute();
}

/** PUT /api/paychecks/:uuid/line-items: every line item replaced, with the gross and net pay they make. */
export function replacePaycheckLineItems(uuid: string, body: PaycheckLineItemsBody, actor: PaycheckActor): Promise<PaycheckResponse> {
  return refusingTextTooLong(() => replaceLineItems(uuid, body, actor));
}

async function replaceLineItems(uuid: string, body: PaycheckLineItemsBody, actor: PaycheckActor): Promise<PaycheckResponse> {
  const paycheck = await lockedPaycheck(uuid);
  await assertPayYearsOpen([yearOf(paycheck)]);
  const lineItems = await prepareLineItems(body.line_items);
  const grossCents = centsOf(body.gross_pay, 'gross_pay');
  const netCents = centsOf(body.net_pay, 'net_pay');
  refuseTotals(effectsOf(lineItems), grossCents, netCents);
  await setPay(paycheck.id, grossCents, netCents, actor);
  await getDb().deleteFrom('paycheck_line_items').where('paycheck_id', '=', paycheck.id).execute();
  await insertLineItems(paycheck.id, lineItems, 0);
  await rememberRules(paycheck.employer_id, lineItems, actor.userId);
  await checkTotalsNow();
  return paycheckById(paycheck.id);
}

/** POST /api/paychecks/:uuid/line-items: line items added after the others, with the gross and net pay all of them make. */
export function addPaycheckLineItems(uuid: string, body: PaycheckLineItemsBody, actor: PaycheckActor): Promise<PaycheckResponse> {
  return refusingTextTooLong(() => addLineItems(uuid, body, actor));
}

async function addLineItems(uuid: string, body: PaycheckLineItemsBody, actor: PaycheckActor): Promise<PaycheckResponse> {
  const paycheck = await lockedPaycheck(uuid);
  await assertPayYearsOpen([yearOf(paycheck)]);
  const lineItems = await prepareLineItems(body.line_items);
  const grossCents = centsOf(body.gross_pay, 'gross_pay');
  const netCents = centsOf(body.net_pay, 'net_pay');
  const existing = await sql<{ effect: string; amount: string; position: number }>`
    SELECT g.effect, l.amount, l.position
      FROM paycheck_line_items l
      JOIN paycheck_categories c ON c.id = l.category_id
      JOIN paycheck_categories g ON g.id = c.parent_id
     WHERE l.paycheck_id = ${paycheck.id}
  `.execute(getDb());
  refuseTotals(
    [...existing.rows.map((item) => ({ effect: paycheckEffect.parse(item.effect), amountCents: numericToCents(item.amount) })), ...effectsOf(lineItems)],
    grossCents,
    netCents,
  );
  await setPay(paycheck.id, grossCents, netCents, actor);
  await insertLineItems(paycheck.id, lineItems, existing.rows.reduce((max, item) => Math.max(max, item.position + 1), 0));
  await rememberRules(paycheck.employer_id, lineItems, actor.userId);
  await checkTotalsNow();
  return paycheckById(paycheck.id);
}

/**
 * PUT /api/paychecks/:uuid/deposits: the ledger's transactions it was deposited as, all of them ([]
 * unlinks every one). Open in a closed pay year: a link is a reference to the deposit, not a figure
 * of the year.
 */
export async function setPaycheckDeposits(uuid: string, body: PaycheckDepositsBody, actor: PaycheckActor): Promise<PaycheckResponse> {
  const paycheck = await lockedPaycheck(uuid);
  const ids = await depositIds(body.transaction_uuids, 'transaction_uuids');
  await getDb()
    .deleteFrom('paycheck_deposits')
    .where('paycheck_id', '=', paycheck.id)
    .$if(ids.length > 0, (q) => q.where('transaction_id', 'not in', ids))
    .execute();
  await linkDeposits(paycheck.id, ids, actor);
  return paycheckById(paycheck.id);
}

/** A paycheck's documents (its paystub): services/attachments/documents.ts, routes/documents.ts. */
export const PAYCHECK_DOCUMENTS: DocumentRecord = { kind: 'paycheck', notFound: paycheckNotFound, noun: 'Paycheck', logKey: 'paycheckId' };

/**
 * DELETE /api/paychecks/:uuid, in the caller's transaction: the paycheck, with its line items and
 * deposit links. Its documents stay in the library, no longer on it.
 */
export async function deletePaycheck(uuid: string): Promise<void> {
  const paycheck = await lockedPaycheck(uuid);
  await assertPayYearsOpen([yearOf(paycheck)]);
  await getDb().deleteFrom('paychecks').where('id', '=', paycheck.id).execute();
  logger.info({ paycheckId: paycheck.id }, 'Paycheck deleted');
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

interface PaycheckRow {
  id: number;
  uuid: string;
  person_uuid: string;
  person_name: string;
  employer_uuid: string;
  employer_name: string;
  pay_date: string;
  period_start: string | null;
  period_end: string | null;
  sequence: number;
  gross_pay: string;
  net_pay: string;
  notes: string | null;
  created_at: Date;
  updated_at: Date;
}

/** A group's line items added up in some paychecks (or a period), as the totals query reads them. */
interface GroupTotalRow {
  key: string | number;
  group_id: number;
  group_uuid: string;
  group_name: string;
  group_effect: string;
  group_position: number;
  amount: string;
}

/** Totals rows by their key (a paycheck's id, a period), each list in the groups' order, and each key's totals by effect. */
function groupTotalsBy(rows: readonly GroupTotalRow[]): Map<string | number, { totals: PaycheckGroupTotal[]; effect_totals: PaycheckEffectTotals }> {
  const out = new Map<string | number, { totals: PaycheckGroupTotal[]; effect_totals: PaycheckEffectTotals; cents: Record<PaycheckEffect, number> }>();
  const sorted = [...rows].sort((a, b) => a.group_position - b.group_position || a.group_name.localeCompare(b.group_name) || a.group_id - b.group_id);
  for (const row of sorted) {
    const of = out.get(row.key) ?? { totals: [], effect_totals: emptyEffectTotals(), cents: { adds_to_gross: 0, comes_off_net: 0, no_effect: 0 } };
    const effect = paycheckEffect.parse(row.group_effect);
    const cents = numericToCents(row.amount);
    of.totals.push({ group: { uuid: row.group_uuid, name: row.group_name, effect }, amount: paycheckAmount(cents) });
    of.cents[effect] += cents;
    of.effect_totals[effect] = paycheckAmount(of.cents[effect]);
    out.set(row.key, of);
  }
  return new Map([...out].map(([key, { totals, effect_totals }]) => [key, { totals, effect_totals }]));
}

const emptyEffectTotals = (): PaycheckEffectTotals => Object.fromEntries(PAYCHECK_EFFECTS.map((effect) => [effect, 0])) as PaycheckEffectTotals;
const NO_TOTALS = (): { totals: PaycheckGroupTotal[]; effect_totals: PaycheckEffectTotals } => ({ totals: [], effect_totals: emptyEffectTotals() });

/** The columns and joins that add line items up by their category's group, for line items `l`. */
const GROUP_TOTAL_COLUMNS = sql`g.id AS group_id, g.uuid AS group_uuid, g.name AS group_name, g.effect AS group_effect, g.position AS group_position, sum(l.amount) AS amount`;
const GROUP_JOINS = sql`JOIN paycheck_categories c ON c.id = l.category_id JOIN paycheck_categories g ON g.id = c.parent_id`;

/** The paychecks `ids` name, as a list shows them, in the order of `ids`; with their notes, for {@link paychecksByIds}. */
async function listItems(ids: readonly number[]): Promise<Array<PaycheckListItem & { id: number; notes: string | null }>> {
  if (ids.length === 0) return [];
  const rows = await sql<PaycheckRow>`
    SELECT p.id, p.uuid, hp.uuid AS person_uuid, hp.name AS person_name, e.uuid AS employer_uuid, e.name AS employer_name,
           p.pay_date, p.period_start, p.period_end, p.sequence, p.gross_pay, p.net_pay, p.notes, p.created_at, p.updated_at
      FROM paychecks p
      JOIN household_people hp ON hp.id = p.person_id
      JOIN employers e ON e.id = p.employer_id
     WHERE p.id = ANY(${[...ids]}::int[])
  `.execute(getDb());
  const totals = await sql<GroupTotalRow>`
    SELECT l.paycheck_id AS key, ${GROUP_TOTAL_COLUMNS}
      FROM paycheck_line_items l ${GROUP_JOINS}
     WHERE l.paycheck_id = ANY(${[...ids]}::int[])
     GROUP BY l.paycheck_id, g.id
  `.execute(getDb());
  const deposits = await sql<{ paycheck_id: number; total: string; n: number }>`
    SELECT d.paycheck_id, COALESCE(sum(t.amount), 0) AS total, count(*)::int AS n
      FROM paycheck_deposits d JOIN transactions t ON t.id = d.transaction_id
     WHERE d.paycheck_id = ANY(${[...ids]}::int[])
     GROUP BY d.paycheck_id
  `.execute(getDb());
  const attachments = await sql<{ paycheck_id: number; n: number }>`
    SELECT paycheck_id, count(*)::int AS n FROM attachment_links WHERE paycheck_id = ANY(${[...ids]}::int[]) GROUP BY paycheck_id
  `.execute(getDb());
  const totalsOf = groupTotalsBy(totals.rows);
  const depositsOf = new Map(deposits.rows.map((d) => [d.paycheck_id, d]));
  const attachmentsOf = new Map(attachments.rows.map((a) => [a.paycheck_id, a.n]));
  const byId = new Map(rows.rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    if (!row) return [];
    const deposit = depositsOf.get(id);
    return [
      {
        id,
        uuid: row.uuid,
        person: { uuid: row.person_uuid, name: row.person_name },
        employer: { uuid: row.employer_uuid, name: row.employer_name },
        pay_date: row.pay_date,
        period_start: row.period_start,
        period_end: row.period_end,
        sequence: row.sequence,
        gross_pay: paycheckAmount(numericToCents(row.gross_pay)),
        net_pay: paycheckAmount(numericToCents(row.net_pay)),
        ...(totalsOf.get(id) ?? NO_TOTALS()),
        deposits_total: paycheckAmount(numericToCents(deposit?.total ?? null)),
        deposit_count: deposit?.n ?? 0,
        attachment_count: attachmentsOf.get(id) ?? 0,
        created_at: row.created_at.toISOString(),
        updated_at: row.updated_at.toISOString(),
        notes: row.notes,
      },
    ];
  });
}

interface LineItemRow extends CategoryRefColumns {
  paycheck_id: number;
  uuid: string;
  description: string;
  amount: string;
  ytd_amount: string | null;
  hours: string | null;
  rate: string | null;
  position: number;
}

/** The paychecks `ids` name, whole (line items and deposits), in the order of `ids`. */
async function paychecksByIds(ids: readonly number[]): Promise<PaycheckResponse[]> {
  const items = await listItems(ids);
  if (items.length === 0) return [];
  const lineItems = await sql<LineItemRow>`
    SELECT l.paycheck_id, l.uuid, l.description, l.amount, l.ytd_amount, l.hours, l.rate, l.position, ${categoryRefColumns()}
      FROM paycheck_line_items l
      ${categoryRefJoins('l')}
     WHERE l.paycheck_id = ANY(${[...ids]}::int[])
     ORDER BY l.paycheck_id, l.position, l.id
  `.execute(getDb());
  const deposits = await sql<{ paycheck_id: number; transaction_uuid: string; transaction_date: string; amount: string; account_name: string | null; description: string | null }>`
    SELECT d.paycheck_id, t.uuid AS transaction_uuid, t.transaction_date, t.amount, a.name AS account_name, t.description
      FROM paycheck_deposits d
      JOIN transactions t ON t.id = d.transaction_id
      LEFT JOIN accounts a ON a.id = t.account_id
     WHERE d.paycheck_id = ANY(${[...ids]}::int[])
     ORDER BY d.paycheck_id, t.transaction_date, t.id
  `.execute(getDb());
  const lineItemsOf = new Map<number, PaycheckLineItemResponse[]>();
  for (const line of lineItems.rows) {
    const list = lineItemsOf.get(line.paycheck_id) ?? [];
    list.push({
      uuid: line.uuid,
      category: categoryRef(line),
      description: line.description,
      amount: paycheckAmount(numericToCents(line.amount)),
      ytd_amount: line.ytd_amount === null ? null : paycheckAmount(numericToCents(line.ytd_amount)),
      hours: line.hours === null ? null : Number(line.hours),
      rate: line.rate === null ? null : Number(line.rate),
      position: line.position,
    });
    lineItemsOf.set(line.paycheck_id, list);
  }
  const depositsOf = new Map<number, PaycheckDepositResponse[]>();
  for (const deposit of deposits.rows) {
    const list = depositsOf.get(deposit.paycheck_id) ?? [];
    list.push({
      transaction_uuid: deposit.transaction_uuid,
      transaction_date: deposit.transaction_date,
      amount: paycheckAmount(numericToCents(deposit.amount)),
      account_name: deposit.account_name,
      description: deposit.description,
    });
    depositsOf.set(deposit.paycheck_id, list);
  }
  return items.map(({ id, ...item }) => ({ ...item, line_items: lineItemsOf.get(id) ?? [], deposits: depositsOf.get(id) ?? [] }));
}

async function paycheckById(id: number): Promise<PaycheckResponse> {
  const [paycheck] = await paychecksByIds([id]);
  if (!paycheck) throw paycheckNotFound();
  return paycheck;
}

/** GET /api/paychecks/:uuid. */
export async function getPaycheck(uuid: string): Promise<PaycheckResponse> {
  const row = await getDb().selectFrom('paychecks').select('id').where('uuid', '=', uuid).executeTakeFirst();
  if (!row) throw paycheckNotFound();
  return paycheckById(row.id);
}

/** A list's conditions on paychecks `p` alone: a person's or an employer's as `… IN (SELECT id …)`, the pay dates, no deposit linked. */
function listConditions(query: { person?: string | undefined; employer?: string | undefined; from?: string | undefined; to?: string | undefined; unlinked?: boolean }): RawBuilder<unknown> {
  const conditions: RawBuilder<unknown>[] = [sql`true`];
  if (query.person !== undefined) conditions.push(sql`p.person_id IN (SELECT id FROM household_people WHERE uuid = ${query.person})`);
  if (query.employer !== undefined) conditions.push(sql`p.employer_id IN (SELECT id FROM employers WHERE uuid = ${query.employer})`);
  if (query.from !== undefined) conditions.push(sql`p.pay_date >= ${query.from}::date`);
  if (query.to !== undefined) conditions.push(sql`p.pay_date <= ${query.to}::date`);
  if (query.unlinked) conditions.push(sql`NOT EXISTS (SELECT 1 FROM paycheck_deposits d WHERE d.paycheck_id = p.id)`);
  return sql.join(conditions, sql` AND `);
}

/** GET /api/paychecks: a page, newest pay date first (the page chosen from paychecks alone, then its names and totals). */
export async function listPaychecks(query: PaycheckListQuery): Promise<PaycheckListResponse> {
  const where = listConditions(query);
  const offset = (query.page - 1) * query.limit;
  const count = await sql<{ total: number }>`SELECT count(*)::int AS total FROM paychecks p WHERE ${where}`.execute(getDb());
  const page = await sql<{ id: number }>`
    SELECT p.id FROM paychecks p WHERE ${where} ORDER BY p.pay_date DESC, p.id DESC LIMIT ${query.limit} OFFSET ${offset}
  `.execute(getDb());
  const items = await listItems(page.rows.map((row) => row.id));
  return {
    paychecks: items.map(({ id: _id, notes: _notes, ...item }) => item),
    pagination: { page: query.page, limit: query.limit, total: count.rows[0]?.total ?? 0 },
  };
}

/** GET /api/paychecks/latest: the person's last paycheck from the employer (each when given), to copy; 404 PAYCHECK_NOT_FOUND when there is none. */
export async function latestPaycheck(query: PaycheckLatestQuery): Promise<PaycheckResponse> {
  const row = await sql<{ id: number }>`
    SELECT p.id FROM paychecks p WHERE ${listConditions(query)} ORDER BY p.pay_date DESC, p.sequence DESC, p.id DESC LIMIT 1
  `.execute(getDb());
  const id = row.rows[0]?.id;
  if (id === undefined) throw paycheckNotFound();
  return paycheckById(id);
}

/**
 * GET /api/paychecks/summary: by month ('YYYY-MM') or year ('YYYY') of the pay date, oldest
 * first, each period's paychecks counted with their gross and net pay, each group's line items
 * (and each effect's); and each category's line items added up in it, with their hours, in the
 * tree's order. For everyone, a person or an employer, in a range of pay dates.
 */
export async function paycheckSummary(query: PaycheckSummaryQuery): Promise<PaycheckReport> {
  const where = listConditions(query);
  const format = query.period === 'year' ? 'YYYY' : 'YYYY-MM';
  const periodOf = sql`to_char(p.pay_date::timestamp, ${format})`;
  const periods = await sql<{ period: string; n: number; gross: string; net: string }>`
    SELECT ${periodOf} AS period, count(*)::int AS n, sum(p.gross_pay) AS gross, sum(p.net_pay) AS net
      FROM paychecks p WHERE ${where} GROUP BY 1 ORDER BY 1
  `.execute(getDb());
  const groups = await sql<GroupTotalRow>`
    SELECT ${periodOf} AS key, ${GROUP_TOTAL_COLUMNS}
      FROM paycheck_line_items l JOIN paychecks p ON p.id = l.paycheck_id ${GROUP_JOINS}
     WHERE ${where}
     GROUP BY 1, g.id
  `.execute(getDb());
  const rows = await sql<CategoryRefColumns & { period: string; amount: string; hours: string | null }>`
    SELECT s.period, s.amount, s.hours, ${categoryRefColumns()}
      FROM (SELECT ${periodOf} AS period, l.category_id, sum(l.amount) AS amount, sum(l.hours) AS hours
              FROM paycheck_line_items l JOIN paychecks p ON p.id = l.paycheck_id
             WHERE ${where}
             GROUP BY 1, 2) s
      ${categoryRefJoins('s')}
     ORDER BY s.period, g.position, g.name, g.id, c.position, c.name, c.id
  `.execute(getDb());
  const totalsOf = groupTotalsBy(groups.rows);
  return {
    period: query.period,
    periods: periods.rows.map((p) => ({
      period: p.period,
      paycheck_count: p.n,
      gross_pay: paycheckAmount(numericToCents(p.gross)),
      net_pay: paycheckAmount(numericToCents(p.net)),
      ...(totalsOf.get(p.period) ?? NO_TOTALS()),
    })),
    rows: rows.rows.map((row) => ({
      period: row.period,
      category: categoryRef(row),
      amount: paycheckAmount(numericToCents(row.amount)),
      hours: row.hours === null ? null : Number(row.hours),
    })),
  };
}
