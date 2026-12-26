import { plural, TAX_FORMS_MAX, TAX_PAYMENTS_MAX } from '@nuggets/shared';
import { DomainError } from '../domainErrors.js';

/** A refusal of the tax filing services, answered by the route wrapper (TAX_FILING_ERROR_CODES in @nuggets/shared). */
export class TaxFilingError extends DomainError {}

export const taxFilingNotFound = (): TaxFilingError => new TaxFilingError(404, 'TAX_FILING_NOT_FOUND', 'Tax filing not found');
export const taxPaymentNotFound = (): TaxFilingError => new TaxFilingError(404, 'TAX_PAYMENT_NOT_FOUND', 'Tax payment not found');
export const taxFormNotFound = (): TaxFilingError => new TaxFilingError(404, 'TAX_FORM_NOT_FOUND', 'Tax form not found');

/** An import run again finds the year it made. */
export const taxYearExists = (year: number, uuid?: string): TaxFilingError =>
  new TaxFilingError(409, 'TAX_YEAR_EXISTS', `There is a tax filing for ${year} already. Change that one.`, uuid === undefined ? {} : { uuid });

/** A person can't be deleted while a single return is theirs: it would count everyone's pay without them. */
export const personHasTaxFilings = (count: number): TaxFilingError =>
  new TaxFilingError(409, 'PERSON_HAS_TAX_FILINGS', `${plural(count, 'tax filing is', 'tax filings are')} this person’s own. Name someone else on them, or delete them first.`, { tax_filing_count: count });

/** One transaction is one payment, of one year. */
export const taxPaymentLinked = (year?: number): TaxFilingError =>
  new TaxFilingError(409, 'TAX_PAYMENT_LINKED', `That transaction is ${year === undefined ? 'a tax payment' : `a payment of the ${year} filing`} already.`, year === undefined ? {} : { tax_year: year });

export const tooManyPayments = (): TaxFilingError => new TaxFilingError(409, 'TAX_FILING_FULL', `A tax filing keeps up to ${TAX_PAYMENTS_MAX} payments.`);
export const tooManyForms = (): TaxFilingError => new TaxFilingError(409, 'TAX_FILING_FULL', `A tax filing keeps up to ${TAX_FORMS_MAX} marked forms.`);

/** A uuid the body sends that names no row of this ledger (another ledger's answers alike). */
export const invalidReference = (field: string, what: string): TaxFilingError =>
  new TaxFilingError(400, 'INVALID_REFERENCE', `${field} does not name ${/^[aeiou]/i.test(what) ? 'an' : 'a'} ${what} in this tenant.`, { field });
