import { plural } from '@nuggets/shared';
import { DomainError } from '../domainErrors.js';

/**
 * A refusal of the pay year services, and of the paycheck and W-2 writes for a closed year: a
 * {@link DomainError}, answered by the route wrapper. The codes are PAY_YEAR_ERROR_CODES in
 * @nuggets/shared, which the pages and the MCP tools branch on.
 */
export class PayYearError extends DomainError {}

/**
 * A write to a closed pay year: a paycheck paid in it, or a W-2 of it, created, changed, moved in
 * or out, or deleted. Nothing was saved (the refusal rolls the request back).
 */
export const payYearClosed = (personUuid: string, taxYear: number): PayYearError =>
  new PayYearError(
    409,
    'PAY_YEAR_CLOSED',
    `This person’s ${taxYear} pay year is closed, so its paychecks and W-2s can’t be changed. A tenant admin can reopen it from Pay years.`,
    { person_uuid: personUuid, tax_year: taxYear },
    { heading: `The ${taxYear} pay year is closed` },
  );

/** Closing a year whose 31 December isn't before the household's today. */
export const payYearNotEnded = (taxYear: number): PayYearError =>
  new PayYearError(409, 'PAY_YEAR_NOT_ENDED', `${taxYear} hasn’t ended yet: its pay year can be closed once 31 December has passed.`, {
    tax_year: taxYear,
    ends_on: `${taxYear}-12-31`,
  });

/** The year's lock was held (a close, a reopen, or a write of it) past the lock timeout: nothing changed. */
export const payYearBusy = (nothingDone: string): PayYearError =>
  new PayYearError(409, 'RECORD_BUSY', `The pay year was being closed, reopened or written at the same time, so ${nothingDone}. Try again.`);

/** Deleting a household person while one of their pay years is closed. */
export const personHasClosedPayYears = (count: number): PayYearError =>
  new PayYearError(
    409,
    'PERSON_HAS_CLOSED_PAY_YEARS',
    `${plural(count, 'closed pay year is', 'closed pay years are')} this person’s. A tenant admin reopens ${count === 1 ? 'it' : 'them'} first.`,
    { pay_year_count: count },
  );
