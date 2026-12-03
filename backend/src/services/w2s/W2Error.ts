import { plural } from '@nuggets/shared';
import { errorCode, errorConstraint, violates } from '../../utils/errors.js';
import { createLogger } from '../../utils/logger.js';
import { DomainError } from '../domainErrors.js';

const logger = createLogger({ service: 'W2Service' });

/**
 * A refusal of the W-2 services: a {@link DomainError}, answered by the route wrapper. The codes
 * are W2_ERROR_CODES in @nuggets/shared, which the pages and the MCP tools branch on.
 */
export class W2Error extends DomainError {}

export const w2NotFound = (): W2Error => new W2Error(404, 'W2_NOT_FOUND', 'W-2 not found');

/**
 * That person, employer, tax year and sequence are a W-2 of this ledger already, `uuid`: an
 * import run again finds it, and changes it with an update (a W-2c's figures replace the W-2's).
 */
export const w2AlreadyRecorded = (uuid: string): W2Error =>
  new W2Error(
    409,
    'W2_ALREADY_RECORDED',
    'This person already has a W-2 from this employer for that tax year with that sequence. Change that one (a W-2c replaces its figures), or give a second W-2 from the employer for the year sequence 2.',
    { uuid },
  );

/** A uuid the body sends that names no row of this ledger (another ledger's answers alike): 400, naming the field. */
export const invalidReference = (field: string, what: string): W2Error =>
  new W2Error(400, 'INVALID_REFERENCE', `${field} does not name ${/^[aeiou]/i.test(what) ? 'an' : 'a'} ${what} in this tenant.`, { field });

/** An amount the body sent that isn't one (the schema leaves its scale and range to readCents). */
export const invalidAmount = (field: string, message: string): W2Error => new W2Error(400, 'INVALID_AMOUNT', message, { field });

export const employerHasW2s = (count: number): W2Error =>
  new W2Error(409, 'EMPLOYER_HAS_W2S', `${plural(count, 'W-2 is', 'W-2s are')} from this employer. Archive it instead.`, { w2_count: count });

export const personHasW2s = (count: number): W2Error =>
  new W2Error(409, 'PERSON_HAS_W2S', `${plural(count, 'W-2 is', 'W-2s are')} this person’s. Delete them first.`, { w2_count: count });

/**
 * `write`, with a value its table can't keep refused (400) rather than failing: a text longer than
 * its column (22001) or a value one of the W-2 tables' CHECKs refuses (23514). The request schemas
 * keep every value inside both, so this is the net under them; a CHECK it meets is logged, since
 * the schema should have answered first.
 */
export async function refusingUnstorable<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (errorCode(err) === '22001') {
      throw new W2Error(400, 'VALIDATION_ERROR', 'A text in it is longer than can be kept. Shorten its labels, names or notes, and send it again.');
    }
    if (violates(err, 'check') && /^w2(s|_lines)_/.test(errorConstraint(err) ?? '')) {
      logger.warn({ err, constraint: errorConstraint(err) }, 'A W-2 value the request schema let through was refused by its table');
      throw new W2Error(
        400,
        'VALIDATION_ERROR',
        'A value in it can’t be kept: each box as printed (never negative), a box 12 line a code and an amount, a box 14 line a label and an amount, a line of boxes 15-20 a state or a locality.',
      );
    }
    throw err;
  }
}
