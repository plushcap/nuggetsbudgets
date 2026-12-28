import { sql } from 'kysely';
import {
  taxFilingStatus,
  taxForm,
  taxFormStatus,
  taxJurisdiction,
  taxLine,
  taxPaymentKind,
  taxReturnStatus,
  type TaxForm,
  type TaxFormStatus,
  type TaxJurisdiction,
  type TaxLine,
  type TaxPaymentKind,
  type TaxReturnStatus,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { numericToCents } from '../../utils/money.js';

/** Reading the ledger's tax filings, a few rows a year, with everything recorded on them. Money in cents. */

export interface ReturnRow {
  jurisdiction: TaxJurisdiction;
  status: TaxReturnStatus;
  filed_on: string | null;
  adjusted_gross_income: number | null;
  taxable_income: number | null;
  total_tax: number | null;
  total_payments: number | null;
  refund: number | null;
  effective_tax_rate_percent: number | null;
}

export interface PaymentRow {
  uuid: string;
  jurisdiction: TaxJurisdiction;
  kind: TaxPaymentKind;
  paid_on: string;
  cents: number;
  transaction: { uuid: string; transaction_date: string; name: string | null } | null;
}

export interface FormRow {
  uuid: string;
  form: TaxForm;
  account: { id: number; uuid: string; name: string } | null;
  issuer: string | null;
  status: TaxFormStatus;
}

export interface FilingRow {
  id: number;
  uuid: string;
  tax_year: number;
  filing_status: 'married' | 'single';
  person: { id: number; uuid: string; name: string } | null;
  state: string | null;
  state_rate_percent: number | null;
  filers_65: number;
  children: number;
  notes: string | null;
  created_at: Date;
  updated_at: Date;
  amounts: Map<TaxLine, number>;
  returns: ReturnRow[];
  payments: PaymentRow[];
  forms: FormRow[];
}

const nullableCents = (value: string | null): number | null => (value === null ? null : numericToCents(value));

/** Every filing of the ledger, the latest year first. */
export async function readFilings(): Promise<FilingRow[]> {
  const db = getDb();
  const filings = await db
    .selectFrom('tax_filings as f')
    .leftJoin('household_people as p', 'p.id', 'f.person_id')
    .select(['f.id', 'f.uuid', 'f.tax_year', 'f.filing_status', 'f.state', 'f.state_rate_percent', 'f.filers_65', 'f.children', 'f.notes', 'f.created_at', 'f.updated_at', 'p.id as person_id', 'p.uuid as person_uuid', 'p.name as person_name'])
    .orderBy('f.tax_year', 'desc')
    .execute();
  if (filings.length === 0) return [];
  const amounts = await db.selectFrom('tax_filing_amounts').select(['tax_filing_id', 'line', 'amount']).execute();
  const returns = await db.selectFrom('tax_returns').selectAll().orderBy('jurisdiction').execute();
  const payments = await db
    .selectFrom('tax_payments as p')
    .leftJoin('transactions as t', 't.id', 'p.transaction_id')
    .leftJoin('merchants as m', 'm.id', 't.merchant_id')
    .select(['p.tax_filing_id', 'p.uuid', 'p.jurisdiction', 'p.kind', 'p.paid_on', 'p.amount', 't.uuid as transaction_uuid', 't.transaction_date'])
    .select(sql<string | null>`COALESCE(m.name, t.description)`.as('transaction_name'))
    .orderBy('p.paid_on')
    .orderBy('p.id')
    .execute();
  const forms = await db
    .selectFrom('tax_forms as f')
    .leftJoin('accounts as a', 'a.id', 'f.account_id')
    .select(['f.tax_filing_id', 'f.uuid', 'f.form', 'f.issuer', 'f.status', 'a.id as account_id', 'a.uuid as account_uuid', 'a.name as account_name'])
    .orderBy('f.id')
    .execute();

  const of = <T extends { tax_filing_id: number }>(rows: readonly T[], id: number): T[] => rows.filter((row) => row.tax_filing_id === id);
  return filings.map((filing) => ({
    id: filing.id,
    uuid: filing.uuid,
    tax_year: filing.tax_year,
    filing_status: taxFilingStatus.parse(filing.filing_status),
    person: filing.person_id !== null && filing.person_uuid !== null ? { id: filing.person_id, uuid: filing.person_uuid, name: filing.person_name ?? '' } : null,
    state: filing.state,
    state_rate_percent: filing.state_rate_percent === null ? null : Number(filing.state_rate_percent),
    filers_65: filing.filers_65,
    children: filing.children,
    notes: filing.notes,
    created_at: filing.created_at,
    updated_at: filing.updated_at,
    amounts: new Map(of(amounts, filing.id).map((row) => [taxLine.parse(row.line), numericToCents(row.amount)])),
    returns: of(returns, filing.id).map((row) => ({
      jurisdiction: taxJurisdiction.parse(row.jurisdiction),
      status: taxReturnStatus.parse(row.status),
      filed_on: row.filed_on,
      adjusted_gross_income: nullableCents(row.adjusted_gross_income),
      taxable_income: nullableCents(row.taxable_income),
      total_tax: nullableCents(row.total_tax),
      total_payments: nullableCents(row.total_payments),
      refund: nullableCents(row.refund),
      effective_tax_rate_percent: row.effective_tax_rate_percent === null ? null : Number(row.effective_tax_rate_percent),
    })),
    payments: of(payments, filing.id).map((row) => ({
      uuid: row.uuid,
      jurisdiction: taxJurisdiction.parse(row.jurisdiction),
      kind: taxPaymentKind.parse(row.kind),
      paid_on: row.paid_on,
      cents: numericToCents(row.amount),
      transaction: row.transaction_uuid !== null && row.transaction_date !== null ? { uuid: row.transaction_uuid, transaction_date: row.transaction_date, name: row.transaction_name } : null,
    })),
    forms: of(forms, filing.id).map((row) => ({
      uuid: row.uuid,
      form: taxForm.parse(row.form),
      account: row.account_id !== null && row.account_uuid !== null ? { id: row.account_id, uuid: row.account_uuid, name: row.account_name ?? '' } : null,
      issuer: row.issuer,
      status: taxFormStatus.parse(row.status),
    })),
  }));
}
