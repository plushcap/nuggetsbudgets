import { sql, type Insertable } from 'kysely';
import {
  W2_AMOUNT_BOXES,
  w2Box12Code,
  w2LineBox,
  type W2AmountBox,
  type W2CreateBody,
  type W2LineInput,
  type W2LineResponse,
  type W2ListItem,
  type W2ListQuery,
  type W2ListResponse,
  type W2Response,
  type W2SummaryQuery,
  type W2SummaryResponse,
  type W2UpdateBody,
} from '@nuggets/shared';
import type { W2Lines } from '../../db/schema.generated.js';
import { getDb, withSavepoint } from '../../db/withTenant.js';
import { violates } from '../../utils/errors.js';
import { centsToAmount, centsToNumber, invalidAmountAnswer, numericToCents, readCents } from '../../utils/money.js';
import { createLogger } from '../../utils/logger.js';
import { documentFileNames, listDocuments, type DocumentRecord } from '../attachments/documents.js';
import { employerIdByUuid } from '../paychecks/employers.js';
import { invalidAmount, invalidReference, refusingUnstorable, w2AlreadyRecorded, w2NotFound } from './W2Error.js';
import { assertPayYearsOpen } from '../payYears/locks.js';

const logger = createLogger({ service: 'W2Service' });

/**
 * A ledger's W-2s (/api/w2s): each employer's statement of a household person's pay and
 * withholding for a tax year, as its boxes (fixed fields) and its lines (box 12's codes, box 14's
 * labels, and each line of boxes 15-20). Shared household data: any member reads and writes them.
 * Every query runs on the request's tenant transaction (getDb(), RLS); nothing here touches a
 * transaction, an account or the budget.
 *
 * A W-2 is one per person, employer, tax year and sequence (w2s_identity_key): a second W-2 from
 * the employer for the year is sequence 2, and a W-2c replaces the figures of the W-2 it
 * corrects (an update with `corrected: true`), never a second record. A write that would make
 * another W-2's identity is refused 409 W2_ALREADY_RECORDED with that W-2's uuid, so an agent
 * importing again finds what it made and updates it instead.
 *
 * Each uuid a body names resolves in this ledger, else 400 INVALID_REFERENCE naming the field
 * (another ledger's row answers as no row): the person and the employer, locked FOR KEY SHARE
 * until the W-2 naming them is written, so a delete of either waits for it and counts it.
 *
 * A W-2 of a closed pay year of its person is read-only (payYears/locks.ts): creating one there,
 * replacing or deleting one, or moving one's tax year or person into or out of a closed year is
 * refused 409 PAY_YEAR_CLOSED. Attaching its documents changes no figure, and stays open.
 */

/** UNIQUE (tenant_id, person_id, employer_id, tax_year, sequence). */
const IDENTITY_KEY = 'w2s_identity_key';

/** The amount boxes, in the form's order: each a column of w2s and a field of the bodies and answers. */
const AMOUNT_FIELDS = Object.keys(W2_AMOUNT_BOXES) as W2AmountBox[];

/** Who writes, for the audit columns. */
export interface W2Actor {
  userId: number;
}

/** An amount the body sent, as text for its NUMERIC column, or 400 INVALID_AMOUNT naming the field (the schema has checked its sign). */
function amountOf(value: number | string, field: string): string {
  const read = readCents(value);
  if ('problem' in read) throw invalidAmount(field, invalidAmountAnswer(field, read.problem).error);
  return centsToAmount(read.cents);
}

const nullableAmountOf = (value: number | string | null | undefined, field: string): string | null =>
  value === null || value === undefined ? null : amountOf(value, field);

/** A NUMERIC the database answered, as the API answers money: a number with at most two decimals. */
const amount = (value: string): number => centsToNumber(numericToCents(value));
const nullableAmount = (value: string | null): number | null => (value === null ? null : amount(value));

/** A column its box's CHECK keeps set (a box 12 line's code and amount, a box 14 line's label and amount). */
function required<T>(value: T | null, what: string): T {
  if (value === null) throw new Error(`A W-2 line without its ${what}`);
  return value;
}

/** The w2s columns a body sets, but the person, the employer and the audit columns. */
type W2Columns = {
  tax_year: number;
  sequence: number;
  employer_ein: string | null;
  corrected: boolean;
  statutory_employee: boolean;
  retirement_plan: boolean;
  third_party_sick_pay: boolean;
  notes: string | null;
} & Record<W2AmountBox, string>;

interface PreparedW2 {
  personId: number;
  employerId: number;
  columns: W2Columns;
  lines: Array<Omit<Insertable<W2Lines>, 'w2_id' | 'position'>>;
}

/** A line's columns, by its box: the others are null (the table's CHECKs tie them to the box). */
function lineColumns(line: W2LineInput, at: string): PreparedW2['lines'][number] {
  switch (line.box) {
    case w2LineBox.enum.box_12:
      return { box: line.box, code: line.code, amount: amountOf(line.amount, `${at}.amount`) };
    case w2LineBox.enum.box_14:
      return { box: line.box, label: line.label, amount: amountOf(line.amount, `${at}.amount`) };
    case w2LineBox.enum.state_local:
      return {
        box: line.box,
        state: line.state ?? null,
        employer_state_id: line.employer_state_id ?? null,
        state_wages: nullableAmountOf(line.state_wages, `${at}.state_wages`),
        state_income_tax: nullableAmountOf(line.state_income_tax, `${at}.state_income_tax`),
        local_wages: nullableAmountOf(line.local_wages, `${at}.local_wages`),
        local_income_tax: nullableAmountOf(line.local_income_tax, `${at}.local_income_tax`),
        locality: line.locality ?? null,
      };
  }
}

/**
 * The body read: its person and employer resolved (400 INVALID_REFERENCE) and locked FOR KEY SHARE,
 * its amounts as text for their columns. `sequence` is the create's (1 by default) or, on an
 * update without one, the W-2's own.
 */
async function prepare(body: W2UpdateBody, sequence: number): Promise<PreparedW2> {
  const person = await getDb().selectFrom('household_people').select('id').where('uuid', '=', body.person_uuid).forKeyShare().executeTakeFirst();
  if (!person) throw invalidReference('person_uuid', 'household person');
  const employerId = await employerIdByUuid(body.employer_uuid);
  if (employerId === undefined) throw invalidReference('employer_uuid', 'employer');
  const amounts = Object.fromEntries(AMOUNT_FIELDS.map((field) => [field, amountOf(body[field], field)])) as Record<W2AmountBox, string>;
  return {
    personId: person.id,
    employerId,
    columns: {
      tax_year: body.tax_year,
      sequence,
      employer_ein: body.employer_ein ?? null,
      corrected: body.corrected,
      statutory_employee: body.statutory_employee,
      retirement_plan: body.retirement_plan,
      third_party_sick_pay: body.third_party_sick_pay,
      notes: body.notes ?? null,
      ...amounts,
    },
    lines: body.lines.map((line, i) => lineColumns(line, `lines[${i}]`)),
  };
}

/** The W-2 with this identity other than `self`, if there is one. */
async function sameIdentity(w2: PreparedW2, self: number | null): Promise<string | undefined> {
  const row = await getDb()
    .selectFrom('w2s')
    .select('uuid')
    .where('person_id', '=', w2.personId)
    .where('employer_id', '=', w2.employerId)
    .where('tax_year', '=', w2.columns.tax_year)
    .where('sequence', '=', w2.columns.sequence)
    .$if(self !== null, (q) => q.where('id', '!=', self ?? 0))
    .executeTakeFirst();
  return row?.uuid;
}

async function insertLines(w2Id: number, lines: PreparedW2['lines']): Promise<void> {
  if (lines.length === 0) return;
  await getDb()
    .insertInto('w2_lines')
    .values(lines.map((line, position) => ({ ...line, w2_id: w2Id, position })))
    .execute();
}

/** POST /api/w2s: a W-2 with every line. 409 W2_ALREADY_RECORDED, with its uuid, when that person, employer, tax year and sequence are one already. */
export function createW2(body: W2CreateBody, actor: W2Actor): Promise<W2Response> {
  return refusingUnstorable(async () => {
    const w2 = await prepare(body, body.sequence);
    const already = await sameIdentity(w2, null);
    if (already !== undefined) throw w2AlreadyRecorded(already);
    // After the identity check: an import run again finds its W-2 in a closed year by its uuid.
    await assertPayYearsOpen([{ personId: w2.personId, taxYear: w2.columns.tax_year }]);
    const inserted = await getDb()
      .insertInto('w2s')
      .values({ ...w2.columns, person_id: w2.personId, employer_id: w2.employerId, created_by_user_id: actor.userId, updated_by_user_id: actor.userId })
      .onConflict((oc) => oc.columns(['tenant_id', 'person_id', 'employer_id', 'tax_year', 'sequence']).doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!inserted) {
      // Another request gave a W-2 this identity since the check above.
      const raced = await sameIdentity(w2, null);
      if (raced === undefined) throw new Error('A W-2 conflicted with one that is not there');
      throw w2AlreadyRecorded(raced);
    }
    await insertLines(inserted.id, w2.lines);
    logger.info({ w2Id: inserted.id, lines: w2.lines.length }, 'W-2 created');
    return w2ById(inserted.id);
  });
}

/** The W-2 a uuid names, locked FOR UPDATE to change it, or 404. */
async function lockedW2(uuid: string): Promise<{ id: number; sequence: number; person_id: number; tax_year: number }> {
  const row = await getDb().selectFrom('w2s').select(['id', 'sequence', 'person_id', 'tax_year']).where('uuid', '=', uuid).forUpdate().executeTakeFirst();
  if (!row) throw w2NotFound();
  return row;
}

/**
 * PUT /api/w2s/:uuid: the whole W-2 replaced, every field and line (a box left out is 0). Without
 * a `sequence`, it keeps its own. 409 W2_ALREADY_RECORDED when another W-2 has the identity it would take.
 */
export function updateW2(uuid: string, body: W2UpdateBody, actor: W2Actor): Promise<W2Response> {
  return refusingUnstorable(async () => {
    const existing = await lockedW2(uuid);
    const w2 = await prepare(body, body.sequence ?? existing.sequence);
    // The year it is of and the year it goes to (a tax year or a person changed): neither closed.
    await assertPayYearsOpen([
      { personId: existing.person_id, taxYear: existing.tax_year },
      { personId: w2.personId, taxYear: w2.columns.tax_year },
    ]);
    const other = await sameIdentity(w2, existing.id);
    if (other !== undefined) throw w2AlreadyRecorded(other);
    try {
      await withSavepoint(() =>
        getDb()
          .updateTable('w2s')
          .set({ ...w2.columns, person_id: w2.personId, employer_id: w2.employerId, updated_by_user_id: actor.userId })
          .where('id', '=', existing.id)
          .execute(),
      );
    } catch (err) {
      // Another request gave a W-2 this identity since the check above.
      if (violates(err, 'unique', IDENTITY_KEY)) {
        const raced = await sameIdentity(w2, existing.id);
        if (raced !== undefined) throw w2AlreadyRecorded(raced);
      }
      throw err;
    }
    await getDb().deleteFrom('w2_lines').where('w2_id', '=', existing.id).execute();
    await insertLines(existing.id, w2.lines);
    logger.info({ w2Id: existing.id, lines: w2.lines.length }, 'W-2 replaced');
    return w2ById(existing.id);
  });
}

/** A W-2's documents (the form, or its W-2c): services/attachments/documents.ts, routes/documents.ts. */
export const W2_DOCUMENTS: DocumentRecord = { column: 'w2_id', notFound: w2NotFound, noun: 'W-2', logKey: 'w2Id' };

/**
 * DELETE /api/w2s/:uuid, in the caller's transaction: the W-2, with its lines and its attachments'
 * rows. Answers the attachments' stored file names, for the caller to remove once this has
 * committed (deleteWithDocuments).
 */
export async function deleteW2(uuid: string): Promise<string[]> {
  const w2 = await lockedW2(uuid);
  await assertPayYearsOpen([{ personId: w2.person_id, taxYear: w2.tax_year }]);
  const files = await documentFileNames(W2_DOCUMENTS, w2.id);
  await getDb().deleteFrom('w2s').where('id', '=', w2.id).execute();
  logger.info({ w2Id: w2.id, attachments: files.length }, 'W-2 deleted');
  return files;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** The W-2s `ids` name, as a list shows them, in the order of `ids`; with their notes, for {@link w2ById}. */
async function listItems(ids: readonly number[]): Promise<Array<W2ListItem & { id: number; notes: string | null }>> {
  if (ids.length === 0) return [];
  const rows = await getDb()
    .selectFrom('w2s as w')
    .innerJoin('household_people as hp', 'hp.id', 'w.person_id')
    .innerJoin('employers as e', 'e.id', 'w.employer_id')
    .select([
      'w.id',
      'w.uuid',
      'hp.uuid as person_uuid',
      'hp.name as person_name',
      'e.uuid as employer_uuid',
      'e.name as employer_name',
      'e.ein as employer_record_ein',
      'w.tax_year',
      'w.sequence',
      'w.employer_ein',
      'w.corrected',
      'w.wages',
      'w.federal_income_tax',
      'w.social_security_wages',
      'w.social_security_tax',
      'w.medicare_wages',
      'w.medicare_tax',
      'w.social_security_tips',
      'w.allocated_tips',
      'w.dependent_care_benefits',
      'w.nonqualified_plans',
      'w.statutory_employee',
      'w.retirement_plan',
      'w.third_party_sick_pay',
      'w.notes',
      'w.created_at',
      'w.updated_at',
    ])
    .select((eb) => [
      eb.selectFrom('w2_lines as l').whereRef('l.w2_id', '=', 'w.id').select(sql<number>`count(*)::int`.as('n')).as('line_count'),
      eb.selectFrom('attachments as a').whereRef('a.w2_id', '=', 'w.id').select(sql<number>`count(*)::int`.as('n')).as('attachment_count'),
    ])
    .where('w.id', 'in', [...ids])
    .execute();
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    if (!row) return [];
    return [
      {
        id,
        uuid: row.uuid,
        person: { uuid: row.person_uuid, name: row.person_name },
        employer: { uuid: row.employer_uuid, name: row.employer_name, ein: row.employer_record_ein },
        tax_year: row.tax_year,
        sequence: row.sequence,
        employer_ein: row.employer_ein,
        corrected: row.corrected,
        ...(Object.fromEntries(AMOUNT_FIELDS.map((field) => [field, amount(row[field])])) as Record<W2AmountBox, number>),
        statutory_employee: row.statutory_employee,
        retirement_plan: row.retirement_plan,
        third_party_sick_pay: row.third_party_sick_pay,
        line_count: row.line_count ?? 0,
        attachment_count: row.attachment_count ?? 0,
        created_at: row.created_at.toISOString(),
        updated_at: row.updated_at.toISOString(),
        notes: row.notes,
      },
    ];
  });
}

/** A line row as the answers carry it, by its box. */
function lineAnswer(row: {
  uuid: string;
  position: number;
  box: string;
  code: string | null;
  label: string | null;
  amount: string | null;
  state: string | null;
  employer_state_id: string | null;
  state_wages: string | null;
  state_income_tax: string | null;
  local_wages: string | null;
  local_income_tax: string | null;
  locality: string | null;
}): W2LineResponse {
  const base = { uuid: row.uuid, position: row.position };
  const box = w2LineBox.parse(row.box);
  switch (box) {
    case w2LineBox.enum.box_12:
      return { ...base, box, code: w2Box12Code.parse(row.code), amount: amount(required(row.amount, 'amount')) };
    case w2LineBox.enum.box_14:
      return { ...base, box, label: required(row.label, 'label'), amount: amount(required(row.amount, 'amount')) };
    case w2LineBox.enum.state_local:
      return {
        ...base,
        box,
        state: row.state,
        employer_state_id: row.employer_state_id,
        state_wages: nullableAmount(row.state_wages),
        state_income_tax: nullableAmount(row.state_income_tax),
        local_wages: nullableAmount(row.local_wages),
        local_income_tax: nullableAmount(row.local_income_tax),
        locality: row.locality,
      };
  }
}

/** One W-2, whole: its lines in their order, and its documents, newest first. */
async function w2ById(id: number): Promise<W2Response> {
  const [item] = await listItems([id]);
  if (!item) throw w2NotFound();
  const lines = await getDb()
    .selectFrom('w2_lines')
    .select(['uuid', 'position', 'box', 'code', 'label', 'amount', 'state', 'employer_state_id', 'state_wages', 'state_income_tax', 'local_wages', 'local_income_tax', 'locality'])
    .where('w2_id', '=', id)
    .orderBy('position')
    .orderBy('id')
    .execute();
  const { id: _id, ...w2 } = item;
  return { ...w2, lines: lines.map(lineAnswer), attachments: await listDocuments(W2_DOCUMENTS, id) };
}

/** The id of the W-2 `uuid` names, or 404. */
export async function w2IdByUuid(uuid: string): Promise<number> {
  const row = await getDb().selectFrom('w2s').select('id').where('uuid', '=', uuid).executeTakeFirst();
  if (!row) throw w2NotFound();
  return row.id;
}

/** GET /api/w2s/:uuid. */
export async function getW2(uuid: string): Promise<W2Response> {
  return w2ById(await w2IdByUuid(uuid));
}

/** The W-2s a list's filters leave, on w2s `w` alone: a person's or an employer's as `… IN (SELECT id …)`, a year or a range of years. */
function filtered(query: W2SummaryQuery & Partial<Pick<W2ListQuery, 'year' | 'from_year' | 'to_year'>>) {
  let q = getDb().selectFrom('w2s as w');
  if (query.person !== undefined) q = q.where('w.person_id', 'in', getDb().selectFrom('household_people').select('id').where('uuid', '=', query.person));
  if (query.employer !== undefined) q = q.where('w.employer_id', 'in', getDb().selectFrom('employers').select('id').where('uuid', '=', query.employer));
  if (query.year !== undefined) q = q.where('w.tax_year', '=', query.year);
  if (query.from_year !== undefined) q = q.where('w.tax_year', '>=', query.from_year);
  if (query.to_year !== undefined) q = q.where('w.tax_year', '<=', query.to_year);
  return q;
}

/**
 * GET /api/w2s: a page, newest tax year first, then by person, employer and sequence (the page
 * chosen from w2s alone, then its names and counts).
 */
export async function listW2s(query: W2ListQuery): Promise<W2ListResponse> {
  const count = await filtered(query).select(sql<number>`count(*)::int`.as('total')).executeTakeFirst();
  const page = await filtered(query)
    .select('w.id')
    .orderBy('w.tax_year', 'desc')
    .orderBy('w.person_id')
    .orderBy('w.employer_id')
    .orderBy('w.sequence')
    .orderBy('w.id')
    .limit(query.limit)
    .offset((query.page - 1) * query.limit)
    .execute();
  const items = await listItems(page.map((row) => row.id));
  return {
    w2s: items.map(({ id: _id, notes: _notes, ...item }) => item),
    pagination: { page: query.page, limit: query.limit, total: count?.total ?? 0 },
  };
}

/**
 * GET /api/w2s/summary: each tax year with a W-2, oldest first, its W-2s added up (one query,
 * grouped by year): their count, box 1, box 2, and box 1 of those whose box 2 isn't 0, which the
 * withholding rate reads.
 */
export async function w2Summary(query: W2SummaryQuery): Promise<W2SummaryResponse> {
  const rows = await filtered(query)
    .select([
      'w.tax_year',
      sql<number>`count(*)::int`.as('w2_count'),
      sql<string>`sum(w.wages)`.as('wages'),
      sql<string>`sum(w.federal_income_tax)`.as('federal_income_tax'),
      sql<string>`coalesce(sum(w.wages) FILTER (WHERE w.federal_income_tax <> 0), 0)`.as('wages_with_federal_tax'),
    ])
    .groupBy('w.tax_year')
    .orderBy('w.tax_year')
    .execute();
  return {
    years: rows.map((row) => ({
      tax_year: row.tax_year,
      w2_count: row.w2_count,
      wages: amount(row.wages),
      federal_income_tax: amount(row.federal_income_tax),
      wages_with_federal_tax: amount(row.wages_with_federal_tax),
    })),
  };
}
