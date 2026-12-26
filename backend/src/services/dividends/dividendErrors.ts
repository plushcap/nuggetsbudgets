import { DomainError } from '../domainErrors.js';

/** A refusal of the dividend services, answered by the route wrapper. */
export class DividendError extends DomainError {}

export const notTaxTypeTransaction = (): DividendError =>
  new DividendError(409, 'TAX_TYPE_NOT_TAKEN', 'Only money that came into an investment account from outside your accounts can be marked as a dividend or not, and not one split of a transaction.');

export const dividendNameless = (): DividendError =>
  new DividendError(409, 'DIVIDEND_NAMELESS', 'The bank’s text for this transaction names no fund, so a fund chosen for it would be every such payment’s in the account.');

export const statementAccountMissing = (): DividendError => new DividendError(404, 'ACCOUNT_NOT_FOUND', 'There is no investment account with this uuid.');

export const invalidSecurityReference = (): DividendError =>
  new DividendError(400, 'INVALID_REFERENCE', 'security_uuid does not name a security in this tenant.', { field: 'security_uuid' });
