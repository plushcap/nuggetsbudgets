import { type RetirementCashFlow, type RetirementCashFlowUpdateInput, type RetirementModelPerson } from '@nuggets/shared';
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

/** The whole row the form says, as a body (every field). */
export function cashFlowBody(form: CashFlowFormData, ids: PersonIds): CashFlowBody {
  const person = (uuid: string) => (uuid === 'household' || uuid === 'none' ? null : ids.idOf(uuid));
  const once = form.frequency === 'once';
  const repeats = form.frequency !== 'monthly' && form.repeats;
  const startKind = form.start_kind;
  const endKind = once && !repeats ? 'never' : form.end_kind;
  return {
    name: form.name.trim(),
    direction: form.direction,
    kind: form.kind,
    amount: amountText(form.amount) ?? '0.00',
    frequency: form.frequency,
    every_n_years: repeats ? numberOf(form.every_n_years) : null,
    start_kind: startKind,
    start_person_id: startKind === 'retirement' || startKind === 'person_age' ? person(form.start_person) : null,
    start_age_years: startKind === 'person_age' ? numberOf(form.start_age_years) : null,
    start_date: startKind === 'date' ? form.start_date || null : null,
    end_kind: endKind,
    end_person_id: endKind === 'retirement' || endKind === 'person_age' ? person(form.end_person) : null,
    end_age_years: endKind === 'person_age' ? numberOf(form.end_age_years) : null,
    end_date: endKind === 'date' ? form.end_date || null : null,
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
