import type { FieldError, FieldErrors, FieldValues, Resolver } from 'react-hook-form';
import { z } from 'zod';
import { isCalendarDay } from '@nuggets/shared';
import { INVALID_TYPED_DATE_MESSAGE, isTypedDateValid } from '../RadixDatePicker';

/**
 * A form's resolver that also refuses a date field whose text the picker couldn't read
 * (RadixDatePicker gives it `INVALID_TYPED_DATE`), with "Correct the date" under it, whatever the
 * form's own schema says of the field (a `z.string()` would pass it on to the server). A mounted
 * top-level field only; the rest of the result is the resolver's.
 */
export function withTypedDates<T extends FieldValues, C, R>(resolver: Resolver<T, C, R>): Resolver<T, C, R> {
  return async (values, context, options) => {
    const result = await resolver(values, context, options);
    const fields = options.fields as Record<string, { mount?: boolean } | undefined>;
    const record = values as Record<string, unknown>;
    const invalid = Object.keys(record).filter((name) => typeof record[name] === 'string' && !isTypedDateValid(record[name] as string) && fields[name]?.mount === true);
    if (invalid.length === 0) return result;
    const errors: Record<string, FieldError> = { ...(result.errors as Record<string, FieldError>) };
    for (const name of invalid) errors[name] = { type: 'typed_date', message: INVALID_TYPED_DATE_MESSAGE };
    return { values: {}, errors: errors as FieldErrors<T> };
  };
}

/** What is wrong with a day that may be left empty: the picker's message for text it couldn't read, else null. */
export const dayProblem = (value: string): string | null => (value === '' || isCalendarDay(value) ? null : INVALID_TYPED_DATE_MESSAGE);

/** What is wrong with a day a form needs: `missing` when it is empty, the picker's message for text it couldn't read; null for a day. */
const requiredDayProblem = (value: string, missing: string): string | null => (value === '' ? missing : dayProblem(value));

/** A day a form needs, in its schema. */
export const requiredDay = (missing: string) =>
  z.string().superRefine((value, ctx) => {
    const problem = requiredDayProblem(value, missing);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });

/** A day that may be left empty, in a form's schema. */
export const optionalDay = z.string().refine((value) => dayProblem(value) === null, INVALID_TYPED_DATE_MESSAGE);
