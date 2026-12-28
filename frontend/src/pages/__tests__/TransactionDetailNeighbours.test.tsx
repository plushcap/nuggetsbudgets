import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Route, Routes, useLocation } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import { emptyChat } from '../../test/fixtures';
import TransactionDetailPage from '../TransactionDetailPage';

/**
 * The transaction page's previous and next arrows: they follow the list the page was opened
 * from (the filters that list recorded for the session), keep that list to go back to, and
 * aren't there for a page opened any other way.
 */

const A = '0190a000-0000-7000-8000-00000000000a';
const B = '0190a000-0000-7000-8000-00000000000b';
const C = '0190a000-0000-7000-8000-00000000000c';
const ORDER = [A, B, C];

const transactionOf = (uuid: string) => ({
  id: ORDER.indexOf(uuid) + 1,
  uuid,
  amount: -10 - ORDER.indexOf(uuid),
  transaction_date: '2026-06-12',
  type: 'expense',
  status: 'cleared',
  review_status: 'needs review',
  account_id: 3,
  budget_item_id: null,
  merchant_id: null,
  budget_period_id: null,
  assigned_to: null,
  notes: '',
  description: `Shop ${uuid.slice(-1)}`,
  merchant_name: `Shop ${uuid.slice(-1)}`,
  parent_transaction_id: null,
  parent_transaction_uuid: null,
  is_split_parent: false,
  account_class: 'Asset',
  tags: [],
  split_children: [],
});
/** A split of B: a tag's list holds it, and its page is B's. */
const SPLIT = '0190a000-0000-7000-8000-0000000000b1';
const transactions: Record<string, ReturnType<typeof transactionOf>> = {
  ...Object.fromEntries(ORDER.map((uuid) => [uuid, transactionOf(uuid)])),
  [SPLIT]: { ...transactionOf(B), id: 9, uuid: SPLIT, parent_transaction_id: 2, parent_transaction_uuid: B } as unknown as ReturnType<typeof transactionOf>,
};

vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  const noop = () => ({ mutateAsync: vi.fn().mockResolvedValue({}), isPending: false });
  const empty: never[] = [];
  return {
    ...actual,
    useTransactionQuery: (uuid: string | undefined) => ({ data: uuid ? transactions[uuid] : undefined, isLoading: false }),
    useBudgetItemsQuery: () => ({ data: empty }),
    useBudgetPeriodsQuery: () => ({ data: empty }),
    useMerchantsQuery: () => ({ data: empty }),
    useAccountsQuery: () => ({ data: empty }),
    useUsersQuery: () => ({ data: empty }),
    useTagsQuery: () => ({ data: empty }),
    useTransactionTagsQuery: () => ({ data: empty }),
    useRecordDocumentsQuery: () => ({ data: { attachments: empty } }),
    useTransactionOrderQuery: () => ({ data: undefined }),
    useAccountTransactionsQuery: () => ({ data: undefined, isLoading: false }),
    useUploadRecordDocumentsMutation: noop,
    useUnlinkDocumentMutation: noop,
    useDeleteDocumentMutation: noop,
    useLinkDocumentMutation: noop,
    useDocumentFoldersQuery: () => ({ data: undefined }),
    useDocumentsQuery: () => ({ data: undefined, isLoading: false }),
    useUpdateTransactionMutation: noop,
    useDeleteTransactionMutation: noop,
    useSplitTransactionMutation: noop,
    useUnsplitTransactionMutation: noop,
    useCreateMerchantMutation: noop,
  };
});
// The chat's message box keeps its unsent words by who is signed in, and in which ledger.
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { uuid: 'josh' }, activeTenant: { uuid: 'home' } }) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const Where = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
};

const renderAt = (route: string) =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/transactions/:uuid" element={<TransactionDetailPage />} />
        <Route path="*" element={<div>The list</div>} />
      </Routes>
      <Where />
    </Theme>,
    { route },
  );

const LIST_KEY = 'nuggets-transaction-list-context';
/** The Tasks list's filters, as its page records them for the session. */
const TASKS = { review_status: 'needs review', assigned_to_or_unassigned: '1' };
const fromTasks = (uuid: string, extra = '') => `/transactions/${uuid}?${extra}returnTo=${encodeURIComponent('/tasks?page=2')}`;

/** Where A is in the list: the last row of its page 2, at 50 rows a page (B and C are on page 3). */
let POSITION = 99;

let api: ReturnType<typeof mockApi>;
const neighbourCalls = () => api.calls('GET /transactions/:uuid/neighbours').map((call) => ({ uuid: call.params.uuid, query: Object.fromEntries(call.query) }));
const arrows = () => within(screen.getByRole('navigation', { name: 'Transactions in the list' }));
const where = () => screen.getByTestId('where').textContent;

beforeEach(() => {
  sessionStorage.clear();
  POSITION = 99;
  api = mockApi({
    ...emptyChat,
    'GET /transactions/:uuid/neighbours': ({ params }: ApiRequest) => {
      const at = ORDER.indexOf(params.uuid);
      return { previous: ORDER[at - 1] ?? null, next: ORDER[at + 1] ?? null, position: POSITION + at };
    },
    'GET /tags/:tagUuid/transactions/:uuid/neighbours': ({ params }: ApiRequest) => {
      // The tag's list: A, the split of B, C (B itself, a split's parent, isn't in it).
      if (params.uuid === SPLIT) return { previous: A, next: C, position: 1 };
      const at = ORDER.indexOf(params.uuid);
      return { previous: ORDER[at - 1] ?? null, next: ORDER[at + 1] ?? null, position: at };
    },
    // The next transaction is fetched ahead.
    'GET /transactions/:uuid': ({ params }: ApiRequest) => transactions[params.uuid],
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TransactionDetailPage: previous and next', () => {
  it('shows no arrows, and asks for no neighbours, when the page was not opened from a list', async () => {
    sessionStorage.setItem(LIST_KEY, JSON.stringify({ address: '/tasks?page=2', params: TASKS }));
    renderAt(`/transactions/${B}`);
    expect(await screen.findByRole('heading', { level: 1, name: /Shop b/ })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Transactions in the list' })).not.toBeInTheDocument();
    expect(neighbourCalls()).toEqual([]);
  });

  it('shows none when the list it came from recorded nothing, or another page did', async () => {
    const first = renderAt(fromTasks(B));
    await screen.findByRole('heading', { level: 1, name: /Shop b/ });
    expect(screen.queryByRole('navigation', { name: 'Transactions in the list' })).not.toBeInTheDocument();
    first.unmount();

    // The Transactions list's filters are not the Tasks list's; nor are another page of Tasks'
    // (the list recorded is the one shown last, at its own address).
    sessionStorage.setItem(LIST_KEY, JSON.stringify({ address: '/transactions?page=2', params: {} }));
    const second = renderAt(fromTasks(B));
    await screen.findByRole('heading', { level: 1, name: /Shop b/ });
    expect(screen.queryByRole('navigation', { name: 'Transactions in the list' })).not.toBeInTheDocument();
    second.unmount();

    sessionStorage.setItem(LIST_KEY, JSON.stringify({ address: '/tasks?page=3', params: TASKS }));
    renderAt(fromTasks(B));
    await screen.findByRole('heading', { level: 1, name: /Shop b/ });
    expect(screen.queryByRole('navigation', { name: 'Transactions in the list' })).not.toBeInTheDocument();
    expect(neighbourCalls()).toEqual([]);
  });

  it.each([
    ['not JSON', '{'],
    ['no filters', JSON.stringify({ address: '/tasks?page=2' })],
    ['filters that are not text', JSON.stringify({ address: '/tasks?page=2', params: { account_id: 3 } })],
    ['a list of filters', JSON.stringify({ address: '/tasks?page=2', params: ['review_status'] })],
  ])('reads a stored list that is %s as no list', async (_name, stored) => {
    sessionStorage.setItem(LIST_KEY, stored);
    renderAt(fromTasks(B));
    await screen.findByRole('heading', { level: 1, name: /Shop b/ });
    expect(screen.queryByRole('navigation', { name: 'Transactions in the list' })).not.toBeInTheDocument();
    expect(neighbourCalls()).toEqual([]);
  });

  it("asks for the neighbours in the list's own filters, and links to them with the list to go back to", async () => {
    sessionStorage.setItem(LIST_KEY, JSON.stringify({ address: '/tasks?page=2', params: { ...TASKS, page: '2', limit: '50' } }));
    renderAt(fromTasks(B));

    const previous = await arrows().findByRole('link', { name: 'Previous transaction' });
    expect(previous).toHaveAttribute('href', fromTasks(A));
    expect(arrows().getByRole('link', { name: 'Next transaction' })).toHaveAttribute('href', fromTasks(C));
    // The filters as the list sent them; its page and size are not filters.
    expect(neighbourCalls()).toEqual([{ uuid: B, query: TASKS }]);
    expect(api.unhandled).toEqual([]);
  });

  it('steps to the next transaction and the one after, with the same list, and stops at its end', async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(LIST_KEY, JSON.stringify({ address: '/tasks?page=2', params: TASKS }));
    renderAt(fromTasks(A));
    await screen.findByRole('heading', { level: 1, name: /Shop a/ });
    // The first of the list has nothing before it: the arrow is there, and disabled.
    expect(await arrows().findByRole('link', { name: 'Next transaction' })).toBeInTheDocument();
    expect(arrows().getByRole('button', { name: 'Previous transaction' })).toBeDisabled();

    await user.click(arrows().getByRole('link', { name: 'Next transaction' }));
    expect(await screen.findByRole('heading', { level: 1, name: /Shop b/ })).toBeInTheDocument();
    expect(where()).toBe(fromTasks(B));

    await user.click(await arrows().findByRole('link', { name: 'Next transaction' }));
    expect(await screen.findByRole('heading', { level: 1, name: /Shop c/ })).toBeInTheDocument();
    await waitFor(() => expect(arrows().getByRole('button', { name: 'Next transaction' })).toBeDisabled());
    expect(arrows().getByRole('link', { name: 'Previous transaction' })).toHaveAttribute('href', fromTasks(B));
    expect(neighbourCalls()).toEqual([A, B, C].map((uuid) => ({ uuid, query: TASKS })));

    // Back is still the list it was opened from, at its page.
    await user.click(screen.getByRole('button', { name: 'Go back' }));
    expect(await screen.findByText('The list')).toBeInTheDocument();
    expect(where()).toBe('/tasks?page=2');
  });

  it('keeps editing from one transaction to the next, and starts each from what is saved', async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(LIST_KEY, JSON.stringify({ address: '/tasks?page=2', params: TASKS }));
    renderAt(fromTasks(A, 'edit=true&'));
    const notes = await screen.findByRole('textbox', { name: /notes/i });
    await user.type(notes, 'about a');

    const next = await arrows().findByRole('link', { name: 'Next transaction' });
    expect(next).toHaveAttribute('href', fromTasks(B, 'edit=true&'));
    await user.click(next);

    expect(await screen.findByRole('heading', { level: 1, name: /Shop b/ })).toBeInTheDocument();
    // The next one's own form: nothing typed for the last one is left in it.
    expect(await screen.findByRole('textbox', { name: /notes/i })).toHaveValue('');
  });

  it('Back returns to the page of the list that holds the transaction stepped to', async () => {
    const user = userEvent.setup();
    // The list keeps its page in its address, at 50 rows a page.
    sessionStorage.setItem(LIST_KEY, JSON.stringify({ address: '/tasks?page=2', params: TASKS, pageSize: 50 }));
    renderAt(fromTasks(A));
    await screen.findByRole('heading', { level: 1, name: /Shop a/ });
    await user.click(await arrows().findByRole('link', { name: 'Next transaction' }));
    await screen.findByRole('heading', { level: 1, name: /Shop b/ });
    // The arrows keep the list's own address: it names the list they step through.
    expect(where()).toBe(fromTasks(B));
    await arrows().findByRole('link', { name: 'Next transaction' });
    await user.click(screen.getByRole('button', { name: 'Go back' }));
    expect(await screen.findByText('The list')).toBeInTheDocument();
    expect(where()).toBe('/tasks?page=3');
  });

  it('Back returns to the page as opened while it holds the transaction, and to page 1 without a page', async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(LIST_KEY, JSON.stringify({ address: '/tasks?page=2', params: TASKS, pageSize: 50 }));
    const first = renderAt(fromTasks(A));
    await arrows().findByRole('link', { name: 'Next transaction' });
    await user.click(screen.getByRole('button', { name: 'Go back' }));
    expect(where()).toBe('/tasks?page=2');
    first.unmount();

    POSITION = 3;
    sessionStorage.setItem(LIST_KEY, JSON.stringify({ address: '/tasks?page=2', params: TASKS, pageSize: 50 }));
    renderAt(fromTasks(A));
    await arrows().findByRole('link', { name: 'Next transaction' });
    await user.click(screen.getByRole('button', { name: 'Go back' }));
    expect(where()).toBe('/tasks');
  });

  it('steps through a tag’s list with the tag’s own neighbours', async () => {
    const TAG = '0190a000-0000-7000-8000-0000000000f0';
    const fromTag = (uuid: string) => `/transactions/${uuid}?returnTo=${encodeURIComponent(`/tags/${TAG}`)}`;
    sessionStorage.setItem(LIST_KEY, JSON.stringify({ address: `/tags/${TAG}`, params: {}, tagUuid: TAG }));
    renderAt(fromTag(B));
    expect(await arrows().findByRole('link', { name: 'Next transaction' })).toHaveAttribute('href', fromTag(C));
    expect(arrows().getByRole('link', { name: 'Previous transaction' })).toHaveAttribute('href', fromTag(A));
    expect(neighbourCalls()).toEqual([]);
    expect(api.calls('GET /tags/:tagUuid/transactions/:uuid/neighbours').map((call) => call.params)).toEqual([{ tagUuid: TAG, uuid: B }]);
    expect(api.unhandled).toEqual([]);
  });

  it('steps from a split’s own place in a tag’s list, on its parent’s page', async () => {
    const TAG = '0190a000-0000-7000-8000-0000000000f0';
    const returnTo = encodeURIComponent(`/tags/${TAG}`);
    sessionStorage.setItem(LIST_KEY, JSON.stringify({ address: `/tags/${TAG}`, params: {}, tagUuid: TAG }));
    renderAt(`/transactions/${SPLIT}?returnTo=${returnTo}`);
    expect(await screen.findByRole('heading', { level: 1, name: /Shop b/ })).toBeInTheDocument();
    await waitFor(() => expect(where()).toBe(`/transactions/${B}?returnTo=${returnTo}&split=${SPLIT}`));
    expect(await arrows().findByRole('link', { name: 'Next transaction' })).toHaveAttribute('href', `/transactions/${C}?returnTo=${returnTo}`);
    const asked = api.calls('GET /tags/:tagUuid/transactions/:uuid/neighbours').map((call) => call.params.uuid);
    expect(asked[asked.length - 1]).toBe(SPLIT);
    expect(asked).not.toContain(B);
  });

  it('reads a stored tag that is not a uuid as no list', async () => {
    sessionStorage.setItem(LIST_KEY, JSON.stringify({ address: '/tags/x', params: {}, tagUuid: '../admin' }));
    renderAt(`/transactions/${B}?returnTo=${encodeURIComponent('/tags/x')}`);
    await screen.findByRole('heading', { level: 1, name: /Shop b/ });
    expect(screen.queryByRole('navigation', { name: 'Transactions in the list' })).not.toBeInTheDocument();
  });

  it('has no keyboard shortcut for the arrows', async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(LIST_KEY, JSON.stringify({ address: '/tasks?page=2', params: TASKS }));
    renderAt(fromTasks(B));
    await arrows().findByRole('link', { name: 'Next transaction' });
    await user.keyboard('jk');
    expect(where()).toBe(fromTasks(B));
  });
});
