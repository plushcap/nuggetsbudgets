import { MutationCache, type MutationMeta } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { apiErrorMessage } from '../utils/errors';

declare module '@tanstack/react-query' {
  interface Register {
    mutationMeta: {
      /**
       * Toasted when the mutation fails: the server's reason when it gave one, else this
       * (`apiErrorMessage`). A mutation without it toasts nothing here: its callers say it.
       */
      errorMessage?: string;
    };
  }
}

/**
 * The failure toast of a mutation that declares `meta: { errorMessage }`.
 *
 * Unlike a failed query's toast (queryClient.ts), it is shown on an expired session too, as
 * each caller's own toast was before it moved here: the text is then the expiry's own ("Your
 * session has expired").
 */
export function toastMutationError(error: unknown, meta: MutationMeta | undefined): void {
  if (meta?.errorMessage === undefined) return;
  toast.error(apiErrorMessage(error, meta.errorMessage));
}

/** The mutation cache the app's client (and the tests' client) is built with. */
export const createMutationCache = (): MutationCache =>
  new MutationCache({ onError: (error, _variables, _context, mutation) => toastMutationError(error, mutation.meta) });
