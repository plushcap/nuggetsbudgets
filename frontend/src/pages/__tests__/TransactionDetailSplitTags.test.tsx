import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi } from '../../test/apiServer';
import { emptyChat } from '../../test/fixtures';
import TransactionDetailPage from '../TransactionDetailPage';

/**
 * GET /api/transactions/:uuid listed the splits without their tags, so re-editing them
 * sent `tag_ids: []`, and the re-split replaced them with untagged ones. Now the answer has
 * them, and the editor sends each split by its uuid with only what was changed, so its tags
 * and category stay; a split whose tags the page doesn't have (an answer a production build
 * kept although it didn't match its schema) isn't edited at all.
 */

const splitTransaction = vi.hoisted(() => vi.fn().mockResolvedValue({}));
const updateTransaction = vi.hoisted(() => vi.fn().mockResolvedValue({}));
const PARENT_UUID = '0190a000-0000-7000-8000-0000000000a1';

const tag = (id: number, name: string) => ({ id, uuid: `0190a000-0000-7000-8000-00000000${String(id).padStart(4, '0')}`, name, color: '#2563eb', icon: null });
const trip = tag(1, 'Trip');
const kids = tag(2, 'Kids');
const food = { id: 5, uuid: '0190a000-0000-7000-8000-00000000c005', name: 'Food', parent_uuid: null, level: 1, designation: 'expense', side: 'expense', goes_to_uuid: null, icon: 'Tag', description: null, notes: null, budget_item_count: 0 };

const child = (id: number, amount: number, tags: ReturnType<typeof tag>[] | undefined) => ({
  id,
  uuid: `0190a000-0000-7000-8000-0000000001${String(id).padStart(2, '0')}`,
  amount,
  description: 'Shop',
  budget_item_id: null,
  budget_period_id: null,
  budget_period_item_id: null,
  budget_item_name: null as string | null,
  budget_item_uuid: null,
  status: 'cleared',
  review_status: 'reviewed',
  transaction_date: '2026-06-12',
  type: 'expense',
  category_uuid: null as string | null,
  category_name: null as string | null,
  category_source: null as string | null,
  category_rule_name: null as string | null,
  ...(tags === undefined ? {} : { tags }),
});

let splitChildren: ReturnType<typeof child>[] = [];
const transaction = () => ({
  id: 7,
  uuid: PARENT_UUID,
  amount: -40,
  transaction_date: '2026-06-12',
  type: 'expense',
  status: 'cleared',
  review_status: 'reviewed',
  account_id: 3,
  budget_item_id: null,
  merchant_id: null,
  budget_period_id: null,
  assigned_to: null,
  notes: '',
  description: 'Shop',
  merchant_name: 'Corner Store',
  parent_transaction_id: null,
  parent_transaction_uuid: null,
  is_split_parent: true,
  account_class: 'Asset',
  tags: [],
  split_children: splitChildren,
});
let current = transaction();

vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  const noop = () => ({ mutateAsync: vi.fn().mockResolvedValue({}), isPending: false });
  const empty: never[] = [];
  return {
    ...actual,
    useTransactionQuery: () => ({ data: current, isLoading: false }),
    useBudgetItemsQuery: () => ({ data: empty }),
    useBudgetPeriodsQuery: () => ({ data: empty }),
    useMerchantsQuery: () => ({ data: empty }),
    useAccountsQuery: () => ({ data: empty }),
    useUsersQuery: () => ({ data: empty }),
    useTagsQuery: () => ({ data: [trip, kids] }),
    useCategoriesQuery: () => ({ data: [food] }),
    useTransactionTagsQuery: () => ({ data: empty }),
    useRecordDocumentsQuery: () => ({ data: { attachments: empty } }),
    useTransactionOrderQuery: () => ({ data: undefined }),
    useUploadRecordDocumentsMutation: noop,
    useUnlinkDocumentMutation: noop,
    useDeleteDocumentMutation: noop,
    useLinkDocumentMutation: noop,
    useDocumentFoldersQuery: () => ({ data: undefined }),
    useDocumentsQuery: () => ({ data: undefined, isLoading: false }),
    useUpdateTransactionMutation: () => ({ mutateAsync: updateTransaction, isPending: false }),
    useDeleteTransactionMutation: noop,
    useSplitTransactionMutation: () => ({ mutateAsync: splitTransaction, isPending: false }),
    useUnsplitTransactionMutation: noop,
    useCreateMerchantMutation: noop,
  };
});

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => vi.fn(), useParams: () => ({ uuid: PARENT_UUID }) };
});
// The chat's message box keeps its unsent words by who is signed in, and in which ledger.
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { uuid: 'josh' }, activeTenant: { uuid: 'home' } }) }));
vi.mock('react-hot-toast', () => {
  const toast = { success: vi.fn(), error: vi.fn() };
  return { default: toast, toast };
});
import toast from 'react-hot-toast';

const renderPage = () => renderWithProviders(<Theme><TransactionDetailPage /></Theme>, { route: '/' });

describe("TransactionDetailPage: a split's tags", () => {
  // The hooks above are stubbed; the activity still fetches, so the API stand-in answers it,
  // and a request it doesn't answer fails the test.
  let api: ReturnType<typeof mockApi>;
  beforeEach(() => {
    splitTransaction.mockClear();
    vi.mocked(toast.error).mockClear();
    api = mockApi({
      ...emptyChat,
    });
  });
  afterEach(() => {
    splitChildren = [];
    current = transaction();
    expect(api.unhandled).toEqual([]);
    vi.unstubAllGlobals();
  });

  it('shows each split with its tags, and sends a changed amount alone', async () => {
    splitChildren = [child(11, -25, [trip, kids]), child(12, -15, [])];
    current = transaction();
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText('Trip')).toBeInTheDocument();
    expect(screen.getByText('Kids')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /edit splits/i }));
    for (const [split, amount] of [[1, '30'], [2, '10']] as const) {
      await user.click(screen.getByRole('button', { name: `Change split ${split}` }));
      expect(screen.getByLabelText(/^Amount/)).toHaveFocus();
      expect(screen.getByRole('button', { name: /save splits/i })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Remove split 1' })).toBeDisabled();
      const box = screen.getByLabelText(/^Amount/);
      await user.clear(box);
      await user.type(box, amount);
      await user.click(screen.getByRole('button', { name: `Update split ${split}` }));
      expect(screen.getByRole('button', { name: `Change split ${split}` })).toHaveFocus();
    }
    await user.click(screen.getByRole('button', { name: /save splits/i }));
    await waitFor(() => expect(splitTransaction).toHaveBeenCalledTimes(1));
    expect(splitTransaction).toHaveBeenCalledWith([
      PARENT_UUID,
      [{ uuid: splitChildren[0]!.uuid, amount: -30 }, { uuid: splitChildren[1]!.uuid, amount: -10 }],
      false,
    ]);
  });

  // Over the editor, which is a dialog itself.
  it('asks before removing a split that paid a bill, naming the bill, and saves once confirmed', async () => {
    const refusal = { code: 'SPLIT_PAYS_BILL', bills: [{ name: 'Internet', due_date: '2026-06-01' }] };
    splitTransaction.mockRejectedValueOnce(Object.assign(new Error('Nothing was saved'), { status: 409, code: refusal.code, response: { data: refusal } }));
    splitChildren = [child(11, -25, []), child(12, -15, [])];
    current = transaction();
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: /edit splits/i }));
    await user.click(screen.getByRole('button', { name: 'Remove split 1' }));
    await user.type(screen.getByLabelText(/^Amount/), '25');
    await user.click(screen.getByRole('button', { name: 'Add split' }));
    await user.click(screen.getByRole('button', { name: /save splits/i }));
    const confirmation = await screen.findByRole('alertdialog', { name: 'Remove the payment from a bill?' });
    expect(confirmation).toHaveTextContent(/Internet, due Jun 1, 2026, was paid by a split this removes/);
    expect(splitTransaction).toHaveBeenCalledTimes(1);
    await user.click(within(confirmation).getByRole('button', { name: 'Remove payment' }));
    await waitFor(() => expect(splitTransaction).toHaveBeenCalledTimes(2));
    const [first, second] = splitTransaction.mock.calls.map(([args]) => args as unknown[]);
    expect(second).toEqual([...first!.slice(0, 2), true]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('shows each split with its category, in the editor only one a person chose, and sends none unchanged', async () => {
    splitChildren = [
      { ...child(11, -25, []), category_uuid: food.uuid, category_name: 'Food', category_source: 'manual' },
      { ...child(12, -15, []), category_uuid: food.uuid, category_name: 'Food', category_source: 'rule', category_rule_name: 'Shop rule' },
    ];
    current = transaction();
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText(/Food · Chosen by hand/)).toBeInTheDocument();
    expect(screen.getByText(/Food · From the rule “Shop rule”/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /edit splits/i }));
    expect(screen.getAllByText('Category: Food')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: /save splits/i }));
    await waitFor(() => expect(splitTransaction).toHaveBeenCalledTimes(1));
    const [, splits] = splitTransaction.mock.calls[0]![0] as [string, object[]];
    expect(splits).toEqual([{ uuid: splitChildren[0]!.uuid, amount: -25 }, { uuid: splitChildren[1]!.uuid, amount: -15 }]);
  });

  it('says which splits still need review or are flagged, and marks one reviewed on its own', async () => {
    splitChildren = [
      { ...child(11, -25, []), budget_item_name: 'Food', review_status: 'needs review' },
      { ...child(12, -10, []), budget_item_name: 'Toys', review_status: 'flagged' },
      { ...child(13, -5, []), budget_item_name: 'Books' },
    ];
    current = transaction();
    const user = userEvent.setup();
    renderPage();
    const [needs, flagged, reviewed] = within(await screen.findByRole('list', { name: 'Splits' })).getAllByRole('listitem');
    expect(needs).toHaveTextContent('Needs review');
    expect(flagged).toHaveTextContent('Flagged');
    expect(within(reviewed!).queryByRole('button')).toBeNull();
    await user.click(within(needs!).getByRole('button', { name: 'Mark reviewed: Food' }));
    await waitFor(() => expect(updateTransaction).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(updateTransaction.mock.calls[0])).toContain(splitChildren[0]!.uuid);
    expect(JSON.stringify(updateTransaction.mock.calls[0])).toContain('"review_status":"reviewed"');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Transaction marked as reviewed'));
  });

  it("doesn't re-split splits whose tags it doesn't have, which would lose them", async () => {
    splitChildren = [child(11, -25, undefined), child(12, -15, [trip])];
    current = transaction();
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: /edit splits/i }));
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/without their tags/));
    expect(screen.queryByRole('button', { name: /save splits/i })).not.toBeInTheDocument();
    expect(splitTransaction).not.toHaveBeenCalled();
  });
});
