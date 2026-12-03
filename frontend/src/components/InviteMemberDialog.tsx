import React, { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'react-hot-toast';
import { Button, Dialog, Flex, Text, TextField } from '@radix-ui/themes';
import { createInvitationSchema, type CreatedInvitationDto } from '@nuggets/shared';
import { useCreateOrgInvitationMutation } from '../hooks/queries/organizations';
import { isReauthCancelledError, useReauth } from '../hooks/useReauth';
import ReauthDialog from './ReauthDialog';
import { createDefaultInviteMemberForm, type InviteMemberFormData } from '../types/forms';
import { formatInstantDate } from '../utils/dateUtils';
import CopyableCode from './CopyableCode';
import FormActions from './FormActions';
import FormSection, { FormField, ToggleField } from './FormSection';
import { fieldErrorProps } from './forms/FieldError';
import { SMALL_TEXT } from './templateStyles';
import { errorMessage } from '../utils/errors';

/** The link an invitee opens. The token goes after the #, so it never reaches a server log. */
export const invitationLink = (token: string): string => `${window.location.origin}/invitations/accept#${token}`;

const formatDate = (iso: string) => formatInstantDate(iso, undefined, { year: 'numeric', month: 'long', day: 'numeric' });

interface InviteMemberDialogProps {
  orgUuid: string;
  orgName?: string | undefined;
  /**
   * Open or shut from outside (a page header's "Invite member" button). With `onOpenChange`
   * the dialog draws no button of its own; without them it draws its own "Invite member".
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * Invite someone to an organization: an admin enters an email address and
 * gets a one-time link to share. The person joins only by opening it signed in
 * with that address and accepting. Creating it says nothing about whether the
 * address has an account, and the link is shown only here, once.
 */
const InviteMemberDialog: React.FC<InviteMemberDialogProps> = ({ orgUuid, orgName, open: openProp, onOpenChange }) => {
  const [ownOpen, setOwnOpen] = useState(false);
  const controlled = onOpenChange !== undefined;
  const open = controlled ? (openProp ?? false) : ownOpen;
  const [created, setCreated] = useState<CreatedInvitationDto | null>(null);
  const createInvitation = useCreateOrgInvitationMutation();
  const { withReauth, dialogProps: reauthDialogProps } = useReauth();
  const {
    control,
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<InviteMemberFormData>({
    defaultValues: createDefaultInviteMemberForm(),
    resolver: zodResolver(createInvitationSchema) as never,
  });

  const handleOpenChange = (next: boolean) => {
    if (controlled) onOpenChange(next);
    else setOwnOpen(next);
    if (!next) {
      setCreated(null);
      reset(createDefaultInviteMemberForm());
    }
  };

  const onSubmit = async (values: InviteMemberFormData) => {
    try {
      // The server asks for the admin's own password or passkey when they haven't confirmed it lately.
      setCreated(await withReauth(() => createInvitation.mutateAsync({ uuid: orgUuid, input: values })));
    } catch (err) {
      // The admin closed the password prompt: no invitation, and the form stays.
      if (isReauthCancelledError(err)) return;
      toast.error(errorMessage(err, 'Couldn’t create the invitation'));
    }
  };

  const link = created ? invitationLink(created.token) : '';
  const orgLabel = orgName ?? 'the organization';

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      {!controlled && (
        <Dialog.Trigger>
          <Button size="3">Invite member</Button>
        </Dialog.Trigger>
      )}
      <Dialog.Content maxWidth="520px">
        {created ? (
          <Flex direction="column" gap="4">
            <Flex direction="column" gap="1">
              <Dialog.Title mb="0">Share the invitation</Dialog.Title>
              <Dialog.Description size="2" color="gray">
                Send this link to {created.invitation.email}. It works once, until{' '}
                {formatDate(created.invitation.expiresAt)}, for someone signed in to Nuggets with that
                email address. It won’t be shown again.
              </Dialog.Description>
            </Flex>
            <CopyableCode
              plain
              wrap
              title="Invitation link"
              code={link}
              onCopy={() => toast.success('Invitation link copied')}
            />
            <Text as="p" color="gray" className={SMALL_TEXT}>
              They need a Nuggets sign-in with this address. If they don’t have one, a deployment admin
              can create it under Users.
            </Text>
            <FormActions>
              <Dialog.Close>
                <Button size="3">Done</Button>
              </Dialog.Close>
            </FormActions>
          </Flex>
        ) : (
          <form onSubmit={handleSubmit(onSubmit)} noValidate>
            <Flex direction="column" gap="4">
              <Flex direction="column" gap="1">
                <Dialog.Title mb="0">Invite someone to {orgLabel}</Dialog.Title>
                <Dialog.Description size="2" color="gray">
                  You’ll get a link to send them. They join when they open it, signed in with this email
                  address, and accept.
                </Dialog.Description>
              </Flex>
              <FormSection columns={1}>
                <FormField label="Email address" htmlFor="invite-email" error={errors.email?.message}>
                  <TextField.Root
                    id="invite-email"
                    type="email"
                    placeholder="person@example.com"
                    size="3"
                    {...register('email')}
                    {...fieldErrorProps('invite-email', errors.email)}
                  />
                </FormField>
                <Controller
                  control={control}
                  name="isAdmin"
                  render={({ field }) => (
                    <ToggleField
                      label="Make them an organization admin"
                      hint="Admins manage the organization, its members and every one of its ledgers. Other members see a ledger once one of its admins adds them."
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  )}
                />
              </FormSection>
              <FormActions>
                <Dialog.Close>
                  <Button size="3" type="button" variant="soft" color="gray">
                    Cancel
                  </Button>
                </Dialog.Close>
                <Button size="3" type="submit" loading={createInvitation.isPending}>
                  Create invitation
                </Button>
              </FormActions>
            </Flex>
          </form>
        )}
      </Dialog.Content>
      {/* The password prompt, over the dialog, when the server asks for one (its own portal). */}
      <ReauthDialog {...reauthDialogProps} />
    </Dialog.Root>
  );
};

export default InviteMemberDialog;
