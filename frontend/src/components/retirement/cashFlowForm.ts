import { type CashFlowEndKind, type CashFlowStartKind, type RetirementCashFlow, type RetirementCashFlowUpdateInput, type RetirementModelPerson } from '@nuggets/shared';
import { createDefaultCashFlowForm, type CashFlowFormData } from '../../types/forms';
import { amountText, numberOf } from './formParts';
import { addMonthsToDay } from './retirementText';

/** A cash flow's body with every field it has (a scenario's change sends only those that differ: bodyToSend). */
export type CashFlowBody = { [K in keyof Omit<RetirementCashFlowUpdateInput, 'excluded' | 'if_updated_at'>]-?: Exclude<RetirementCashFlowUpdateInput[K], undefined> };

/**
 * A cash flow's form from its row, and its body from the form. People are uuids in the form
 * ('household' for the household's retirement, 'none' for no owner) and ids in the row.
 */

export interface PersonIds {
  uuidOf: (id: number | null) => string | null;
  idOf: (uuid: string) => number | null;
}

const text = (value: number | string | null | undefined): string => (value === null || value === undefined ? '' : String(Number(value)));

export function cashFlowForm(row: RetirementCashFlow, ids: PersonIds): CashFlowFormData {
  return {
    name: row.name,
    direction: row.direction,
    kind: row.kind,
    amount: Number(row.amount),
    frequency: row.frequency,
    repeats: row.every_n_years !== null,
    every_n_years: text(row.every_n_years),
    start_kind: row.start_kind,
    start_person: ids.uuidOf(row.start_person_id) ?? 'household',
    start_age_years: text(row.start_age_years),
    start_date: row.start_date ?? '',
    end_kind: row.end_kind,
    end_person: ids.uuidOf(row.end_person_id) ?? 'household',
    end_age_years: text(row.end_age_years),
    end_date: row.end_date ?? '',
    inflation_class: row.inflation_class,
    cola_percent: text(row.cola_percent),
    essential: row.essential,
    taxable: row.taxable,
    owner_person: ids.uuidOf(row.owner_person_id) ?? 'none',
    survivor_percent: text(row.survivor_percent),
  };
}

/** Whether a flow can have a survivor share: a pension or annuity coming in. */
export const hasSurvivorShare = (form: Pick<CashFlowFormData, 'direction' | 'kind'>): boolean =>
  form.direction === 'income' && (form.kind === 'pension' || form.kind === 'annuity');

/** A form's person as the API takes it: 'household' (the household's retirement) and 'none' are no one. */
const personOf = (uuid: string, ids: PersonIds): number | null => (uuid === 'household' || uuid === 'none' ? null : ids.idOf(uuid));

/** A form's start or end fields (a person's uuid, an age and a date as text). */
export interface TimingForm {
  person: string;
  age_years: string;
  date: string;
}

/** A start's or an end's person, age and date as the API takes them: each only where its kind reads it. */
function timingOf(kind: string, form: TimingForm, ids: PersonIds) {
  return {
    person_id: kind === 'retirement' || kind === 'person_age' ? personOf(form.person, ids) : null,
    age_years: kind === 'person_age' ? numberOf(form.age_years) : null,
    date: kind === 'date' ? form.date || null : null,
  };
}

/** A start's whole group (what a single dialog and the bulk change both send). */
export function startGroup(kind: CashFlowStartKind, form: TimingForm, ids: PersonIds) {
  const t = timingOf(kind, form, ids);
  return { start_kind: kind, start_person_id: t.person_id, start_age_years: t.age_years, start_date: t.date };
}

/** An end's whole group. */
export function endGroup(kind: CashFlowEndKind, form: TimingForm, ids: PersonIds) {
  const t = timingOf(kind, form, ids);
  return { end_kind: kind, end_person_id: t.person_id, end_age_years: t.age_years, end_date: t.date };
}

/** A form's start or end fields, by which. */
export const timingForm = (form: Pick<CashFlowFormData, 'start_person' | 'start_age_years' | 'start_date' | 'end_person' | 'end_age_years' | 'end_date'>, which: 'start' | 'end'): TimingForm =>
  which === 'start'
    ? { person: form.start_person, age_years: form.start_age_years, date: form.start_date }
    : { person: form.end_person, age_years: form.end_age_years, date: form.end_date };

/** The timing fields' names in a form (the single dialog's and the bulk change's are the same). */
export type TimingFormField = 'start_kind' | 'start_person' | 'start_age_years' | 'start_date' | 'end_kind' | 'end_person' | 'end_age_years' | 'end_date';

/** Where a problem the shared check (cashFlowProblem) names is shown in a form. */
export const PROBLEM_FORM_FIELD: Readonly<Record<string, TimingFormField | 'every_n_years'>> = {
  every_n_years: 'every_n_years',
  start_kind: 'start_kind',
  start_person_id: 'start_person',
  start_age_years: 'start_age_years',
  start_date: 'start_date',
  end_kind: 'end_kind',
  end_person_id: 'end_person',
  end_age_years: 'end_age_years',
  end_date: 'end_date',
};

/** What a form says for a missing timing field (any other problem says its own message). */
export const MISSING_TEXT: Readonly<Partial<Record<TimingFormField, string>>> = {
  start_person: 'Choose whose age.',
  start_age_years: 'Give the age.',
  start_date: 'Give the date.',
  end_person: 'Choose whose age.',
  end_age_years: 'Give the age.',
  end_date: 'Give the date.',
};

/** The whole row the form says, as a body (every field). */
export function cashFlowBody(form: CashFlowFormData, ids: PersonIds): CashFlowBody {
  const person = (uuid: string) => personOf(uuid, ids);
  const once = form.frequency === 'once';
  const repeats = form.frequency !== 'monthly' && form.repeats;
  const endKind = once && !repeats ? 'never' : form.end_kind;
  return {
    name: form.name.trim(),
    direction: form.direction,
    kind: form.kind,
    amount: amountText(form.amount) ?? '0.00',
    frequency: form.frequency,
    every_n_years: repeats ? numberOf(form.every_n_years) : null,
    ...startGroup(form.start_kind, timingForm(form, 'start'), ids),
    ...endGroup(endKind, timingForm(form, 'end'), ids),
    inflation_class: form.inflation_class,
    cola_percent: form.direction === 'income' && form.cola_percent.trim() !== '' ? form.cola_percent.trim() : null,
    essential: form.direction === 'expense' ? form.essential : true,
    owner_person_id: person(form.owner_person),
    taxable: form.direction === 'income' ? form.taxable : true,
    survivor_percent: hasSurvivorShare(form) && form.survivor_percent.trim() !== '' ? form.survivor_percent.trim() : null,
  };
}

export interface CashFlowTemplate {
  key: string;
  label: string;
  form: CashFlowFormData;
}

/** The dialog's starting points: a pension, part-time work, college for each child, a car every N years, a home sale, an inheritance. */
export function cashFlowTemplates(people: readonly RetirementModelPerson[], today: string): CashFlowTemplate[] {
  const base = createDefaultCashFlowForm();
  const first = people.find((p) => p.in_plan)?.uuid ?? 'household';
  const inTenYears = addMonthsToDay(today, 120);
  const templates: CashFlowTemplate[] = [
    {
      key: 'pension',
      label: 'Pension',
      form: { ...base, name: 'Pension', direction: 'income', kind: 'pension', frequency: 'monthly', start_kind: 'retirement', start_person: first, owner_person: first, cola_percent: '0' },
    },
    {
      key: 'part_time',
      label: 'Part-time work',
      form: {
        ...base,
        name: 'Part-time work',
        direction: 'income',
        kind: 'part_time',
        frequency: 'monthly',
        start_kind: 'retirement',
        start_person: first,
        end_kind: 'person_age',
        end_person: first,
        end_age_years: '70',
        owner_person: first,
      },
    },
    ...people
      .filter((p) => p.relationship === 'child' || p.relationship === 'dependent')
      .map((child) => ({
        key: `college-${child.uuid}`,
        label: `College for ${child.name}`,
        form: {
          ...base,
          name: `College: ${child.name}`,
          kind: 'expense' as const,
          frequency: 'annual' as const,
          amount: 25000,
          start_kind: 'person_age' as const,
          start_person: child.uuid,
          start_age_years: '18',
          end_kind: 'person_age' as const,
          end_person: child.uuid,
          end_age_years: '22',
          inflation_class: 'education' as const,
        },
      })),
    {
      key: 'car',
      label: 'A car every few years',
      form: { ...base, name: 'Replace the car', kind: 'expense', frequency: 'once', repeats: true, every_n_years: '8', amount: 35000, start_kind: 'date', start_date: addMonthsToDay(today, 24) },
    },
    {
      key: 'home_sale',
      label: 'Home sale',
      form: { ...base, name: 'Sell the home', direction: 'income', kind: 'windfall', frequency: 'once', start_kind: 'date', start_date: inTenYears, taxable: false },
    },
    {
      key: 'inheritance',
      label: 'Inheritance',
      form: { ...base, name: 'Inheritance', direction: 'income', kind: 'windfall', frequency: 'once', start_kind: 'date', start_date: inTenYears, taxable: false },
    },
  ];
  return templates;
}
