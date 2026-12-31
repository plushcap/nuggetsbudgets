import type { FieldErrors } from 'react-hook-form';
import { toast } from 'react-hot-toast';
import type { Account } from '../services/api';
import { ACCOUNT_FIELD_LABELS, type AccountFormData } from '../components/forms/AccountFormFields';
import { logger } from './logger';

/**
 * An account's edit form, as values and as the PUT /api/accounts/:uuid multipart body. The
 * route takes the whole form (a flag left out is its default), so a page that changes one thing
 * (the Edit page's hide and close, the retirement plan's tax facts) sends the stored account's
 * form with that one thing changed. Build it from the account's own GET (the detail answer):
 * the list's rows leave out fields the form sends, such as the subtype.
 */

/**
 * The form's values for a stored account.
 *
 * `type` and `icon` are nullable on the account row, but the form schema requires
 * them: seed a valid default so a null value doesn't render the Select blank and
 * silently fail validation on save. An account with no category (NULL, or a legacy '')
 * is an asset, as the Accounts list and net worth (net_worth_accounts) count it:
 * seeded from its account_type, a credit card showed as a Liability, and saving any edit
 * wrote that, moving it across net worth. Its account_type stays in the Account Type
 * select (withCurrentValue), by its label (a credit card is "Credit Card"), so
 * nothing renders blank.
 */
export const accountFormValues = (account: Account): AccountFormData => ({
  name: account.name,
  type: account.type || 'Asset',
  account_type: account.account_type || 'checking',
  account_group: account.account_group || 'cash',
  institution_id: account.institution_id || null,
  account_number: account.account_number || '',
  routing_number: account.routing_number || '',
  statements_url: account.statements_url ?? '',
  statement_instructions: account.statement_instructions ?? '',
  // Not editable here: the opening balance is a 'starting balance'
  // transaction, and the PUT ignores this field.
  initial_balance: 0,
  close_account: account.close_account || false,
  notes: account.notes || '',
  instructions: account.instructions ?? '',
  account_image: null, // File handled via local accountImage state
  icon: account.icon || 'CreditCard',
  custom_sort: account.custom_sort || null,
  subtype: account.subtype || '',
  hide_transactions: account.hide_transactions,
  hide_account: account.hide_account,
  exclude_account_balance: account.exclude_account_balance,
  is_envelope_account: account.is_envelope_account || false,
  require_zero_balance: account.require_zero_balance || false,
  default_pay_from_account_id: account.default_pay_from_account_id ?? null,
  // SimpleFin Import Fields
  import_account_id: account.import_account_id ?? undefined,
  import_enabled: account.import_enabled || false,
  import_account_rebalance: account.import_account_rebalance || false,
  // Import automation settings
  import_auto_match_merchants: account.import_auto_match_merchants === true,
  import_auto_assign_budget_period: account.import_auto_assign_budget_period === true,
  import_auto_assign_budget_item: account.import_auto_assign_budget_item === true,
  import_auto_review: account.import_auto_review === true,
  import_default_assigned_to: account.import_default_assigned_to || undefined,
});

/**
 * The PUT's multipart body for the form's values, with the photo picked, if one was.
 * The server keeps a field it isn't sent (an empty note, no institution).
 */
export const accountFormData = (formData: AccountFormData, image: File | null): FormData => {
  const body = new FormData();
  body.append('name', formData.name);
  body.append('type', formData.type);
  body.append('account_type', formData.account_type);
  body.append('account_group', formData.account_group);
  if (formData.notes) {
    body.append('notes', formData.notes);
  }
  // Always send instructions so clearing the field persists.
  body.append('instructions', formData.instructions || '');
  body.append('icon', formData.icon);
  if (formData.custom_sort !== null && formData.custom_sort !== undefined) {
    body.append('custom_sort', formData.custom_sort.toString());
  }
  if (formData.subtype) {
    body.append('subtype', formData.subtype);
  }
  body.append('is_active', (!formData.close_account).toString());
  body.append('hide_transactions', formData.hide_transactions.toString());
  body.append('hide_account', formData.hide_account.toString());
  body.append('exclude_account_balance', formData.exclude_account_balance.toString());
  body.append('is_envelope_account', formData.is_envelope_account.toString());
  body.append('require_zero_balance', formData.require_zero_balance.toString());
  // Always send (empty = clear); '' coerces to null server-side so the pay-from can be removed.
  body.append(
    'default_pay_from_account_id',
    formData.default_pay_from_account_id != null ? formData.default_pay_from_account_id.toString() : '',
  );

  // SimpleFin import fields
  if (formData.import_account_id) {
    body.append('import_account_id', formData.import_account_id);
  }
  body.append('import_enabled', (formData.import_enabled || false).toString());
  body.append('import_account_rebalance', (formData.import_account_rebalance || false).toString());
  body.append('import_auto_match_merchants', (formData.import_auto_match_merchants || false).toString());
  body.append('import_auto_assign_budget_period', (formData.import_auto_assign_budget_period || false).toString());
  body.append('import_auto_assign_budget_item', (formData.import_auto_assign_budget_item || false).toString());

  if (formData.institution_id) {
    body.append('institution_id', formData.institution_id.toString());
  }
  if (formData.account_number) {
    body.append('account_number', formData.account_number);
  }
  if (formData.routing_number) {
    body.append('routing_number', formData.routing_number);
  }
  // Sent empty too, which clears the link; left out where it is undefined, which keeps it.
  if (formData.statements_url !== undefined) {
    body.append('statements_url', formData.statements_url ?? '');
  }
  if (formData.statement_instructions !== undefined) {
    body.append('statement_instructions', formData.statement_instructions ?? '');
  }
  if (image) {
    body.append('account_image', image);
  }
  return body;
};

/**
 * The account form's refused submit, said: without it react-hook-form swallows a blocked submit
 * (no onSubmit, no toast), so Save appears to do nothing. That happens when a required Select
 * holds a value the schema rejects (a legacy account whose stored type or icon drifted out of
 * the option set). `action` names the save in the log line ("create", "update").
 */
export const accountFormInvalid = (action: 'create' | 'update') => (formErrors: FieldErrors<AccountFormData>): void => {
  const invalid = Object.keys(formErrors)
    .map((key) => ACCOUNT_FIELD_LABELS[key as keyof AccountFormData] || key)
    .join(', ');
  // Log only field→message; the raw RHF error objects carry DOM/fiber refs.
  const messages = Object.fromEntries(
    Object.entries(formErrors).map(([key, e]) => [key, (e as { message?: string })?.message])
  );
  logger.warn({ invalidFields: messages }, `Account ${action} blocked by validation`);
  toast.error(invalid ? `Please fix: ${invalid}` : 'Please fix the highlighted fields before saving.');
};
