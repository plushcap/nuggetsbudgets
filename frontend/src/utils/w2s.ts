/**
 * W-2s as the pages show and enter them: each box by its number and the IRS's name for it, the
 * form's values from a saved W-2, and the request body from the form's values.
 */
import { W2_AMOUNT_BOXES, W2_BOX12_CODE_MEANINGS, type W2AmountBox, type W2Box12Code, type W2Box13Flag, type W2ListItem, type W2Response } from '@nuggets/shared';
import type { W2CreateInput } from '../services/api';
import type { W2FormData } from '../types/forms';

/** The IRS's name for each amount box, as the form prints it. */
export const W2_BOX_NAMES: Readonly<Record<W2AmountBox, string>> = {
  wages: 'Wages, tips, other compensation',
  federal_income_tax: 'Federal income tax withheld',
  social_security_wages: 'Social security wages',
  social_security_tax: 'Social security tax withheld',
  medicare_wages: 'Medicare wages and tips',
  medicare_tax: 'Medicare tax withheld',
  social_security_tips: 'Social security tips',
  allocated_tips: 'Allocated tips',
  dependent_care_benefits: 'Dependent care benefits',
  nonqualified_plans: 'Nonqualified plans',
};

/** A box as the form labels it: "1 · Wages, tips, other compensation". */
export const boxLabel = (field: W2AmountBox): string => `${W2_AMOUNT_BOXES[field]} · ${W2_BOX_NAMES[field]}`;

/** Boxes 1-6, in the pairs the form prints them in (1 and 2, 3 and 4, 5 and 6). */
export const W2_WAGE_AND_TAX_BOXES: readonly W2AmountBox[] = ['wages', 'federal_income_tax', 'social_security_wages', 'social_security_tax', 'medicare_wages', 'medicare_tax'];

/** Boxes 7, 8, 10 and 11. */
export const W2_OTHER_BOXES: readonly W2AmountBox[] = ['social_security_tips', 'allocated_tips', 'dependent_care_benefits', 'nonqualified_plans'];

/** Box 13's checkboxes, as printed. */
export const W2_BOX13_NAMES: Readonly<Record<W2Box13Flag, string>> = {
  statutory_employee: 'Statutory employee',
  retirement_plan: 'Retirement plan',
  third_party_sick_pay: 'Third-party sick pay',
};

/** A box 12 code with what it reports: "D: Elective deferrals to a 401(k) plan". */
export const box12CodeLabel = (code: W2Box12Code): string => `${code}: ${W2_BOX12_CODE_MEANINGS[code]}`;

/** A W-2 in a sentence's words: "the 2025 W-2", "the 2025 W-2 2" for a second one from the employer. */
export const w2Name = (w2: Pick<W2ListItem, 'tax_year' | 'sequence'>): string => `${w2.tax_year} W-2${w2.sequence > 1 ? ` ${w2.sequence}` : ''}`;

/** How many lines the form holds: box 12's, box 14's and the state and local lines. */
export const formLineCount = (values: Pick<W2FormData, 'box12' | 'box14' | 'state_local'>): number => values.box12.length + values.box14.length + values.state_local.length;

/** An amount the form shows blank when the W-2 prints none (0). */
const blankForZero = (amount: number): number | null => (amount === 0 ? null : amount);

/** A saved W-2 as the edit form starts from it: each box blank where it is 0, its lines by box in their printed order. */
export function w2FormFrom(w2: W2Response): W2FormData {
  const lines = [...w2.lines].sort((a, b) => a.position - b.position);
  const amounts = Object.fromEntries((Object.keys(W2_AMOUNT_BOXES) as W2AmountBox[]).map((field) => [field, blankForZero(w2[field])])) as Record<W2AmountBox, number | null>;
  return {
    person_uuid: w2.person.uuid,
    employer_uuid: w2.employer.uuid,
    tax_year: String(w2.tax_year),
    sequence: String(w2.sequence),
    employer_ein: w2.employer_ein ?? '',
    corrected: w2.corrected,
    ...amounts,
    statutory_employee: w2.statutory_employee,
    retirement_plan: w2.retirement_plan,
    third_party_sick_pay: w2.third_party_sick_pay,
    box12: lines.flatMap((line) => (line.box === 'box_12' ? [{ code: line.code, amount: line.amount }] : [])),
    box14: lines.flatMap((line) => (line.box === 'box_14' ? [{ label: line.label, amount: line.amount }] : [])),
    state_local: lines.flatMap((line) =>
      line.box === 'state_local'
        ? [
            {
              state: line.state ?? '',
              employer_state_id: line.employer_state_id ?? '',
              state_wages: line.state_wages,
              state_income_tax: line.state_income_tax,
              local_wages: line.local_wages,
              local_income_tax: line.local_income_tax,
              locality: line.locality ?? '',
            },
          ]
        : [],
    ),
    notes: w2.notes ?? '',
  };
}

const text = (value: string): string | null => value.trim() || null;

/**
 * The request body from the form's values (POST and PUT take the same: PUT replaces every field
 * and line). A blank box is 0; the lines go as one list, box 12's, then box 14's, then the state
 * and local lines, each in the form's order. A box 12 line without a code throws: the form
 * refuses one before it builds the body.
 */
export function w2Body(values: W2FormData): W2CreateInput {
  const amounts = Object.fromEntries((Object.keys(W2_AMOUNT_BOXES) as W2AmountBox[]).map((field) => [field, values[field] ?? 0])) as Record<W2AmountBox, number>;
  return {
    person_uuid: values.person_uuid,
    employer_uuid: values.employer_uuid,
    tax_year: Number(values.tax_year.trim()),
    sequence: Number(values.sequence.trim()),
    employer_ein: text(values.employer_ein),
    corrected: values.corrected,
    ...amounts,
    statutory_employee: values.statutory_employee,
    retirement_plan: values.retirement_plan,
    third_party_sick_pay: values.third_party_sick_pay,
    notes: text(values.notes),
    lines: [
      ...values.box12.map((line, index) => {
        if (line.code === '') throw new Error(`W-2 box 12 line ${index + 1} has no code`);
        return {
          box: 'box_12' as const,
          code: line.code,
          amount: line.amount ?? 0,
        };
      }),
      ...values.box14.map((line) => ({
        box: 'box_14' as const,
        label: line.label.trim(),
        amount: line.amount ?? 0,
      })),
      ...values.state_local.map((line) => ({
        box: 'state_local' as const,
        state: text(line.state)?.toUpperCase() ?? null,
        employer_state_id: text(line.employer_state_id),
        state_wages: line.state_wages,
        state_income_tax: line.state_income_tax,
        local_wages: line.local_wages,
        local_income_tax: line.local_income_tax,
        locality: text(line.locality),
      })),
    ],
  };
}

/**
 * Where a line the server names (`lines[3].amount`, by its place in the body) is in the form: box
 * 12's lines come first, then box 14's, then the state and local lines. Undefined for a field of
 * no line.
 */
export function formLineOf(values: Pick<W2FormData, 'box12' | 'box14'>, field: string): { list: 'box12' | 'box14' | 'state_local'; index: number; key: string } | undefined {
  const found = /^lines\[(\d+)\]\.?(\w*)$/.exec(field);
  if (found?.[1] === undefined) return undefined;
  const at = Number(found[1]);
  const key = found[2] ?? '';
  if (at < values.box12.length) return { list: 'box12', index: at, key };
  if (at < values.box12.length + values.box14.length) return { list: 'box14', index: at - values.box12.length, key };
  return {
    list: 'state_local',
    index: at - values.box12.length - values.box14.length,
    key,
  };
}
