import { sql } from 'kysely';
import {
  DOCUMENT_FOLDER_MAX_DEPTH,
  TAX_FORMS_MAX,
  TAX_PAYMENTS_MAX,
  estimateYears,
  householdRelationship,
  taxFilingStatus,
  taxReturnStatus,
  type TaxFilingCreateBody,
  type TaxFilingDetail,
  type TaxFilingList,
  type TaxFilingSummary,
  type TaxFilingUpdateBody,
  type TaxFormAnswer,
  type TaxFormBody,
  type TaxJurisdiction,
  type TaxPaymentBody,
  type TaxPaymentCandidates,
  type TaxReturnAnswer,
  type TaxReturnBody,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { appToday } from '../../utils/appDate.js';
import { violates } from '../../utils/errors.js';
import { containsPattern } from '../../utils/likePattern.js';
import { createLogger } from '../../utils/logger.js';
import { centsToAmount, centsToNumber, invalidAmountAnswer, numericToCents, readCents } from '../../utils/money.js';
import { listDocuments, type DocumentRecord } from '../attachments/documents.js';
import { TaxFilingError, invalidReference, taxFilingNotFound, taxFormNotFound, taxPaymentLinked, taxPaymentNotFound, taxYearExists, tooManyForms, tooManyPayments } from './TaxFilingError.js';
import { TaxEstimator } from './estimate.js';
import { readFilings, type FilingRow, type ReturnRow } from './filingRows.js';
import { formsOf } from './forms.js';
import type { TaxPerson } from './pay.js';
import { paymentCandidates } from './records.js';

const logger = createLogger({ service: 'TaxFilingService' });

/**
 * A ledger's tax filings (/api/tax-filings): each year's returns, payments, forms and documents, and
 * its tax estimate. Shared household data on the request's tenant transaction (getDb(), RLS). The
 * estimate and the forms to expect are worked out when read (estimate.ts, forms.ts), never stored.
 * A write locks its filing's row first.
 */

/** Who writes, for the audit columns. */
export interface TaxFilingActor {
  userId: number;
}

export const TAX_FILING_DOCUMENTS: DocumentRecord = { kind: 'tax_filing', notFound: taxFilingNotFound, noun: 'Tax filing', logKey: 'taxFilingId' };

/** The most documents and transactions offered. */
const SUGGESTED_DOCUMENTS = 20;
const PAYMENT_CANDIDATES = 50;

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const householdPeople = (): Promise<TaxPerson[]> =>
  getDb().selectFrom('household_people').select(['id', 'uuid', 'name', 'birth_date', 'relationship']).orderBy('id').execute();

const dollars = (cents: number | null): number | null => (cents === null ? null : centsToNumber(cents));

const returnAnswer = (row: ReturnRow): TaxReturnAnswer => ({
  jurisdiction: row.jurisdiction,
  status: row.status,
  filed_on: row.filed_on,
  adjusted_gross_income: dollars(row.adjusted_gross_income),
  taxable_income: dollars(row.taxable_income),
  total_tax: dollars(row.total_tax),
  total_payments: dollars(row.total_payments),
  refund: dollars(row.refund),
  effective_tax_rate_percent: row.effective_tax_rate_percent,
});

const yearsToEstimate = (today: string, filings: readonly FilingRow[]): [number, number] =>
  estimateYears(
    today,
    filings.filter((filing) => filing.returns.some((one) => one.jurisdiction === 'federal' && one.status === taxReturnStatus.enum.filed)).map((filing) => filing.tax_year),
  );

/** What a new year starts with: the latest filing's settings, else a joint return for a household with a spouse, else the member's own. */
function defaultsFor(filings: readonly FilingRow[], people: readonly TaxPerson[]): TaxFilingList['defaults'] {
  const latest = filings[0];
  if (latest) {
    const { filing_status, person, state, state_rate_percent, filers_65, children } = latest;
    return { filing_status, person_uuid: person?.uuid ?? null, state, state_rate_percent, filers_65, children };
  }
  const married = people.some((person) => person.relationship === householdRelationship.enum.spouse);
  const self = people.find((person) => person.relationship === householdRelationship.enum.self);
  return {
    filing_status: married ? taxFilingStatus.enum.married : taxFilingStatus.enum.single,
    person_uuid: married ? null : (self?.uuid ?? null),
    state: null,
    state_rate_percent: null,
    filers_65: 0,
    children: 0,
  };
}

const missing = (forms: readonly TaxFormAnswer[]): number => forms.filter((form) => form.status === 'expected').length;

/** GET /api/tax-filings. */
export async function listTaxFilings(): Promise<TaxFilingList> {
  const today = await appToday();
  const filings = await readFilings();
  const people = await householdPeople();
  const years = yearsToEstimate(today, filings);
  const forms = await formsOf(filings, people);
  const estimator = new TaxEstimator(filings, people, today);
  const summaries: TaxFilingSummary[] = [];
  for (const filing of filings) {
    const estimate = years.includes(filing.tax_year) ? await estimator.estimate(filing) : null;
    const shown = estimate?.without_vests ?? null; // vests to come are not the household’s yet, as on the filing's page
    summaries.push({
      uuid: filing.uuid,
      tax_year: filing.tax_year,
      filing_status: filing.filing_status,
      state: filing.state,
      returns: filing.returns.map(returnAnswer),
      forms_missing: missing(forms.get(filing.id) ?? []),
      estimate: shown && { federal: shown.refund, state: shown.state.method === 'none' ? null : shown.state.refund },
    });
  }
  return { today, estimate_years: years, filings: summaries, defaults: defaultsFor(filings, people) };
}

/**
 * The documents of the year in Taxes, and its W-2s', that aren't on the filing. One in a year's folder
 * (Taxes › 2026, or a folder in it) is that year's, and so is one in Taxes whose name or folder's has
 * the year (a 2025 form filed under 2026, when it came).
 */
async function suggestedDocuments(filing: FilingRow): Promise<TaxFilingDetail['suggested_documents']> {
  const year = containsPattern(String(filing.tax_year));
  const { rows } = await sql<TaxFilingDetail['suggested_documents'][number]>`
    WITH RECURSIVE taxes(id, year, depth) AS (
        SELECT id, NULL::text, 1 FROM document_folders WHERE default_key = 'taxes'
      UNION ALL
        SELECT f.id, COALESCE(taxes.year, CASE WHEN f.name ~ '^(19|20)[0-9]{2}$' THEN f.name::text END), taxes.depth + 1
          FROM document_folders f JOIN taxes ON f.parent_id = taxes.id WHERE taxes.depth < ${DOCUMENT_FOLDER_MAX_DEPTH}
    )
    SELECT a.uuid, a.name, a.file_extension, f.name AS folder_name
      FROM attachments a
      LEFT JOIN document_folders f ON f.id = a.folder_id
      LEFT JOIN taxes ON taxes.id = a.folder_id
     WHERE (taxes.year = ${String(filing.tax_year)}
         OR (taxes.id IS NOT NULL AND (a.name LIKE ${year} OR a.original_filename LIKE ${year} OR f.name LIKE ${year}))
         OR EXISTS (SELECT 1 FROM attachment_links l JOIN w2s w ON w.id = l.w2_id WHERE l.attachment_id = a.id AND w.tax_year = ${filing.tax_year}))
       AND NOT EXISTS (SELECT 1 FROM attachment_links l WHERE l.attachment_id = a.id AND l.tax_filing_id = ${filing.id})
     ORDER BY a.name, a.id
     LIMIT ${SUGGESTED_DOCUMENTS}
  `.execute(getDb());
  return rows;
}

/** GET /api/tax-filings/:uuid, and what every write but a delete answers. */
export async function getTaxFiling(uuid: string): Promise<TaxFilingDetail> {
  const filings = await readFilings();
  const filing = filings.find((one) => one.uuid === uuid.toLowerCase());
  if (!filing) throw taxFilingNotFound();
  const today = await appToday();
  const people = await householdPeople();
  return {
    today,
    filing: {
      uuid: filing.uuid,
      tax_year: filing.tax_year,
      filing_status: filing.filing_status,
      state: filing.state,
      person: filing.person && { uuid: filing.person.uuid, name: filing.person.name },
      state_rate_percent: filing.state_rate_percent,
      filers_65: filing.filers_65,
      children: filing.children,
      notes: filing.notes,
      amounts: Object.fromEntries([...filing.amounts].map(([line, cents]) => [line, centsToNumber(cents)])),
      created_at: filing.created_at.toISOString(),
      updated_at: filing.updated_at.toISOString(),
    },
    returns: filing.returns.map(returnAnswer),
    payments: filing.payments.map(({ cents, ...payment }) => ({ ...payment, amount: centsToNumber(cents) })),
    forms: (await formsOf([filing], people)).get(filing.id) ?? [],
    estimate: await new TaxEstimator(filings, people, today).estimate(filing),
    attachments: await listDocuments(TAX_FILING_DOCUMENTS, filing.id),
    suggested_documents: await suggestedDocuments(filing),
  };
}

/** GET /api/tax-filings/:uuid/payment-candidates. */
export async function taxPaymentCandidates(uuid: string): Promise<TaxPaymentCandidates> {
  const filing = await getDb().selectFrom('tax_filings').select('tax_year').where('uuid', '=', uuid).executeTakeFirst();
  if (!filing) throw taxFilingNotFound();
  const rows = await paymentCandidates(filing.tax_year, PAYMENT_CANDIDATES);
  return { transactions: rows.map((row) => ({ ...row, amount: centsToNumber(numericToCents(row.amount)) })) };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/** An amount the body sent, as text for its NUMERIC column, or 400 INVALID_AMOUNT naming the field. */
function amountText(value: number | string, field: string): string {
  const read = readCents(value);
  if ('cents' in read) return centsToAmount(read.cents);
  const { error, code } = invalidAmountAnswer(field, read.problem);
  throw new TaxFilingError(400, code, error, { field });
}
const nullableAmountText = (value: number | string | null, field: string): string | null => (value === null ? null : amountText(value, field));

/** The filing a uuid names, locked to change it, or 404. */
async function lockedFiling(uuid: string): Promise<{ id: number; tax_year: number }> {
  const row = await getDb().selectFrom('tax_filings').select(['id', 'tax_year']).where('uuid', '=', uuid).forUpdate().executeTakeFirst();
  if (!row) throw taxFilingNotFound();
  return row;
}

/** Marks the filing changed by `actor`: a write of what hangs off it is a change of it. */
const touch = (id: number, actor: TaxFilingActor) => getDb().updateTable('tax_filings').set({ updated_by_user_id: actor.userId }).where('id', '=', id).execute();

async function settingsColumns(body: TaxFilingUpdateBody) {
  let personId: number | null = null;
  if (body.person_uuid !== null) {
    const person = await getDb().selectFrom('household_people').select('id').where('uuid', '=', body.person_uuid).forKeyShare().executeTakeFirst();
    if (!person) throw invalidReference('person_uuid', 'household person');
    personId = person.id;
  }
  return {
    filing_status: body.filing_status,
    person_id: personId,
    state: body.state,
    state_rate_percent: body.state_rate_percent === null ? null : body.state_rate_percent.toFixed(3),
    filers_65: body.filers_65,
    children: body.children,
    notes: body.notes,
  };
}

async function writeAmounts(filingId: number, amounts: TaxFilingUpdateBody['amounts']): Promise<void> {
  await getDb().deleteFrom('tax_filing_amounts').where('tax_filing_id', '=', filingId).execute();
  const rows = Object.entries(amounts).map(([line, amount]) => ({ tax_filing_id: filingId, line, amount: amountText(amount, `amounts.${line}`) }));
  if (rows.length > 0) await getDb().insertInto('tax_filing_amounts').values(rows).execute();
}

/** POST /api/tax-filings: 409 TAX_YEAR_EXISTS, with its uuid, when the year is begun already. */
export async function createTaxFiling(body: TaxFilingCreateBody, actor: TaxFilingActor): Promise<TaxFilingDetail> {
  const columns = await settingsColumns(body);
  const filing = await getDb()
    .insertInto('tax_filings')
    .values({ ...columns, tax_year: body.tax_year, created_by_user_id: actor.userId, updated_by_user_id: actor.userId })
    .onConflict((oc) => oc.columns(['tenant_id', 'tax_year']).doNothing())
    .returning(['id', 'uuid'])
    .executeTakeFirst();
  if (!filing) {
    const there = await getDb().selectFrom('tax_filings').select('uuid').where('tax_year', '=', body.tax_year).executeTakeFirst();
    throw taxYearExists(body.tax_year, there?.uuid);
  }
  await writeAmounts(filing.id, body.amounts);
  logger.info({ taxFilingId: filing.id, taxYear: body.tax_year }, 'Tax filing created');
  return getTaxFiling(filing.uuid);
}

/** PUT /api/tax-filings/:uuid: how it files and the typed figures, replaced whole. */
export async function updateTaxFiling(uuid: string, body: TaxFilingUpdateBody, actor: TaxFilingActor): Promise<TaxFilingDetail> {
  const { id } = await lockedFiling(uuid);
  await getDb().updateTable('tax_filings').set({ ...(await settingsColumns(body)), updated_by_user_id: actor.userId }).where('id', '=', id).execute();
  await writeAmounts(id, body.amounts);
  logger.info({ taxFilingId: id }, 'Tax filing replaced');
  return getTaxFiling(uuid);
}

/** DELETE /api/tax-filings/:uuid: the filing with its returns, payments and marked forms. Its documents and transactions stay. */
export async function deleteTaxFiling(uuid: string): Promise<void> {
  const { id } = await lockedFiling(uuid);
  await getDb().deleteFrom('tax_filings').where('id', '=', id).execute();
  logger.info({ taxFilingId: id }, 'Tax filing deleted');
}

/** PUT /api/tax-filings/:uuid/returns/federal, …/state: the return filed or extended, replaced whole. */
export async function setTaxReturn(uuid: string, jurisdiction: TaxJurisdiction, body: TaxReturnBody, actor: TaxFilingActor): Promise<TaxFilingDetail> {
  const { id } = await lockedFiling(uuid);
  const columns = {
    status: body.status,
    filed_on: body.filed_on,
    adjusted_gross_income: nullableAmountText(body.adjusted_gross_income, 'adjusted_gross_income'),
    taxable_income: nullableAmountText(body.taxable_income, 'taxable_income'),
    total_tax: nullableAmountText(body.total_tax, 'total_tax'),
    total_payments: nullableAmountText(body.total_payments, 'total_payments'),
    refund: nullableAmountText(body.refund, 'refund'),
    effective_tax_rate_percent: body.effective_tax_rate_percent,
  };
  await getDb()
    .insertInto('tax_returns')
    .values({ tax_filing_id: id, jurisdiction, ...columns })
    .onConflict((oc) => oc.columns(['tenant_id', 'tax_filing_id', 'jurisdiction']).doUpdateSet(columns))
    .execute();
  await touch(id, actor);
  logger.info({ taxFilingId: id, jurisdiction, status: body.status }, 'Tax return recorded');
  return getTaxFiling(uuid);
}

/** DELETE …/returns/federal, …/state: not filed after all. */
export async function deleteTaxReturn(uuid: string, jurisdiction: TaxJurisdiction, actor: TaxFilingActor): Promise<TaxFilingDetail> {
  const { id } = await lockedFiling(uuid);
  await getDb().deleteFrom('tax_returns').where('tax_filing_id', '=', id).where('jurisdiction', '=', jurisdiction).execute();
  await touch(id, actor);
  logger.info({ taxFilingId: id, jurisdiction }, 'Tax return taken off');
  return getTaxFiling(uuid);
}

/** A payment's columns; its transaction is no other payment's (409 TAX_PAYMENT_LINKED). */
async function paymentColumns(body: TaxPaymentBody, self: string | null) {
  let transactionId: number | null = null;
  if (body.transaction_uuid !== null) {
    const transaction = await getDb().selectFrom('transactions').select('id').where('uuid', '=', body.transaction_uuid).forKeyShare().executeTakeFirst();
    if (!transaction) throw invalidReference('transaction_uuid', 'transaction');
    const other = await getDb()
      .selectFrom('tax_payments as p')
      .innerJoin('tax_filings as f', 'f.id', 'p.tax_filing_id')
      .select('f.tax_year')
      .where('p.transaction_id', '=', transaction.id)
      .$if(self !== null, (q) => q.where('p.uuid', '!=', self ?? ''))
      .executeTakeFirst();
    if (other) throw taxPaymentLinked(other.tax_year);
    transactionId = transaction.id;
  }
  return { jurisdiction: body.jurisdiction, kind: body.kind, paid_on: body.paid_on, amount: amountText(body.amount, 'amount'), transaction_id: transactionId };
}

/** Another request linked the transaction since it was checked: the same 409. */
async function linkedOnce<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (violates(err, 'unique', 'tax_payments_transaction_key')) throw taxPaymentLinked();
    throw err;
  }
}

const countOf = async (table: 'tax_payments' | 'tax_forms', filingId: number): Promise<number> => {
  const row = await getDb().selectFrom(table).select((eb) => eb.fn.countAll<string>().as('n')).where('tax_filing_id', '=', filingId).executeTakeFirstOrThrow();
  return Number(row.n);
};

/** POST …/payments. */
export async function addTaxPayment(uuid: string, body: TaxPaymentBody, actor: TaxFilingActor): Promise<TaxFilingDetail> {
  const { id } = await lockedFiling(uuid);
  if ((await countOf('tax_payments', id)) >= TAX_PAYMENTS_MAX) throw tooManyPayments();
  const columns = await paymentColumns(body, null);
  await linkedOnce(() => getDb().insertInto('tax_payments').values({ tax_filing_id: id, ...columns }).execute());
  await touch(id, actor);
  logger.info({ taxFilingId: id, kind: body.kind }, 'Tax payment recorded');
  return getTaxFiling(uuid);
}

/** PUT …/payments/:paymentUuid. */
export async function updateTaxPayment(uuid: string, paymentUuid: string, body: TaxPaymentBody, actor: TaxFilingActor): Promise<TaxFilingDetail> {
  const { id } = await lockedFiling(uuid);
  const payment = await getDb().selectFrom('tax_payments').select(['id', 'uuid']).where('uuid', '=', paymentUuid).where('tax_filing_id', '=', id).executeTakeFirst();
  if (!payment) throw taxPaymentNotFound();
  const columns = await paymentColumns(body, payment.uuid);
  await linkedOnce(() => getDb().updateTable('tax_payments').set(columns).where('id', '=', payment.id).execute());
  await touch(id, actor);
  logger.info({ taxFilingId: id, taxPaymentId: payment.id }, 'Tax payment replaced');
  return getTaxFiling(uuid);
}

/** DELETE …/payments/:paymentUuid: the record of it; its transaction stays. */
export async function deleteTaxPayment(uuid: string, paymentUuid: string, actor: TaxFilingActor): Promise<TaxFilingDetail> {
  const { id } = await lockedFiling(uuid);
  const deleted = await getDb().deleteFrom('tax_payments').where('uuid', '=', paymentUuid).where('tax_filing_id', '=', id).returning('id').executeTakeFirst();
  if (!deleted) throw taxPaymentNotFound();
  await touch(id, actor);
  logger.info({ taxFilingId: id, taxPaymentId: deleted.id }, 'Tax payment deleted');
  return getTaxFiling(uuid);
}

/** PUT …/forms: an account's form marked (the same one again replaces its mark), or one added from an issuer typed. */
export async function setTaxForm(uuid: string, body: TaxFormBody, actor: TaxFilingActor): Promise<TaxFilingDetail> {
  const { id } = await lockedFiling(uuid);
  let accountId: number | null = null;
  if (body.account_uuid !== null) {
    const account = await getDb().selectFrom('accounts').select('id').where('uuid', '=', body.account_uuid).forKeyShare().executeTakeFirst();
    if (!account) throw invalidReference('account_uuid', 'account');
    accountId = account.id;
  }
  const columns = { form: body.form, account_id: accountId, issuer: body.issuer, status: body.status };
  // The filing's row is locked, so no other request marks this one meanwhile.
  const marked = accountId === null ? undefined : await getDb().selectFrom('tax_forms').select(['id', 'uuid']).where('tax_filing_id', '=', id).where('account_id', '=', accountId).where('form', '=', body.form).executeTakeFirst();
  const named = body.uuid === undefined ? marked : await getDb().selectFrom('tax_forms').select(['id', 'uuid']).where('tax_filing_id', '=', id).where('uuid', '=', body.uuid).executeTakeFirst();
  if (body.uuid !== undefined && !named) throw taxFormNotFound();
  if (named) {
    // One changed into a form that is marked already takes its place.
    if (marked && marked.id !== named.id) await getDb().deleteFrom('tax_forms').where('id', '=', marked.id).execute();
    await getDb().updateTable('tax_forms').set(columns).where('id', '=', named.id).execute();
  } else {
    if ((await countOf('tax_forms', id)) >= TAX_FORMS_MAX) throw tooManyForms();
    await getDb().insertInto('tax_forms').values({ tax_filing_id: id, ...columns }).execute();
  }
  await touch(id, actor);
  logger.info({ taxFilingId: id, form: body.form, status: body.status }, 'Tax form marked');
  return getTaxFiling(uuid);
}

/** DELETE …/forms/:formUuid: its mark taken off; one an account is known to send is expected again. */
export async function deleteTaxForm(uuid: string, formUuid: string, actor: TaxFilingActor): Promise<TaxFilingDetail> {
  const { id } = await lockedFiling(uuid);
  const deleted = await getDb().deleteFrom('tax_forms').where('uuid', '=', formUuid).where('tax_filing_id', '=', id).returning('id').executeTakeFirst();
  if (!deleted) throw taxFormNotFound();
  await touch(id, actor);
  logger.info({ taxFilingId: id, taxFormId: deleted.id }, 'Tax form mark deleted');
  return getTaxFiling(uuid);
}
