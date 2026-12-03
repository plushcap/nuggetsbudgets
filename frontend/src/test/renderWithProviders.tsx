import type { ReactElement, ReactNode } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMutationCache } from '../queries/mutationErrors';

/**
 * A QueryClient configured for deterministic tests (no retries, no caching), with the app's
 * mutation cache: a mutation that declares `meta.errorMessage` toasts its failure, as in the app.
 */
export function makeTestQueryClient(): QueryClient {
  return new QueryClient({
    mutationCache: createMutationCache(),
    defaultOptions: {
      queries: { retry: false, staleTime: 0, gcTime: Infinity },
      mutations: { retry: false },
    },
  });
}

/** Render a component wrapped in a fresh QueryClient + MemoryRouter. */
export function renderWithProviders(
  ui: ReactElement,
  { client = makeTestQueryClient(), route = '/' }: { client?: QueryClient; route?: string } = {}
) {
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
      </QueryClientProvider>
    );
  }
  return { client, ...render(ui, { wrapper: Wrapper }) };
}
