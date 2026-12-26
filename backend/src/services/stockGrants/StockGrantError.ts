import { plural } from '@nuggets/shared';
import { DomainError } from '../domainErrors.js';

/** A refusal of the stock grant services, answered by the route wrapper (STOCK_GRANT_ERROR_CODES in @nuggets/shared). */
export class StockGrantError extends DomainError {}

export const stockGrantNotFound = (): StockGrantError => new StockGrantError(404, 'STOCK_GRANT_NOT_FOUND', 'Stock grant not found');
export const stockVestNotFound = (): StockGrantError => new StockGrantError(404, 'STOCK_VEST_NOT_FOUND', 'Stock vest not found');

/** An import run again finds the grant it made by its number. */
export const grantNumberTaken = (uuid?: string): StockGrantError =>
  new StockGrantError(409, 'GRANT_NUMBER_TAKEN', 'This person already has a grant with that number from this employer. Change that one.', uuid === undefined ? {} : { uuid });

export const vestsExceedGrant = (): StockGrantError =>
  new StockGrantError(400, 'VESTS_EXCEED_GRANT', 'The vests add up to more shares than the grant has.', { field: 'vests' });

export const vestNotDue = (day: string): StockGrantError =>
  new StockGrantError(400, 'VEST_NOT_DUE', `The vest of ${day} hasn’t happened yet: its price, withheld shares, paycheck and investment event are recorded once it has.`, { vest_date: day });

export const vestForfeited = (day: string): StockGrantError =>
  new StockGrantError(409, 'VEST_FORFEITED', `The vest of ${day} was forfeited, so nothing happened that day.`, { vest_date: day });

export const vestRecorded = (day: string): StockGrantError =>
  new StockGrantError(409, 'VEST_RECORDED', `The vest of ${day} is recorded as having happened, after that last day. Check the day, or take off what is recorded on the vest first.`, { vest_date: day });

export const withheldExceedsVest = (day: string): StockGrantError =>
  new StockGrantError(400, 'WITHHELD_EXCEEDS_VEST', `More shares are withheld than vested on ${day}.`, { vest_date: day });

/** A uuid the body sends that names no row of this ledger (another ledger's answers alike). */
export const invalidReference = (field: string, what: string): StockGrantError =>
  new StockGrantError(400, 'INVALID_REFERENCE', `${field} does not name ${/^[aeiou]/i.test(what) ? 'an' : 'a'} ${what} in this tenant.`, { field });

/** A vest linked to a paycheck or an investment event of something else. */
export const linkOfAnother = (field: string, message: string): StockGrantError => new StockGrantError(400, 'INVALID_REFERENCE', message, { field });

export const employerHasStockGrants = (count: number): StockGrantError =>
  new StockGrantError(409, 'EMPLOYER_HAS_STOCK_GRANTS', `${plural(count, 'stock grant is', 'stock grants are')} from this employer. Archive it instead.`, { stock_grant_count: count });

export const personHasStockGrants = (count: number): StockGrantError =>
  new StockGrantError(409, 'PERSON_HAS_STOCK_GRANTS', `${plural(count, 'stock grant is', 'stock grants are')} this person’s. Delete them first.`, { stock_grant_count: count });
