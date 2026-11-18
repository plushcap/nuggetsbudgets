import React from 'react';
import { Controller, useWatch, type UseFormReturn } from 'react-hook-form';
import { Select } from '@radix-ui/themes';
import { assetType } from '@nuggets/shared';
import FormSection, { FormField, ToggleField, fieldHintId } from '../FormSection';
import FormSelectRoot from '../forms/FormSelectRoot';
import { fieldErrorProps } from '../forms/FieldError';
import { ENVELOPE_ACCOUNT_FIELD, type AccountFormData } from '../forms/AccountFormFields';
import type { Account } from '../../services/api';

interface AccountBudgetingFieldsProps {
  /** The edit page's account form: these fields are saved with PUT /api/accounts/:uuid. */
  form: UseFormReturn<AccountFormData>;
  /** The ledger's other accounts: the default counterparty's choices (its open asset accounts). */
  accounts: Account[];
  /** Whether the account is a liability as the form says (the Type field above, saved with this group by Details' Save). */
  liability: boolean;
  /**
   * Whether to show the envelope and zero-balance switches: for cash and credit accounts, and for
   * any account where one is on, so it can be turned off.
   */
  switches: boolean;
}

/**
 * Edit account → Details' Budgeting group: whether it is the ledger's envelope account and whether
 * Close-Out asks for it to end each month at zero (cash and credit accounts, or any where one is
 * on), and the account Close-Out pre-fills on the other side of a payment (every liability) or of a
 * reconciliation transfer (the envelope account).
 */
const AccountBudgetingFields: React.FC<AccountBudgetingFieldsProps> = ({ form, accounts, liability, switches }) => {
  const { control } = form;
  const isEnvelopeAccount = useWatch({ control, name: 'is_envelope_account' });
  // Only asset accounts make sense as the counterparty; the page leaves out the account itself.
  const payFromOptions = accounts.filter((a) => a.type === assetType.enum.Asset && !a.hide_account && !a.close_account);
  const [envelopeField, envelopeLabel, envelopeHint] = ENVELOPE_ACCOUNT_FIELD;

  return (
    <FormSection title="Budgeting">
      {switches && (
        <>
      <Controller
        control={control}
        name={envelopeField}
        render={({ field }) => <ToggleField id={envelopeField} label={envelopeLabel} hint={envelopeHint} checked={!!field.value} onCheckedChange={field.onChange} />}
      />
      <Controller
        control={control}
        name="require_zero_balance"
        render={({ field }) => (
          <ToggleField
            id="require_zero_balance"
            label="Zero balance at month-end"
            hint="Close-Out asks for it to be brought to zero each month."
            checked={!!field.value}
            onCheckedChange={field.onChange}
          />
        )}
      />
        </>
      )}
      {(liability || isEnvelopeAccount) && (
        <FormField
          label={liability ? 'Default pay-from account' : 'Default transfer account'}
          htmlFor="default_pay_from_account_id"
          hint={
            liability
              ? 'Pre-filled as the source when paying this account from Close-Out.'
              : 'Pre-filled as the other side when transferring to or from this envelope account on Close-Out.'
          }
        >
          <Controller
            control={control}
            name="default_pay_from_account_id"
            render={({ field }) => (
              <FormSelectRoot value={field.value != null ? field.value.toString() : 'none'} onValueChange={(value) => field.onChange(value === 'none' ? null : parseInt(value))} size="3">
                <Select.Trigger
                  id="default_pay_from_account_id"
                  placeholder="None"
                  {...fieldErrorProps('default_pay_from_account_id', undefined, fieldHintId('default_pay_from_account_id'))}
                />
                <Select.Content>
                  <Select.Item value="none">None</Select.Item>
                  {payFromOptions.map((a) => (
                    <Select.Item key={a.id} value={a.id.toString()}>
                      {a.name}
                    </Select.Item>
                  ))}
                </Select.Content>
              </FormSelectRoot>
            )}
          />
        </FormField>
      )}
    </FormSection>
  );
};

export default AccountBudgetingFields;
