import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Text } from '@radix-ui/themes';
import { invitationTokenSchema } from '@nuggets/shared';
import { useAuth } from '../contexts/AuthContext';
import { useAcceptInvitationMutation, useInvitationPreviewQuery } from '../hooks/queries/organizations';
import AuthCard, { AuthSurface } from '../components/AuthCard';
import FormActions from '../components/FormActions';
import PageContainer from '../components/PageContainer';

/**
 * The page an invitation link opens: /invitations/accept#<token>. Signing
 * in comes first (ProtectedRoute, which brings the person back here). It names
 * the organization and joins it only when the person presses Accept. The token
 * is after the # so it never reaches a server log, and it leaves the address
 * bar once read (a reload still works, from the history state). `?token=` works
 * too.
 */

function initialToken(): string {
  const fromHash = window.location.hash.slice(1);
  if (fromHash) return fromHash;
  const fromQuery = new URLSearchParams(window.location.search).get('token');
  if (fromQuery) return fromQuery;
  const state = window.history.state as { invitationToken?: unknown } | null;
  return typeof state?.invitationToken === 'string' ? state.invitationToken : '';
}

/** The server's explanation (`{ error }`), which the API helpers leave on `response.data`. */
function errorMessage(error: unknown): string {
  const data = (error as { response?: { data?: { error?: unknown } } } | null)?.response?.data;
  return typeof data?.error === 'string' ? data.error : 'This invitation can’t be used.';
}

const personName = (p: { firstName: string | null; lastName: string | null } | null) =>
  p ? [p.firstName, p.lastName].filter(Boolean).join(' ') : '';

const AcceptInvitationPage: React.FC = () => {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const [token] = useState(initialToken);
  const valid = invitationTokenSchema.safeParse({ token }).success;

  useEffect(() => {
    if (window.location.hash || window.location.search) {
      window.history.replaceState({ ...(window.history.state ?? {}), invitationToken: token }, '', window.location.pathname);
    }
  }, [token]);

  const preview = useInvitationPreviewQuery(token, { enabled: valid });
  const accept = useAcceptInvitationMutation();

  let heading: string;
  let body: string;
  if (accept.isSuccess) {
    heading = `You’ve joined ${accept.data.organization.name}`;
    body = accept.data.isAdmin
      ? 'You’re an admin of the organization, so you can manage it and open all of its ledgers.'
      : 'A ledger admin can now add you to the organization’s ledgers.';
  } else if (!valid) {
    heading = 'This invitation link doesn’t work';
    body = 'It isn’t complete. Ask whoever invited you to send the link again.';
  } else if (preview.isPending) {
    heading = 'Checking the invitation…';
    body = '';
  } else if (preview.isError) {
    heading = 'This invitation can’t be used';
    body = errorMessage(preview.error);
  } else {
    const { organization, isAdmin, alreadyMember, invitedBy } = preview.data;
    const by = personName(invitedBy);
    heading = `Join ${organization.name}?`;
    body = alreadyMember
      ? `You’re already a member of ${organization.name}.${isAdmin ? ' Accepting makes you one of its admins.' : ''}`
      : `${by ? `${by} invited you` : 'You’re invited'} to join ${organization.name} as ${isAdmin ? 'an admin' : 'a member'}.` +
        (isAdmin ? ' Admins manage the organization, its members and all of its ledgers.' : '');
  }

  const canAccept = valid && preview.isSuccess && !accept.isSuccess;
  // What accepting leads to, for a member: nothing of the organization's shows until a ledger admin adds them.
  const memberNote = canAccept && !preview.data.isAdmin && !preview.data.alreadyMember;
  // An invitation that has ended can't be revived: only its organization can send another.
  const ended = valid && preview.isError && !accept.isSuccess;

  return (
    <PageContainer>
      <AuthSurface panel>
        <AuthCard
          title={heading}
          {...(body ? { subtitle: body } : {})}
          {...(user?.email
            ? {
                footer: (
                  <>
                    <span>You’re signed in as {user.email}.</span>
                    {!accept.isSuccess && (
                      <>
                        {' '}
                        Not you?{' '}
                        <Button variant="ghost" size="2" className="align-baseline" onClick={() => void logout()}>
                          Sign out
                        </Button>
                        , then open the invitation link again.
                      </>
                    )}
                  </>
                ),
              }
            : {})}
        >
          {memberNote && (
            <Text as="p" size="2" color="gray">
              Once you’ve joined, a ledger admin adds you to the ledgers you’ll share. You see only those.
            </Text>
          )}
          {ended && (
            <Text as="p" size="2" color="gray">
              To get a new invitation, ask an admin of the organization to send one to the email address you sign in with.
            </Text>
          )}
          {accept.isError && (
            <Text as="p" size="2" color="red" role="alert">
              {errorMessage(accept.error)}
            </Text>
          )}
          <FormActions>
            {canAccept ? (
              <>
                <Button size="3" variant="soft" color="gray" onClick={() => navigate('/')}>
                  Not now
                </Button>
                <Button size="3" onClick={() => accept.mutate(token)} loading={accept.isPending}>
                  Accept invitation
                </Button>
              </>
            ) : (
              <Button size="3" onClick={() => navigate('/')}>
                {accept.isSuccess ? 'Open Nuggets' : 'Go to Nuggets'}
              </Button>
            )}
          </FormActions>
        </AuthCard>
      </AuthSurface>
    </PageContainer>
  );
};

export default AcceptInvitationPage;
