import { paycheckAmount } from '@nuggets/shared';
import { errorCode } from '../../utils/errors.js';
import { DomainError } from '../domainErrors.js';

/**
 * A refusal of the paycheck services (paychecks, their categories, rules and employers): a
 * {@link DomainError}, answered by the route wrapper. The codes are PAYCHECK_ERROR_CODES in
 * @nuggets/shared, which the pages and the MCP tools branch on. A message says what people see:
 * a group, a category and a subcategory (the code's type and detail), naming an API field where
 * that helps an agent.
 */
export class PaycheckError extends DomainError {}

export const paycheckNotFound = (): PaycheckError => new PaycheckError(404, 'PAYCHECK_NOT_FOUND', 'Paycheck not found');
export const employerNotFound = (): PaycheckError => new PaycheckError(404, 'NOT_FOUND', 'Employer not found');
export const categoryNotFound = (): PaycheckError => new PaycheckError(404, 'NOT_FOUND', 'Paycheck category not found');
export const ruleNotFound = (): PaycheckError => new PaycheckError(404, 'NOT_FOUND', 'Category rule not found');

/** A uuid the body sends that names no row of this ledger (another ledger's answers alike): 400, naming the field. */
export const invalidReference = (field: string, what: string): PaycheckError =>
  new PaycheckError(400, 'INVALID_REFERENCE', `${field} does not name ${/^[aeiou]/i.test(what) ? 'an' : 'a'} ${what} in this tenant.`, { field });

/** A field that doesn't fit the others (a type moved, a treatment where its group has none): 400, naming it. */
export const invalidPaycheckField = (field: string, message: string): PaycheckError => new PaycheckError(400, 'VALIDATION_ERROR', message, { field });

/** The lines don't add up to the gross and net pay sent: what they make, and what was sent. */
export const totalsMismatch = (expected: { grossCents: number; netCents: number }, given: { grossCents: number; netCents: number }): PaycheckError =>
  new PaycheckError(
    409,
    'PAYCHECK_TOTALS_MISMATCH',
    expected.grossCents !== given.grossCents
      ? `The earnings lines add up to ${paycheckAmount(expected.grossCents).toFixed(2)}, not the gross pay of ${paycheckAmount(given.grossCents).toFixed(2)}.`
      : `Gross pay and the tax and deduction lines make net pay ${paycheckAmount(expected.netCents).toFixed(2)}, not ${paycheckAmount(given.netCents).toFixed(2)}.`,
    {
      expected_gross_pay: paycheckAmount(expected.grossCents),
      expected_net_pay: paycheckAmount(expected.netCents),
      gross_pay: paycheckAmount(given.grossCents),
      net_pay: paycheckAmount(given.netCents),
    },
  );

/** Hours or a rate on a line outside Earnings. */
export const hoursOnNonEarnings = (field: string): PaycheckError =>
  new PaycheckError(400, 'HOURS_ON_NON_EARNINGS', 'Hours and a rate go only on an earnings line.', { field });

/** That person, employer, pay date and sequence are already a paycheck of this ledger. */
export const duplicatePaycheck = (uuid: string): PaycheckError =>
  new PaycheckError(
    409,
    'DUPLICATE_PAYCHECK',
    'This person already has a paycheck from this employer on that pay date with that sequence. Give a second check of the day sequence 2.',
    { uuid },
  );

export const categoryGroupMismatch = (field: string): PaycheckError =>
  new PaycheckError(400, 'CATEGORY_GROUP_MISMATCH', 'A paycheck category stays in its group: choose one of the same group.', { field });

export const categoryInUse = (lines: number, details: number): PaycheckError =>
  new PaycheckError(
    409,
    'CATEGORY_IN_USE',
    details > 0
      ? 'This category has subcategories. Delete them, or move or merge them into another category, first.'
      : `${lines} paycheck ${lines === 1 ? 'line is' : 'lines are'} filed under this category. Merge it into another category of its group instead.`,
    { line_count: lines, detail_count: details },
  );

export const categoryTreatmentFixed = (): PaycheckError =>
  new PaycheckError(400, 'CATEGORY_TREATMENT_FIXED', 'This category’s tax treatment is part of what it is, so a subcategory under it can’t set another.', { field: 'tax_treatment' });

export const categoryTreatmentRequired = (): PaycheckError =>
  new PaycheckError(400, 'CATEGORY_TREATMENT_REQUIRED', 'A category in this group needs its tax treatment: pre-tax or after-tax (tax_treatment pre_tax or after_tax).', { field: 'tax_treatment' });

export const categoryNameTaken = (): PaycheckError =>
  new PaycheckError(409, 'CATEGORY_NAME_TAKEN', 'Another category beside it already has that name.', { field: 'name' });

export const employerNameTaken = (): PaycheckError =>
  new PaycheckError(409, 'EMPLOYER_NAME_TAKEN', 'Another employer already has that name.', { field: 'name' });

export const employerHasPaychecks = (count: number): PaycheckError =>
  new PaycheckError(409, 'EMPLOYER_HAS_PAYCHECKS', `${count} ${count === 1 ? 'paycheck is' : 'paychecks are'} from this employer. Archive it instead.`, { paycheck_count: count });

export const personHasPaychecks = (count: number): PaycheckError =>
  new PaycheckError(409, 'PERSON_HAS_PAYCHECKS', `${count} ${count === 1 ? 'paycheck is' : 'paychecks are'} this person’s. Delete them first.`, { paycheck_count: count });

export const ruleExists = (uuid: string): PaycheckError =>
  new PaycheckError(409, 'RULE_EXISTS', 'This employer already has a rule for that description. Change that rule instead.', { uuid });

/** An attachment sent as base64 that can't be stored. */
export const attachmentRejected = (message: string, status: 400 | 413 = 400): PaycheckError => new PaycheckError(status, 'UPLOAD_REJECTED', message);

/**
 * A text longer than its column holds (22001, string_data_right_truncation), as a refusal. The
 * request schemas' limits and paycheckMatchText keep every text inside its column, so this is the
 * net under them: a 400 rather than a 500.
 */
export const textTooLong = (): PaycheckError =>
  new PaycheckError(400, 'VALIDATION_ERROR', 'A text in it is longer than can be kept. Shorten its line descriptions, names or notes, and send it again.');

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
