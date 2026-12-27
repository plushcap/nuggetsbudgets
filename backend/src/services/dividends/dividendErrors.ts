import { TAX_TYPE_LABELS, joinNames, type TaxType } from '@nuggets/shared';
import { DomainError } from '../domainErrors.js';

/** A refusal of the dividend services, answered by the route wrapper. */
export class DividendError extends DomainError {}

export const notTaxTypeTransaction = (options: readonly TaxType[]): DividendError =>
  new DividendError(
    409,
    'TAX_TYPE_NOT_TAKEN',
    options.length > 0
      ? `This transaction can only be marked as ${joinNames(options.map((type) => TAX_TYPE_LABELS[type]), 'or')}.`
      : 'This transaction takes no tax type: it moves money between your accounts, is split, or has no line on a tax return.',
    { tax_type_options: options }
  );

export const dividendNameless = (): DividendError =>
  new DividendError(409, 'DIVIDEND_NAMELESS', 'The bank’s text for this transaction names no fund, so a fund chosen for it would be every such payment’s in the account.');

export const statementAccountMissing = (): DividendError => new DividendError(404, 'ACCOUNT_NOT_FOUND', 'There is no investment account with this uuid.');

export const invalidSecurityReference = (): DividendError =>
  new DividendError(400, 'INVALID_REFERENCE', 'security_uuid does not name a security in this tenant.', { field: 'security_uuid' });
