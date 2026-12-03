import React, { useId } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'react-hot-toast';
import { Button, Link, Select, Text } from '@radix-ui/themes';
import FormSelectRoot from './forms/FormSelectRoot';
import type { MemberCandidateDto } from '@nuggets/shared';
import { useTenantMemberCandidatesQuery } from '../hooks/queries/tenants';
import { createDefaultAddLedgerMemberForm, type AddLedgerMemberFormData } from '../types/forms';
import { EMPTY_LIST } from '../utils/emptyList';
import FormSection, { FormField, ToggleField } from './FormSection';
import SettingsSection from './SettingsSection';
import { errorMessage } from '../utils/errors';

const candidateName = (c: MemberCandidateDto) => [c.firstName, c.lastName].filter(Boolean).join(' ') || c.email;

interface AddLedgerMemberFormProps {
  /** The ledger's organization, for the copy. */
  organizationName?: string;
  /** Show a way to invite people to the organization (the viewer is its admin). */
  canInvite: boolean;
  onAdd: (email: string, isAdmin: boolean) => Promise<void>;
}

/**
 * Add someone to the active ledger, picked from its organization's members who
 * aren't in it yet: a ledger only takes members of its organization, and
 * people join the organization by invitation.
 */
const AddLedgerMemberForm: React.FC<AddLedgerMemberFormProps> = ({ organizationName, canInvite, onAdd }) => {
  const { data: candidates = EMPTY_LIST as MemberCandidateDto[], isLoading } = useTenantMemberCandidatesQuery();
  const formId = useId();
  const {
    control,
    handleSubmit,
    reset,
    formState: { isSubmitting },
  } = useForm<AddLedgerMemberFormData>({ defaultValues: createDefaultAddLedgerMemberForm() });
  const orgLabel = organizationName ?? 'the organization';

  const onSubmit = async ({ userUuid, isAdmin }: AddLedgerMemberFormData) => {
    const candidate = candidates.find((c) => c.userUuid === userUuid);
    if (!candidate) {
      toast.error('Choose who to add');
      return;
    }
    try {
      await onAdd(candidate.email, isAdmin);
      toast.success(`${candidateName(candidate)} added`);
      reset(createDefaultAddLedgerMemberForm());
    } catch (err) {
      toast.error(errorMessage(err, 'Couldn’t add them'));
    }
  };

  // Someone who isn't in the organization yet is invited to it first.
  const inviteHint = (
    <>
      Only members of {orgLabel} can be added.{' '}
      {canInvite ? (
        <Link asChild underline="always">
          <RouterLink to="/settings/organization">Invite someone to the organization</RouterLink>
        </Link>
      ) : (
        'An organization admin can invite someone new.'
      )}
    </>
  );

  if (!isLoading && candidates.length === 0) {
    return (
      <SettingsSection title="Add a member" description={inviteHint}>
        <Text as="p" size="2">
          Everyone in {orgLabel} is already in this ledger.
        </Text>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection
      title="Add a member"
      description={inviteHint}
      actions={
        <Button type="submit" form={formId} size="3" loading={isSubmitting} disabled={isLoading}>
          Add
        </Button>
      }
    >
      <form id={formId} onSubmit={handleSubmit(onSubmit)} noValidate>
        <FormSection columns={1}>
          <FormField label={`Member of ${orgLabel}`} htmlFor="add-ledger-member">
            <Controller
              control={control}
              name="userUuid"
              render={({ field }) => (
                <FormSelectRoot value={field.value ?? undefined} onValueChange={field.onChange} size="3" disabled={isLoading}>
                  <Select.Trigger id="add-ledger-member" placeholder={isLoading ? 'Loading…' : 'Choose someone'} />
                  <Select.Content>
                    {candidates.map((c) => (
                      <Select.Item key={c.userUuid} value={c.userUuid}>
                        {candidateName(c)} ({c.email})
                      </Select.Item>
                    ))}
                  </Select.Content>
                </FormSelectRoot>
              )}
            />
          </FormField>
          <Controller
            control={control}
            name="isAdmin"
            render={({ field }) => (
              <ToggleField
                label="Admin"
                hint="Admins rename the ledger, change its settings and manage its members."
                checked={field.value}
                onCheckedChange={field.onChange}
              />
            )}
          />
        </FormSection>
      </form>
    </SettingsSection>
  );
};

export default AddLedgerMemberForm;
