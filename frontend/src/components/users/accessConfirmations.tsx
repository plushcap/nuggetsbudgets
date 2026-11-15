import { Lock } from 'lucide-react';
import type { UseConfirmationOptions } from '../../hooks/useConfirmation';

/**
 * What the Users pages ask before ending someone's access. Each says what the server ends with
 * the change: locking revokes the sessions and the MCP tokens; turning sign-in off revokes the
 * sessions and keeps the tokens (a service account works through them).
 */

/** Before locking an account. */
export const lockConfirmation = (name: string): UseConfirmationOptions => ({
  title: 'Lock account',
  message: `Lock ${name}’s account?`,
  variant: 'danger',
  icon: <Lock size={20} />,
  confirmText: 'Lock account',
  cancelText: 'Cancel',
  details: [
    'Every session ends: they are signed out everywhere',
    'Every MCP token is revoked, and stays revoked after an unlock',
    'They can’t sign in until the account is unlocked',
  ],
});

/** Before turning off interactive sign-in (making the account a service account). */
export const signInOffConfirmation = (name: string): UseConfirmationOptions => ({
  title: 'Turn off sign-in',
  message: `Turn off sign-in for ${name}?`,
  variant: 'warning',
  confirmText: 'Turn off sign-in',
  cancelText: 'Cancel',
  details: [
    'Every session ends: they are signed out everywhere',
    'Password and passkey sign-in are refused until it is turned back on',
    'Their MCP tokens keep working, as a service account’s do; lock the account to end those too',
  ],
});
