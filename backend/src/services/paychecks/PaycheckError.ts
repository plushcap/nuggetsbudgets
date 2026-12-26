import { paycheckAmount, plural } from '@nuggets/shared';
import { errorCode } from '../../utils/errors.js';
import { centsToAmount } from '../../utils/money.js';
import { DomainError } from '../domainErrors.js';

/**
 * A refusal of the paycheck services (paychecks, their categories, rules and employers): a
 * {@link DomainError}, answered by the route wrapper. The codes are PAYCHECK_ERROR_CODES in
 * @nuggets/shared, which the pages and the MCP tools branch on. A message says what people see
 * (a group, a category, a line item), naming an API field where that helps an agent.
 */
export class PaycheckError extends DomainError {}

export const paycheckNotFound = (): PaycheckError => new PaycheckError(404, 'PAYCHECK_NOT_FOUND', 'Paycheck not found');
export const employerNotFound = (): PaycheckError => new PaycheckError(404, 'NOT_FOUND', 'Employer not found');
export const categoryNotFound = (): PaycheckError => new PaycheckError(404, 'NOT_FOUND', 'Paycheck group or category not found');
export const ruleNotFound = (): PaycheckError => new PaycheckError(404, 'NOT_FOUND', 'Category rule not found');

/** A uuid the body sends that names no row of this ledger (another ledger's answers alike): 400, naming the field. */
export const invalidReference = (field: string, what: string): PaycheckError =>
  new PaycheckError(400, 'INVALID_REFERENCE', `${field} does not name ${/^[aeiou]/i.test(what) ? 'an' : 'a'} ${what} in this tenant.`, { field });

/** A field that doesn't fit the others (a group's field on a category, a merge into itself): 400, naming it. */
export const invalidPaycheckField = (field: string, message: string): PaycheckError => new PaycheckError(400, 'VALIDATION_ERROR', message, { field });

/** The line items don't add up to the gross and net pay sent: what they make, and what was sent. */
export const totalsMismatch = (expected: { grossCents: number; netCents: number }, given: { grossCents: number; netCents: number }): PaycheckError =>
  new PaycheckError(
    409,
    'PAYCHECK_TOTALS_MISMATCH',
    expected.grossCents !== given.grossCents
      ? `The line items that add to gross pay add up to ${centsToAmount(expected.grossCents)}, not the gross pay of ${centsToAmount(given.grossCents)}.`
      : `Gross pay and the line items that come off it make net pay ${centsToAmount(expected.netCents)}, not ${centsToAmount(given.netCents)}.`,
    {
      expected_gross_pay: paycheckAmount(expected.grossCents),
      expected_net_pay: paycheckAmount(expected.netCents),
      gross_pay: paycheckAmount(given.grossCents),
      net_pay: paycheckAmount(given.netCents),
    },
  );

/** Hours or a rate on a line item whose group doesn't add to gross pay. */
export const hoursNotAllowed = (field: string): PaycheckError =>
  new PaycheckError(400, 'HOURS_NOT_ALLOWED', 'Hours and a rate go only on a line item whose group adds to gross pay.', { field });

/** That person, employer, pay date and sequence are already a paycheck of this ledger. */
export const duplicatePaycheck = (uuid: string): PaycheckError =>
  new PaycheckError(
    409,
    'DUPLICATE_PAYCHECK',
    'This person already has a paycheck from this employer on that pay date with that sequence. Give a second check of the day sequence 2.',
    { uuid },
  );

/** Another person or employer on a paycheck a stock vest is linked to: that grant's vest wasn't paid by it then. */
export const paycheckPaysVest = (day: string): PaycheckError =>
  new PaycheckError(409, 'PAYCHECK_PAYS_VEST', `The stock vest of ${day} is linked to this paycheck, so its person and employer stay. Take the paycheck off the vest first.`, { vest_date: day });

/** A group's uuid where a category goes: a line item, a rule, a merge of a category. */
export const groupNotCategory = (field: string): PaycheckError =>
  new PaycheckError(400, 'GROUP_NOT_CATEGORY', 'That is a group: choose one of its categories.', { field });

/** A category's uuid where a group goes: a category's group, a merge of a group. */
export const categoryNotGroup = (field: string): PaycheckError =>
  new PaycheckError(400, 'CATEGORY_NOT_GROUP', 'That is a category: choose a group.', { field });

/** Deleting a group with categories, or a category with line items filed under it. */
export const categoryInUse = (lines: number, categories: number): PaycheckError =>
  new PaycheckError(
    409,
    'CATEGORY_IN_USE',
    categories > 0
      ? 'This group has categories. Move, merge or delete them first, or merge the group into another.'
      : `${plural(lines, 'paycheck line item is', 'paycheck line items are')} filed under this category. Merge it into another category instead.`,
    { line_count: lines, category_count: categories },
  );

/** A group's effect changed, or a category moved to a group of another effect, while line items are filed under it. */
export const categoryEffectLocked = (lines: number, field: string): PaycheckError =>
  new PaycheckError(
    409,
    'CATEGORY_EFFECT_LOCKED',
    `${plural(lines, 'paycheck line item is', 'paycheck line items are')} filed here, and their totals were saved by this group’s effect on pay. Keep the effect, or move the category to a group with the same one.`,
    { line_count: lines, field },
  );

/** A merge into a group, or a category of a group, with another effect on pay. */
export const categoryEffectMismatch = (field: string): PaycheckError =>
  new PaycheckError(400, 'CATEGORY_EFFECT_MISMATCH', 'Merge only into a group, or a category of a group, with the same effect on pay.', { field });

/** What a category counts as doesn't fit its group's effect on pay. */
export const countsAsMismatch = (field: string): PaycheckError =>
  new PaycheckError(400, 'CATEGORY_COUNTS_AS_MISMATCH', 'What this category counts as doesn’t fit its group’s effect on pay: pay adds to gross, taxes and deductions come off net pay, and what the employer pays has no effect.', { field });

/** A tax treatment its counts-as fixes otherwise (a Roth deferral is after-tax, a tax has none). */
export const categoryTreatmentFixed = (): PaycheckError =>
  new PaycheckError(400, 'CATEGORY_TREATMENT_FIXED', 'What this category counts as fixes its tax treatment, so it can’t have another.', { field: 'tax_treatment' });

/** A tax treatment on a category whose group doesn't come off net pay. */
export const treatmentNotAllowed = (field: string): PaycheckError =>
  new PaycheckError(400, 'CATEGORY_TREATMENT_NOT_ALLOWED', 'Only a category whose group comes off net pay has a tax treatment.', { field });

export const categoryNameTaken = (): PaycheckError =>
  new PaycheckError(409, 'CATEGORY_NAME_TAKEN', 'Another group, or another category of the group, already has that name.', { field: 'name' });

export const employerNameTaken = (): PaycheckError =>
  new PaycheckError(409, 'EMPLOYER_NAME_TAKEN', 'Another employer already has that name.', { field: 'name' });

export const employerHasPaychecks = (count: number): PaycheckError =>
  new PaycheckError(409, 'EMPLOYER_HAS_PAYCHECKS', `${plural(count, 'paycheck is', 'paychecks are')} from this employer. Archive it instead.`, { paycheck_count: count });

export const personHasPaychecks = (count: number): PaycheckError =>
  new PaycheckError(409, 'PERSON_HAS_PAYCHECKS', `${plural(count, 'paycheck is', 'paychecks are')} this person’s. Delete them first.`, { paycheck_count: count });

export const ruleExists = (uuid: string): PaycheckError =>
  new PaycheckError(409, 'RULE_EXISTS', 'This employer already has a rule for that description. Change that rule instead.', { uuid });

/**
 * A text longer than its column holds (22001, string_data_right_truncation), as a refusal. The
 * request schemas' limits and paycheckMatchText keep every text inside its column, so this is the
 * net under them: a 400 rather than a 500.
 */
export const textTooLong = (): PaycheckError =>
  new PaycheckError(400, 'VALIDATION_ERROR', 'A text in it is longer than can be kept. Shorten its line item descriptions, names or notes, and send it again.');

/** `write`, with a text too long for its column refused ({@link textTooLong}) rather than failing. */
export async function refusingTextTooLong<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (errorCode(err) === '22001') throw textTooLong();
    throw err;
  }
}

/** One paycheck of a bulk import the database refused for a value of its own (its savepoint rolled back; the others are kept). */
export const paycheckNotSaved = (): PaycheckError =>
  new PaycheckError(400, 'PAYCHECK_NOT_SAVED', 'This paycheck couldn’t be saved: one of its values can’t be stored. The others in the import were saved.');
