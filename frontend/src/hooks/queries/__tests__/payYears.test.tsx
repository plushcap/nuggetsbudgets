import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useClosePayYearMutation, usePayYearQuery, useReopenPayYearMutation } from '../payYears';
import { useCreatePaycheckMutation, useUploadPaycheckAttachmentsMutation } from '../paychecks';
import { useUpdateW2Mutation, useUploadW2AttachmentsMutation } from '../w2s';
import {
  useCreateHouseholdPersonMutation,
  useDeleteSocialSecurityStatementMutation,
  useUpdateHouseholdPersonMutation,
  useUploadSocialSecurityStatementMutation,
} from '../retirement';
import { paycheckKeys, payYearKeys, retirementKeys, w2Keys } from '../keys';
import {
  closePayYear,
  createHouseholdPerson,
  createPaycheck,
  deleteSocialSecurityStatement,
  getPayYear,
  reopenPayYear,
  updateHouseholdPerson,
  updateW2,
  uploadPaycheckAttachments,
  uploadSocialSecurityStatement,
  uploadW2Attachments,
} from '../../../services/api';

/**
 * Pay years: a close or a reopen shows the year's answer at once and fetches again every pay year
 * and the paycheck and W-2 lists; a paycheck or W-2 write that moves the figures fetches the pay
 * years again, a document doesn't; a write refused because its year was closed meanwhile
 * (PAY_YEAR_CLOSED) does, so the pages show the lock; so do a person renamed and their Social
 * Security statement uploaded or deleted, which a pay year names and checks against.
 */

vi.mock('../../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/api')>();
  return {
    ...actual,
    closePayYear: vi.fn(),
    reopenPayYear: vi.fn(),
    getPayYear: vi.fn(),
    createPaycheck: vi.fn(),
    uploadPaycheckAttachments: vi.fn(),
    updateW2: vi.fn(),
    uploadW2Attachments: vi.fn(),
    createHouseholdPerson: vi.fn(),
    updateHouseholdPerson: vi.fn(),
    uploadSocialSecurityStatement: vi.fn(),
    deleteSocialSecurityStatement: vi.fn(),
  };
});

const PERSON = '0190a000-0029-7000-8000-000000000001';
const summary = { person: { uuid: PERSON, name: 'Robin' }, tax_year: 2025, status: 'closed' } as never;

const setup = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  client.setQueryData(payYearKeys.list({}), { pay_years: [] });
  client.setQueryData(payYearKeys.detail(PERSON, 2024), { tax_year: 2024 });
  client.setQueryData(paycheckKeys.list({ page: 1 }), { paychecks: [] });
  client.setQueryData(w2Keys.list({ page: 1 }), { w2s: [] });
  client.setQueryData(paycheckKeys.categories(), { groups: [] });
  return { client, wrapper };
};

const stale = (client: QueryClient, key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;

/** A refusal as the API helpers reject with it. */
const refused = (code: string) => Object.assign(new Error('refused'), { status: 409, code });

describe('Closing and reopening a pay year', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each<[string, () => { mutateAsync: (args: { personUuid: string; year: number }) => Promise<unknown> }, () => void]>([
    ['closed', () => useClosePayYearMutation(), () => vi.mocked(closePayYear).mockResolvedValue(summary)],
    ['reopened', () => useReopenPayYearMutation(), () => vi.mocked(reopenPayYear).mockResolvedValue(summary)],
  ])('shows the year’s answer once %s, and fetches the pay years and the paycheck and W-2 lists again', async (_what, hook, answer) => {
    answer();
    const { client, wrapper } = setup();
    const { result } = renderHook(hook, { wrapper });
    await result.current.mutateAsync({ personUuid: PERSON, year: 2025 });
    expect(client.getQueryData(payYearKeys.detail(PERSON, 2025))).toBe(summary);
    await waitFor(() => expect(stale(client, payYearKeys.list({}))).toBe(true));
    expect(stale(client, payYearKeys.detail(PERSON, 2024))).toBe(true);
    expect(stale(client, paycheckKeys.list({ page: 1 }))).toBe(true);
    expect(stale(client, w2Keys.list({ page: 1 }))).toBe(true);
    expect(stale(client, paycheckKeys.categories())).toBe(false);
  });
});

describe('The paycheck and W-2 writes', () => {
  beforeEach(() => vi.clearAllMocks());

  it('fetch the pay years again after a paycheck is saved, not after a document is added', async () => {
    vi.mocked(createPaycheck).mockResolvedValue({} as never);
    vi.mocked(uploadPaycheckAttachments).mockResolvedValue(undefined);
    const { client, wrapper } = setup();
    const { result: upload } = renderHook(() => useUploadPaycheckAttachmentsMutation(), { wrapper });
    await upload.current.mutateAsync({ uuid: 'p1', files: [] });
    await waitFor(() => expect(stale(client, paycheckKeys.list({ page: 1 }))).toBe(true));
    expect(stale(client, payYearKeys.list({}))).toBe(false);

    const { result: create } = renderHook(() => useCreatePaycheckMutation(), { wrapper });
    await create.current.mutateAsync({} as never);
    await waitFor(() => expect(stale(client, payYearKeys.list({}))).toBe(true));
  });

  it('fetch the pay years again after a W-2 is saved, not after a document is added', async () => {
    vi.mocked(updateW2).mockResolvedValue({} as never);
    vi.mocked(uploadW2Attachments).mockResolvedValue(undefined);
    const { client, wrapper } = setup();
    const { result: upload } = renderHook(() => useUploadW2AttachmentsMutation(), { wrapper });
    await upload.current.mutateAsync({ uuid: 'w1', files: [] });
    await waitFor(() => expect(stale(client, w2Keys.list({ page: 1 }))).toBe(true));
    expect(stale(client, payYearKeys.list({}))).toBe(false);

    const { result: update } = renderHook(() => useUpdateW2Mutation(), { wrapper });
    await update.current.mutateAsync({ uuid: 'w1', body: {} as never });
    await waitFor(() => expect(stale(client, payYearKeys.list({}))).toBe(true));
  });

  it.each<[string, () => { mutateAsync: (args: never) => Promise<unknown> }, () => void]>([
    ['a paycheck', () => useCreatePaycheckMutation(), () => vi.mocked(createPaycheck).mockRejectedValue(refused('PAY_YEAR_CLOSED'))],
    ['a W-2', () => useUpdateW2Mutation(), () => vi.mocked(updateW2).mockRejectedValue(refused('PAY_YEAR_CLOSED'))],
  ])('fetch the pay years again when %s is refused because its year was closed meanwhile, and only then', async (_what, hook, refuse) => {
    refuse();
    const { client, wrapper } = setup();
    const { result } = renderHook(hook, { wrapper });
    await expect((result.current.mutateAsync as (a: unknown) => Promise<unknown>)({ uuid: 'x', body: {} })).rejects.toThrow('refused');
    await waitFor(() => expect(stale(client, payYearKeys.list({}))).toBe(true));
    // Nothing was saved: the lists stay as they are.
    expect(stale(client, paycheckKeys.list({ page: 1 }))).toBe(false);
    expect(stale(client, w2Keys.list({ page: 1 }))).toBe(false);
  });

  it('leave the pay years alone on any other refusal', async () => {
    vi.mocked(createPaycheck).mockRejectedValue(refused('DUPLICATE_PAYCHECK'));
    const { client, wrapper } = setup();
    const { result } = renderHook(() => useCreatePaycheckMutation(), { wrapper });
    await expect(result.current.mutateAsync({} as never)).rejects.toThrow('refused');
    expect(stale(client, payYearKeys.list({}))).toBe(false);
  });
});

describe('The household people’s writes the pay years read', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each<[string, () => { mutateAsync: (args: never) => Promise<unknown> }, () => void, unknown]>([
    ['a person is renamed', () => useUpdateHouseholdPersonMutation(), () => vi.mocked(updateHouseholdPerson).mockResolvedValue({} as never), { uuid: PERSON, data: { name: 'Rob' } }],
    ['a Social Security statement is uploaded', () => useUploadSocialSecurityStatementMutation(), () => vi.mocked(uploadSocialSecurityStatement).mockResolvedValue({} as never), { personUuid: PERSON, file: new File(['x'], 'ssa.pdf') }],
    ['a Social Security statement is deleted', () => useDeleteSocialSecurityStatementMutation(), () => vi.mocked(deleteSocialSecurityStatement).mockResolvedValue(undefined as never), PERSON],
  ])('fetch the pay years again when %s, with the retirement data', async (_what, hook, answer, args) => {
    answer();
    const { client, wrapper } = setup();
    client.setQueryData(retirementKeys.all, { any: true });
    const { result } = renderHook(hook, { wrapper });
    await (result.current.mutateAsync as (a: unknown) => Promise<unknown>)(args);
    await waitFor(() => expect(stale(client, payYearKeys.list({}))).toBe(true));
    expect(stale(client, payYearKeys.detail(PERSON, 2024))).toBe(true);
    expect(stale(client, retirementKeys.all)).toBe(true);
  });

  it('leave the pay years alone when a person is added: no pay year names them yet', async () => {
    vi.mocked(createHouseholdPerson).mockResolvedValue({} as never);
    const { client, wrapper } = setup();
    client.setQueryData(retirementKeys.all, { any: true });
    const { result } = renderHook(() => useCreateHouseholdPersonMutation(), { wrapper });
    await result.current.mutateAsync({} as never);
    await waitFor(() => expect(stale(client, retirementKeys.all)).toBe(true));
    expect(stale(client, payYearKeys.list({}))).toBe(false);
  });
});

describe('A pay year’s query', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['without a person', undefined, 2025],
    ['for a year no pay year can be', PERSON, 1969],
    ['without a year', PERSON, undefined],
  ])('asks nothing %s', async (_what, person, year) => {
    const { wrapper } = setup();
    const { result } = renderHook(() => usePayYearQuery(person, year), { wrapper });
    expect(result.current.fetchStatus).toBe('idle');
    expect(getPayYear).not.toHaveBeenCalled();
  });

  it('asks for the person’s year', async () => {
    vi.mocked(getPayYear).mockResolvedValue(summary);
    const { wrapper } = setup();
    const { result } = renderHook(() => usePayYearQuery(PERSON, 2025), { wrapper });
    await waitFor(() => expect(result.current.data).toBe(summary));
    expect(getPayYear).toHaveBeenCalledWith(PERSON, 2025);
  });
});
