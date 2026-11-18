import { RETIREMENT_FIELD_LABELS, retirementFieldLabel } from '@nuggets/shared';
import { apiErrorMessage, errorResponseData } from '../../utils/errors';

/** A refusal as the retirement forms show it: the field it names (the body's key), and what to say. */
export interface RetirementErrorText {
  field: string | null;
  message: string;
}

/** A body key a refusal can name: snake_case, a known field of a plan's rows. */
const FIELD_NAME = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g;

/** The field a refusal names: its own `field`, else its first validation detail's. */
function namedField(err: unknown): string | null {
  const data = errorResponseData(err);
  if (typeof data?.field === 'string' && data.field.length > 0) return data.field;
  const details = data?.details;
  if (Array.isArray(details)) {
    const first: unknown = details[0];
    if (typeof first === 'object' && first !== null && typeof (first as { field?: unknown }).field === 'string') {
      const field = (first as { field: string }).field;
      return field === '(root)' ? null : field;
    }
  }
  return null;
}

/**
 * The words of a refusal with the fields it names in the page's labels: "annual_salary must be at
 * most …" reads "Salary must be at most …", and a field named after the sentence for the record
 * ("… a year (salary_growth_percent)") is left out. A name that isn't a field of a plan stays.
 */
export function withFieldLabels(message: string): string {
  return message
    .replace(/\s*\(([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\)/g, (whole, name: string) => (RETIREMENT_FIELD_LABELS[name] !== undefined ? '' : whole))
    .replace(FIELD_NAME, (name) => (RETIREMENT_FIELD_LABELS[name] !== undefined ? retirementFieldLabel(name) : name));
}

/**
 * A failed retirement write as a form shows it: the field the server named (null when it named
 * none, or the error didn't come from the server), and its message in the page's words, or
 * `fallback`.
 */
export function retirementErrorText(err: unknown, fallback: string): RetirementErrorText {
  const message = apiErrorMessage(err, fallback);
  if (message === fallback) return { field: null, message };
  return { field: namedField(err), message: withFieldLabels(message) };
}
