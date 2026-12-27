import { DomainError } from '../domainErrors.js';

/** A refusal of the investment activity services, answered by the route wrapper. */
export class ActivityError extends DomainError {}

export const activityNotTaken = (): ActivityError =>
  new ActivityError(409, 'ACTIVITY_NOT_TAKEN', 'Only a transaction in an investment account has an activity type, and a split has its whole transaction’s.');
export const sourceNotTaken = (): ActivityError => new ActivityError(409, 'ACTIVITY_SOURCE_NOT_TAKEN', 'Only a transaction in a retirement account has a source.');
export const activityHasDetails = (): ActivityError =>
  new ActivityError(409, 'ACTIVITY_HAS_DETAILS', 'This transaction adds up several rows of an imported file, each with its own source and amount, so they can’t be changed here.');
export const activityWordingEmpty = (): ActivityError =>
  new ActivityError(409, 'ACTIVITY_WORDING_EMPTY', 'The bank’s text for this transaction has no words to go by, or its amount is 0, so its type can’t be given to others like it.');
export const activityTypeMissing = (): ActivityError => new ActivityError(404, 'ACTIVITY_TYPE_NOT_FOUND', 'There is no activity type with this uuid.');
export const invalidTypeReference = (): ActivityError =>
  new ActivityError(400, 'INVALID_REFERENCE', 'type_uuid does not name an activity type of this kind in this tenant.', { field: 'type_uuid' });
export const activityNameTaken = (name: string): ActivityError => new ActivityError(409, 'ACTIVITY_NAME_TAKEN', `There is already an activity type called “${name}”.`);
export const activityAccountMissing = (): ActivityError => new ActivityError(404, 'ACCOUNT_NOT_FOUND', 'There is no investment account with this uuid.');
