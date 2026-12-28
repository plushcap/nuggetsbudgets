import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi } from '../../test/apiServer';
import { emptyChat, budgetItem } from '../../test/fixtures';
import TransactionDetailPage from '../TransactionDetailPage';

const updateTransaction = vi.fn().mockResolvedValue({});
/** Answers each file sent as a document, as the server does. */
const uploadAttachments = vi.hoisted(() => vi.fn(async ({ files }: { files: File[] }) => files.map(() => ({ already_in_library: false }))));
const deleteTransaction = vi.hoisted(() => vi.fn().mockResolvedValue({}));
// What the account's register is asked, and what it answers (the balance impact reads it).
const registerAsked = vi.hoisted(() => vi.fn());
let registerAnswer: { data: unknown; isLoading: boolean; isPlaceholderData?: boolean } = { data: undefined, isLoading: false };
let attachmentsData: Record<string, unknown>[] = [];

// Stable reference so the seed effect (guarded by seededTxIdRef) doesn't loop.
const transaction = {
  id: 11,
  uuid: 'tx-1',
  amount: -42.5,
  transaction_date: '2026-05-01',
  type: 'expense',
  status: 'pending',
  review_status: 'needs review',
  account_id: 3,
  budget_item_id: null,
  merchant_id: null,
  budget_period_id: null,
  assigned_to: null,
  notes: 'orig note',
  merchant_name: 'Corner Store',
  parent_transaction_id: null,
  parent_transaction_uuid: null,
  is_split_parent: false,
  // The account's accounts.type, which GET /api/transactions/:uuid answers as account_class.
  account_class: 'Asset',
};
const emptyArr: never[] = [];
// A query that hasn't returned yet has no data (undefined), the same on every render.
let txTagsData: { id: number; name: string; color: string }[] | undefined = emptyArr;
const resetLoading = () => { txTagsData = emptyArr; };
// The ledger's budget periods; a test of a closed one sets them.
let periodsData: unknown[] = emptyArr;
// The ledger's budget items; a test of the picker sets them.
let budgetItemsData: unknown[] = emptyArr;
// The ledger's accounts, for their numbers; a test of the number sets them.
let accountsData: unknown[] = emptyArr;
// What the transaction query answers instead, for its failures.
let txQueryOverride: Record<string, unknown> | null = null;

vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  const noop = () => ({ mutateAsync: vi.fn().mockResolvedValue({}), isPending: false });
  return {
    ...actual,
    useTransactionQuery: () => txQueryOverride ?? { data: transaction, isLoading: false },
    useBudgetItemsQuery: () => ({ data: budgetItemsData }),
    useBudgetPeriodsQuery: () => ({ data: periodsData }),
    useMerchantsQuery: () => ({ data: emptyArr }),
    useAccountsQuery: () => ({ data: accountsData }),
    useUsersQuery: () => ({ data: emptyArr }),
    useTagsQuery: () => ({ data: emptyArr }),
    useTransactionTagsQuery: () => ({ data: txTagsData }),
    useRecordDocumentsQuery: () => ({ data: { attachments: attachmentsData } }),
    useTransactionOrderQuery: () => ({ data: undefined }),
    useAccountTransactionsQuery: (accountUuid: string | undefined, params: unknown) => {
      registerAsked(accountUuid, params);
      return accountUuid ? registerAnswer : { data: undefined, isLoading: false };
    },
    useUploadRecordDocumentsMutation: () => ({ mutateAsync: uploadAttachments, isPending: false }),
    useUnlinkDocumentMutation: noop,
    useDeleteDocumentMutation: noop,
    useLinkDocumentMutation: noop,
    useDocumentFoldersQuery: () => ({ data: undefined }),
    useDocumentsQuery: () => ({ data: undefined, isLoading: false }),
    useUpdateTransactionMutation: () => ({ mutateAsync: updateTransaction, isPending: false }),
    useDeleteTransactionMutation: () => ({ mutateAsync: deleteTransaction, isPending: false }),
    useSplitTransactionMutation: noop,
    useUnsplitTransactionMutation: noop,
    useCreateMerchantMutation: noop,
  };
});

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate, useParams: () => ({ uuid: 'tx-1' }) };
});
// The chat's message box keeps its unsent words by who is signed in, and in which ledger.
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { uuid: 'josh' }, activeTenant: { uuid: 'home' } }) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
import toast from 'react-hot-toast';

// jsdom lacks the pointer-capture API Radix Select calls.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
});

// The hooks above are stubbed; what still fetches is answered by the API stand-in, and a
// request it doesn't answer fails the test (the activity's raw fetch logged
// "Failed to parse URL /api/conversations…").
let api: ReturnType<typeof mockApi>;
beforeEach(() => {
  api = mockApi({
    ...emptyChat,
    // The category picker's list, in edit mode.
    'GET /categories': [],
  });
});
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

// Start in edit mode via ?edit=true (real useSearchParams from MemoryRouter).
const renderPage = (route = '/?edit=true') => renderWithProviders(<Theme><TransactionDetailPage /></Theme>, { route });

// The page is large: typing a value key by key re-renders it once per key, which on a
// loaded machine outran the test timeout. One change event exercises the same handler.
const setField = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

/** The body of the last whole-form save (Save Changes sends every field, amount among them). */
const fullSaveData = (): Record<string, unknown> | undefined => {
  const saves = updateTransaction.mock.calls
    .map(([arg]) => arg as { uuid: string; data?: Record<string, unknown> })
    .filter((arg) => arg.uuid === 'tx-1' && arg.data && 'amount' in arg.data);
  return saves[saves.length - 1]?.data;
};

describe('TransactionDetailPage (react-hook-form autosave)', () => {
  beforeEach(() => { updateTransaction.mockClear(); navigate.mockClear(); });

  it('autosaves the notes field after the debounce', async () => {
    renderPage();
    setField(await screen.findByDisplayValue('orig note'), 'Updated note');
    await waitFor(
      () => expect(updateTransaction).toHaveBeenCalledWith(
        expect.objectContaining({ uuid: 'tx-1', data: { notes: 'Updated note' } }),
      ),
    );
  });

  it('saves all fields and navigates back when Save Changes is clicked', async () => {
    renderPage();
    setField(await screen.findByDisplayValue('orig note'), 'Final');
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => {
      const fullSave = updateTransaction.mock.calls.find(
        ([arg]) => arg.uuid === 'tx-1' && arg.data && arg.data.notes === 'Final' && 'amount' in arg.data,
      );
      expect(fullSave).toBeTruthy();
      // The merchant box starts with the transaction's merchant, and the save carries it.
      expect(fullSave?.[0].data.merchant_name).toBe('Corner Store');
    });
    expect(navigate).toHaveBeenCalledWith('/transactions');
  });

  // The server refuses an income on a liability account with a reason for people.
  it("shows the server's reason when it refuses the save, and stays on the page", async () => {
    const reason = "Income can't be recorded on a liability account. Record money paid toward it as a payment, or a charge on it as an expense.";
    updateTransaction.mockRejectedValueOnce(Object.assign(new Error(reason), { status: 400, code: 'INCOME_ON_LIABILITY' }));
    vi.mocked(toast.error).mockClear();
    renderPage();
    await screen.findByDisplayValue('orig note');
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(reason));
    expect(navigate).not.toHaveBeenCalled();
  });

  // The form held the status as its label ('Cleared'), which Save Changes sent as it
  // was, and the server, which checks the exact value, refused every whole-form save.
  describe('the status', () => {
    afterEach(() => {
      transaction.status = 'pending';
    });

    it("sends the transaction's status as the database has it when Save Changes is clicked", async () => {
      transaction.status = 'cleared';
      renderPage();
      setField(await screen.findByDisplayValue('orig note'), 'Edited');
      await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
      await waitFor(() => expect(fullSaveData()?.status).toBe('cleared'));
      expect(fullSaveData()?.review_status).toBe('needs review');
      expect(fullSaveData()?.type).toBe('expense');
    });

    it('shows the status by its label and sends one picked as its value, alone and with Save Changes', async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByDisplayValue('orig note');
      const status = screen.getByRole('combobox', { name: /^Status/ });
      expect(status).toHaveTextContent('Pending');
      await user.click(status);
      expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Pending', 'Cleared', 'Reconciled']);
      await user.click(screen.getByRole('option', { name: 'Reconciled' }));
      await waitFor(() =>
        expect(updateTransaction).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'tx-1', data: { status: 'reconciled' } })),
      );
      expect(screen.getByRole('combobox', { name: /^Status/ })).toHaveTextContent('Reconciled');
      await user.click(screen.getByRole('button', { name: /save changes/i }));
      await waitFor(() => expect(fullSaveData()?.status).toBe('reconciled'));
    });

    // The same for a type from before today's list: the select showed a blank.
    it('shows a type from before the list, and sends it back as it is', async () => {
      const before = transaction.type;
      transaction.type = 'adjustment';
      try {
        renderPage();
        setField(await screen.findByDisplayValue('orig note'), 'Edited');
        expect(screen.getByRole('combobox', { name: /^Type/ })).toHaveTextContent('adjustment (legacy value)');
        await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
        await waitFor(() => expect(fullSaveData()?.type).toBe('adjustment'));
      } finally {
        transaction.type = before;
      }
    });

    // A row may keep a status from before today's list; the select showed a blank.
    it('shows a status from before the list, and sends it back as it is', async () => {
      transaction.status = 'void';
      renderPage();
      setField(await screen.findByDisplayValue('orig note'), 'Edited');
      expect(screen.getByRole('combobox', { name: /^Status/ })).toHaveTextContent('void (legacy value)');
      await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
      await waitFor(() => expect(fullSaveData()?.status).toBe('void'));
    });
  });

  // A liability account takes no income, which the server refuses, as Add Transaction
  // offers none there.
  describe('the type picker', () => {
    const typesOffered = async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByDisplayValue('orig note');
      await user.click(screen.getByRole('combobox', { name: /^Type/ }));
      return screen.getAllByRole('option').map((option) => option.textContent);
    };
    afterEach(() => {
      transaction.account_class = 'Asset';
      transaction.type = 'expense';
    });

    it('offers Income on an asset account', async () => {
      expect(await typesOffered()).toContain('Income');
    });

    it('offers no Income on a liability account', async () => {
      transaction.account_class = 'Liability';
      expect(await typesOffered()).toEqual(['Expense', 'Payment', 'Transfer', 'Starting balance', 'Balance adjustment']);
    });

    it('keeps an income from before the rule shown as Income on a liability account, so it saves as it is', async () => {
      transaction.account_class = 'Liability';
      transaction.type = 'income';
      renderPage();
      await screen.findByDisplayValue('orig note');
      expect(screen.getByRole('combobox', { name: /^Type/ })).toHaveTextContent('Income');
      await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
      await waitFor(() => {
        const fullSave = updateTransaction.mock.calls.find(([arg]) => arg.uuid === 'tx-1' && arg.data && 'amount' in arg.data);
        expect(fullSave?.[0].data.type).toBe('income');
      });
    });
  });

  it("doesn't offer a budget item on a split parent, whose splits carry them", async () => {
    transaction.is_split_parent = true;
    try {
      renderPage();
      expect(await screen.findByText(/Each split has its own budget item/)).toBeInTheDocument();
      expect(screen.getByText('On each split')).toBeInTheDocument();
      expect(screen.queryByText('Select a budget item...')).not.toBeInTheDocument();
    } finally {
      transaction.is_split_parent = false;
    }
  });
  // A side of a transfer isn't split; the server refuses one (409).
  it("doesn't offer Split on a side of a transfer, and says why", async () => {
    Object.assign(transaction, { type: 'transfer', transfer_transaction_id: 12 });
    try {
      renderPage('/');
      expect(await screen.findByText(/one side of a transfer/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Split' })).not.toBeInTheDocument();
    } finally {
      Object.assign(transaction, { type: 'expense', transfer_transaction_id: undefined });
    }
  });

  it('is locked by the other side of its transfer, on the server\'s word', async () => {
    periodsData = [{
      id: 9, uuid: 'period-9', name: 'April 2026', year: 2026, month_number: 4, start_date: '2026-04-01', end_date: '2026-04-30',
      archived_at: null, closed_at: '2026-05-04T12:00:00.000Z',
    }];
    // Its own period is open (none): only the answer's closed_period_name says it is locked.
    Object.assign(transaction, { closed_period_name: 'April 2026' });
    try {
      renderPage('/');
      expect(await screen.findByText('April 2026 is closed')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open close-out' })).toHaveAttribute('href', '/close-out?period=2026-04');
      expect(screen.queryByRole('button', { name: 'Mark reviewed' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    } finally {
      periodsData = emptyArr;
      Object.assign(transaction, { closed_period_name: undefined });
    }
  });

  describe('a transaction filed under a closed budget period', () => {
    const closedPeriod = {
      id: 9, uuid: 'period-9', name: 'April 2026', year: 2026, month_number: 4, start_date: '2026-04-01', end_date: '2026-04-30',
      archived_at: null, closed_at: '2026-05-04T12:00:00.000Z',
    };
    beforeEach(() => {
      periodsData = [closedPeriod];
      Object.assign(transaction, { budget_period_id: 9, budget_period_name: 'April 2026' });
    });
    afterEach(() => {
      periodsData = emptyArr;
      Object.assign(transaction, { budget_period_id: null, budget_period_name: undefined });
    });

    it('says the period is closed, and offers no Mark reviewed, Split or Delete', async () => {
      renderPage('/');
      expect(await screen.findByText('April 2026 is closed')).toBeInTheDocument();
      expect(screen.getByText(/its amount, date, budget and review status stay as they are/)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open close-out' })).toHaveAttribute('href', '/close-out?period=2026-04');
      expect(screen.queryByRole('button', { name: 'Mark reviewed' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Split' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    });

    it('edits only what a closed period leaves open: the notes save, the amount and budget have no field', async () => {
      renderPage();
      const notes = await screen.findByDisplayValue('orig note');
      expect(screen.getByText('April 2026 is closed: only these fields change')).toBeInTheDocument();
      // No field for the money, the day, the budget or the review status; no Delete.
      expect(screen.queryByLabelText(/^Amount/)).toBeNull();
      expect(screen.queryByRole('combobox', { name: /Budget period/ })).toBeNull();
      expect(screen.queryByRole('combobox', { name: /Review status/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
      expect(screen.getByRole('combobox', { name: /Assigned to/ })).toBeInTheDocument();

      setField(notes, 'kept the receipt');
      await waitFor(() => expect(updateTransaction).toHaveBeenCalledWith({ uuid: 'tx-1', data: { notes: 'kept the receipt' } }), { timeout: 3000 });
    });
  });

  it('offers Split on a transaction that is no side of a transfer, and opens the split editor', async () => {
    renderPage('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Split' }));
    const dialog = await screen.findByRole('dialog', { name: 'Split transaction' });
    // Nothing saves until the parts add up to the transaction (the database checks it again).
    expect(within(dialog).getByRole('button', { name: 'Save splits' })).toBeDisabled();
    expect(within(dialog).getByRole('status')).toHaveTextContent('$42.50 is left to assign');
  });

  // Tasks opens the page in edit mode: a split is still one click away there.
  it('keeps Split while the fields are edited', async () => {
    renderPage();
    await screen.findByDisplayValue('orig note');
    expect(screen.getByRole('button', { name: 'Split' })).toBeInTheDocument();
  });

  it("keeps a transfer side's splits from before the rule, with Unsplit but no Edit Splits", async () => {
    Object.assign(transaction, {
      type: 'transfer',
      transfer_transaction_id: 12,
      is_split_parent: true,
      split_children: [
        { id: 21, uuid: 'c-1', amount: -30, description: null, budget_item_id: null, budget_period_id: null, budget_period_item_id: null, tags: [] },
        { id: 22, uuid: 'c-2', amount: -12.5, description: null, budget_item_id: null, budget_period_id: null, budget_period_item_id: null, tags: [] },
      ],
    });
    try {
      renderPage('/');
      expect(await screen.findByText('2 parts')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Unsplit/ })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Edit splits/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Split' })).not.toBeInTheDocument();
    } finally {
      Object.assign(transaction, { type: 'expense', transfer_transaction_id: undefined, is_split_parent: false, split_children: undefined });
    }
  });

  it("shows the transaction's tags, and a newer answer from the server", async () => {
    txTagsData = [{ id: 1, name: 'Groceries', color: '#2563eb' }];
    try {
      const { rerender } = renderPage('/');
      expect(await screen.findByText('Groceries')).toBeInTheDocument();
      txTagsData = [{ id: 2, name: 'Household', color: '#2563eb' }];
      rerender(<Theme><TransactionDetailPage /></Theme>);
      expect(await screen.findByText('Household')).toBeInTheDocument();
      expect(screen.queryByText('Groceries')).not.toBeInTheDocument();
    } finally {
      resetLoading();
    }
  });

  describe('a saved field', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('says "Saved" for 10 seconds', async () => {
      renderPage();
      setField(await screen.findByDisplayValue('orig note'), 'Updated note');
      await act(async () => {
        vi.advanceTimersByTime(1000); // the autosave debounce
      });
      await waitFor(() => expect(updateTransaction).toHaveBeenCalled());
      expect(await screen.findByText('Saved')).toBeInTheDocument();
      await act(async () => {
        vi.advanceTimersByTime(9_000);
      });
      expect(screen.getByText('Saved')).toBeInTheDocument();
      await act(async () => {
        vi.advanceTimersByTime(1_500);
      });
      expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    });
  });

  // An `= []` default on a query's data is a new array each render while the query is
  // loading; an effect that depends on it and sets state looped (React error #185).
  it.each([
    ['the transaction\'s tags', () => { txTagsData = undefined; }, () => screen.findByDisplayValue('orig note')],
  ])('renders without an update loop while %s are loading', async (_what, setLoading, find) => {
    setLoading();
    try {
      renderPage();
      expect(await find()).toBeInTheDocument();
      // Long enough for a looping effect to hit React's update limit and throw.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await find()).toBeInTheDocument();
    } finally {
      resetLoading();
    }
  });
});

// The redesigned record: who and how much in the title, the facts as a list, the actions in
// the header, and what the transaction did to its account's balance beside them.
describe('TransactionDetailPage as a record', () => {
  beforeEach(() => { updateTransaction.mockClear(); navigate.mockClear(); deleteTransaction.mockClear(); registerAsked.mockClear(); });
  afterEach(() => {
    registerAnswer = { data: undefined, isLoading: false };
    attachmentsData = [];
    for (const key of ['account_uuid', 'account_name', 'description', 'budget_item_name', 'budget_period_name', 'category_uuid', 'category_name', 'category_source', 'category_rule_name']) {
      delete (transaction as Record<string, unknown>)[key];
    }
    transaction.review_status = 'needs review';
  });

  it('titles the page with the payee and the amount, and says the day, account and status under it', async () => {
    Object.assign(transaction, { account_name: 'Everyday' });
    renderPage('/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Corner Store · ($42.50)' })).toBeInTheDocument();
    expect(screen.getByText('May 1, 2026 · Everyday · Pending')).toBeInTheDocument();
  });

  it('shows the category by its path, and where it came from', async () => {
    Object.assign(transaction, {
      category_uuid: '0190a000-0023-7000-8000-000000000004',
      category_name: 'Expense › Home › Utilities',
      category_source: 'rule',
      category_rule_name: 'Power company',
    });
    renderPage('/');
    await screen.findByRole('heading', { level: 1 });
    const details = within(screen.getByRole('region', { name: 'Details' }));
    const row = details.getByText('Category').closest('.kv-row');
    expect(row?.querySelector('dd')).toHaveTextContent('Expense › Home › Utilities');
    expect(row).toHaveTextContent('From the rule “Power company”');
  });

  it('says a transaction with none has no category', async () => {
    renderPage('/');
    await screen.findByRole('heading', { level: 1 });
    const details = within(screen.getByRole('region', { name: 'Details' }));
    expect(details.getByText('Category').closest('.kv-row')?.querySelector('dd')).toHaveTextContent('No category');
  });

  it('lists the details, each value with its label', async () => {
    Object.assign(transaction, { description: 'POS 0042 CORNER', account_name: 'Everyday' });
    renderPage('/');
    await screen.findByRole('heading', { level: 1 });
    const details = within(screen.getByRole('region', { name: 'Details' }));
    const valueOf = (label: string) => details.getByText(label).closest('.kv-row')?.querySelector('dd');
    expect(valueOf('Merchant')).toHaveTextContent('Corner Store');
    expect(valueOf('Description')).toHaveTextContent('POS 0042 CORNER');
    expect(valueOf('Account')).toHaveTextContent('Everyday');
    expect(valueOf('Date')).toHaveTextContent('May 1, 2026');
    expect(valueOf('Budget item')).toHaveTextContent('No budget item');
    expect(valueOf('Type')).toHaveTextContent('Expense');
    expect(valueOf('Status')).toHaveTextContent('Pending');
    expect(valueOf('Assigned to')).toHaveTextContent('Unassigned');
    expect(valueOf('Review')).toHaveTextContent('Needs review');
    expect(valueOf('Notes')).toHaveTextContent('orig note');
  });

  // Two cards of one bank read alike: the account's number tells them apart.
  it("names the account with its number's last four", async () => {
    accountsData = [
      { uuid: '0190a000-0000-7000-8000-0000000000c3', name: 'Everyday', account_number: '4111 1111 1009' },
      { uuid: '0190a000-0000-7000-8000-0000000000c4', name: 'Rainy day', account_number: '00-2231' },
    ];
    Object.assign(transaction, { account_uuid: '0190a000-0000-7000-8000-0000000000c3', account_name: 'Everyday' });
    try {
      renderPage('/');
      await screen.findByRole('heading', { level: 1 });
      const details = within(screen.getByRole('region', { name: 'Details' }));
      expect(details.getByRole('link', { name: 'Everyday ••1009' })).toHaveAttribute('href', '/accounts/0190a000-0000-7000-8000-0000000000c3');
    } finally {
      accountsData = emptyArr;
    }
  });

  it('says so when it has a budget period without a budget item', async () => {
    Object.assign(transaction, { budget_period_name: 'May 2026' });
    renderPage('/');
    expect(await screen.findByText(/Partial budget assignment/)).toBeInTheDocument();
  });

  it('marks it reviewed from the header, and not reviewed again', async () => {
    const { rerender } = renderPage('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Mark reviewed' }));
    await waitFor(() => expect(updateTransaction).toHaveBeenCalledWith({ uuid: 'tx-1', data: { review_status: 'reviewed' } }));

    transaction.review_status = 'reviewed';
    rerender(<Theme><TransactionDetailPage /></Theme>);
    await userEvent.click(await screen.findByRole('button', { name: 'Mark not reviewed' }));
    await waitFor(() => expect(updateTransaction).toHaveBeenCalledWith({ uuid: 'tx-1', data: { review_status: 'needs review' } }));
  });

  it('deletes it from the header once confirmed, and goes back', async () => {
    renderPage('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Amount: ($42.50)');
    expect(deleteTransaction).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete transaction' }));
    await waitFor(() => expect(deleteTransaction).toHaveBeenCalledWith('tx-1'));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/transactions'));
  });

  // The balance after it is the account register's on its row; before it, that less its
  // amount, in whole cents.
  it("shows what it did to its account's balance, from the account's register", async () => {
    Object.assign(transaction, { account_uuid: '0190a000-0000-7000-8000-0000000000c3', account_name: 'Everyday' });
    registerAnswer = {
      isLoading: false,
      data: {
        transactions: [
          { uuid: 'tx-twin', amount: -42.5, running_account_balance: 900.1 },
          { uuid: 'tx-1', amount: -42.5, running_account_balance: 857.6 },
        ],
      },
    };
    renderPage('/');
    await screen.findByRole('heading', { level: 1 });
    const impact = within(screen.getByRole('region', { name: 'Balance impact' }));
    const valueOf = (label: string) => impact.getByText(label).closest('.kv-row')?.querySelector('dd');
    expect(valueOf('Everyday before')).toHaveTextContent('$900.10');
    expect(valueOf('This transaction')).toHaveTextContent('($42.50)');
    expect(valueOf('After')).toHaveTextContent('$857.60');
    // Asked for its own day and amount only, so its row is on the first page.
    expect(registerAsked).toHaveBeenCalledWith('0190a000-0000-7000-8000-0000000000c3', {
      date_from: '2026-05-01', date_to: '2026-05-01', amount_min: '42.5', amount_max: '42.5', limit: 200,
    });
  });

  it("shows no balance impact when the register doesn't list it, rather than guess one", async () => {
    Object.assign(transaction, { account_uuid: '0190a000-0000-7000-8000-0000000000c3', account_name: 'Everyday' });
    registerAnswer = { isLoading: false, data: { transactions: [{ uuid: 'tx-twin', amount: -42.5, running_account_balance: 900.1 }] } };
    renderPage('/');
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('region', { name: 'Balance impact' })).not.toBeInTheDocument();
  });

  // The register query keeps its last rows up while another filter's load: those are the
  // answer to the amount or day the transaction had before, not to this one.
  it('shows no figures from the rows of an earlier question while the register is asked again', async () => {
    Object.assign(transaction, { account_uuid: '0190a000-0000-7000-8000-0000000000c3', account_name: 'Everyday' });
    registerAnswer = {
      isLoading: false,
      isPlaceholderData: true,
      data: { transactions: [{ uuid: 'tx-1', amount: -40, running_account_balance: 860.1 }] },
    };
    renderPage('/');
    await screen.findByRole('heading', { level: 1 });
    const impact = within(screen.getByRole('region', { name: 'Balance impact' }));
    const valueOf = (label: string) => impact.getByText(label).closest('.kv-row')?.querySelector('dd');
    expect(valueOf('Everyday before')).toHaveTextContent('—');
    expect(valueOf('This transaction')).toHaveTextContent('($42.50)');
    expect(valueOf('After')).toHaveTextContent('—');
  });

  it('lists its attachments, each with its own View and Delete', async () => {
    attachmentsData = [
      { uuid: 'att-1', name: 'receipt.pdf', original_filename: 'receipt.pdf', file_extension: 'pdf', file_size: 2048, date_uploaded: '2026-05-02T12:00:00.000Z', on_record: true, transactions: [] },
    ];
    renderPage('/');
    const files = within(await screen.findByRole('list', { name: 'Attachments' }));
    expect(files.getByText('receipt.pdf')).toBeInTheDocument();
    expect(files.getByText(/PDF · .* · 2\.0 KB/)).toBeInTheDocument();
    expect(files.getByRole('button', { name: 'View receipt.pdf' })).toBeInTheDocument();
    expect(files.getByRole('button', { name: 'Delete receipt.pdf' })).toBeInTheDocument();
    expect(screen.getByText('1 file')).toBeInTheDocument();
  });
});

// A load that failed isn't "doesn't exist", and an edit made just before leaving is saved.
describe('TransactionDetailPage when things fail', () => {
  const refetch = vi.fn();
  afterEach(() => { txQueryOverride = null; refetch.mockClear(); });

  it('shows a retry, not "not found", when the server failed', async () => {
    txQueryOverride = {
      data: undefined, isLoading: false, isError: true, isFetching: false, refetch,
      error: Object.assign(new Error('Internal error (reference r-5)'), { status: 500, requestId: 'r-5' }),
    };
    renderPage();
    expect(screen.getByRole('heading', { name: "Couldn't load this transaction", level: 1 })).toBeInTheDocument();
    expect(screen.queryByText(/Transaction not found/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('says "not found" for a 404', () => {
    txQueryOverride = {
      data: undefined, isLoading: false, isError: true, isFetching: false, refetch,
      error: Object.assign(new Error('Transaction not found'), { status: 404 }),
    };
    renderPage();
    expect(screen.getByRole('heading', { name: 'Transaction not found' })).toBeInTheDocument();
  });

  it("doesn't save a note typed and then cancelled", async () => {
    updateTransaction.mockClear();
    const { unmount } = renderPage();
    setField(await screen.findByDisplayValue('orig note'), 'Typed then cancelled');
    await userEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    unmount();
    expect(updateTransaction).not.toHaveBeenCalled();
  });

  // Save Changes dropped the field saves still waiting before it ran, so when it
  // failed, an edit made just before it was lost.
  it('keeps a field edit still waiting to save when Save Changes fails', async () => {
    updateTransaction.mockClear();
    navigate.mockClear();
    updateTransaction.mockRejectedValueOnce(Object.assign(new Error('Internal error (reference r-9)'), { status: 500 }));
    vi.mocked(toast.error).mockClear();
    const { unmount } = renderPage();
    setField(await screen.findByDisplayValue('orig note'), 'Typed before Save');
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Internal error (reference r-9)'));
    expect(navigate).not.toHaveBeenCalledWith('/transactions');
    unmount();
    expect(updateTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'tx-1', data: { notes: 'Typed before Save' } }),
    );
  });

  // A held field save went back after a failed Save Changes even when a newer edit of the
  // same field had already saved, and overwrote it.
  it('keeps the newest edit when one is typed while Save Changes runs and then fails', async () => {
    updateTransaction.mockClear();
    let rejectSave: (e: unknown) => void = () => {};
    renderPage();
    setField(await screen.findByDisplayValue('orig note'), 'a');
    updateTransaction.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject; }));
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(updateTransaction).toHaveBeenCalledTimes(1));
    setField(screen.getByDisplayValue('a'), 'ab');
    await waitFor(
      () => expect(updateTransaction).toHaveBeenCalledWith(expect.objectContaining({ data: { notes: 'ab' } })),
      { timeout: 3000 },
    );
    await act(async () => { rejectSave(Object.assign(new Error('Internal error (reference r-1)'), { status: 500 })); });
    await new Promise((r) => setTimeout(r, 1500));
    const noteSaves = updateTransaction.mock.calls
      .map(([arg]) => (arg as { data: Record<string, unknown> }).data)
      .filter((d) => Object.keys(d).length === 1 && 'notes' in d)
      .map((d) => d.notes);
    expect(noteSaves).toEqual(['ab']);
  }, 10000);

  it('saves nothing cancelled while Save Changes runs and then fails', async () => {
    updateTransaction.mockClear();
    navigate.mockClear();
    let rejectSave: (e: unknown) => void = () => {};
    const { unmount } = renderPage();
    setField(await screen.findByDisplayValue('orig note'), 'Typed then cancelled');
    updateTransaction.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject; }));
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(updateTransaction).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    unmount();
    await act(async () => { rejectSave(Object.assign(new Error('Internal error (reference r-2)'), { status: 500 })); });
    await new Promise((r) => setTimeout(r, 50));
    expect(updateTransaction).toHaveBeenCalledTimes(1);
  }, 10000);

  it('drops the field saves Save Changes covered once it has saved', async () => {
    updateTransaction.mockClear();
    navigate.mockClear();
    const { unmount } = renderPage();
    setField(await screen.findByDisplayValue('orig note'), 'Saved with the rest');
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/transactions'));
    unmount();
    expect(updateTransaction).toHaveBeenCalledTimes(1);
    expect(fullSaveData()?.notes).toBe('Saved with the rest');
  });

  // "-15" scheduled a save of -15, and "-15o" (unreadable: null) left it waiting, so it
  // went a second later while the box was flagged; Save Changes sent the amount as 0.
  it("drops the amount's waiting save when its text stops being an amount, and refuses Save Changes beside it", async () => {
    updateTransaction.mockClear();
    navigate.mockClear();
    const { unmount } = renderPage();
    await screen.findByDisplayValue('orig note');
    const box = document.getElementById('transaction-amount') as HTMLInputElement;
    act(() => box.focus());
    setField(box, '-15');
    setField(box, '-15o');
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(await screen.findByText('Not an amount: enter it like 1,234.56.')).toBeInTheDocument();
    expect(box).toHaveFocus();
    expect(box).toHaveAttribute('aria-invalid', 'true');
    // One message for the field: CurrencyInput's own hint is left out.
    expect(box).toHaveAccessibleDescription('Not an amount: enter it like 1,234.56.');
    expect(screen.queryByText(/with at most two decimals/)).not.toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
    // Leaving the page sends the field saves still waiting: none for the amount.
    unmount();
    expect(updateTransaction).not.toHaveBeenCalled();
  });

  // Cancel (outside ?edit=true) didn't reset the form, so what was typed outlived
  // it: the amount's unreadable text, as 0 (which Save Changes sent after editing again), then
  // as NaN (refused, over an empty box). Cancel restores what is saved.
  it('restores the saved amount and note on Cancel, and saves them as they are after editing again', async () => {
    updateTransaction.mockClear();
    navigate.mockClear();
    renderPage('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    let box = document.getElementById('transaction-amount') as HTMLInputElement;
    expect(box).toHaveValue('-42.50');
    act(() => box.focus());
    setField(box, '-15o');
    setField(screen.getByDisplayValue('orig note'), 'Typed then cancelled');
    await userEvent.click(screen.getByRole('button', { name: /^cancel$/i }));

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    box = document.getElementById('transaction-amount') as HTMLInputElement;
    expect(box).toHaveValue('-42.50');
    expect(box).not.toHaveAttribute('aria-invalid');
    expect(screen.getByDisplayValue('orig note')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/transactions'));
    expect(screen.queryByText('Not an amount: enter it like 1,234.56.')).not.toBeInTheDocument();
    expect(fullSaveData()).toMatchObject({ amount: -42.5, notes: 'orig note' });
  });

  it('saves the amount once its text reads again', async () => {
    updateTransaction.mockClear();
    navigate.mockClear();
    renderPage();
    await screen.findByDisplayValue('orig note');
    const box = document.getElementById('transaction-amount') as HTMLInputElement;
    act(() => box.focus());
    setField(box, '-15o');
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(await screen.findByText('Not an amount: enter it like 1,234.56.')).toBeInTheDocument();
    setField(box, '-150');
    expect(screen.queryByText('Not an amount: enter it like 1,234.56.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/transactions'));
    expect(fullSaveData()?.amount).toBe(-150);
  });

  it('saves a note typed just before leaving the page', async () => {
    updateTransaction.mockClear();
    const { unmount } = renderPage();
    setField(await screen.findByDisplayValue('orig note'), 'Left in a hurry');
    unmount();
    expect(updateTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'tx-1', data: { notes: 'Left in a hurry' } }),
    );
  });
});

describe('TransactionDetailPage attachments', () => {
  it('sends and counts only the files that pass the checks', async () => {
    const { container } = renderPage();
    await screen.findByDisplayValue('orig note');
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const ok = new File(['%PDF'], 'receipt.pdf', { type: 'application/pdf' });
    const bad = new File(['MZ'], 'virus.exe', { type: 'application/octet-stream' });
    fireEvent.change(input, { target: { files: [ok, bad] } });
    await waitFor(() => expect(uploadAttachments).toHaveBeenCalledTimes(1));
    // To the transaction's own route, in its kind's folder (the server's default).
    expect(uploadAttachments.mock.calls[0][0]).toMatchObject({ kind: 'transaction', uuid: 'tx-1', folder: undefined });
    expect((uploadAttachments.mock.calls[0][0].files as File[]).map((f) => f.name)).toEqual(['receipt.pdf']);
    expect(toast.error).toHaveBeenCalledWith('File type .exe not allowed');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('1 file uploaded'));
  });

  // "Drop a receipt or photo here": a file dropped on the card is uploaded as a picked one is.
  it('uploads a file dropped on the card', async () => {
    uploadAttachments.mockClear();
    const { container } = renderPage('/');
    await screen.findByRole('heading', { level: 1 });
    const card = container.querySelector('[data-drop-target]') as HTMLElement;
    const photo = new File(['JPG'], 'photo.jpg', { type: 'image/jpeg' });
    fireEvent.drop(card, { dataTransfer: { types: ['Files'], files: [photo] } });
    await waitFor(() => expect(uploadAttachments).toHaveBeenCalledTimes(1));
    expect((uploadAttachments.mock.calls[0][0].files as File[]).map((f) => f.name)).toEqual(['photo.jpg']);
  });
});

// Save Changes sent the form's values as they were, a link the box had refused among
// them (the server refused the whole save), and a bare host as typed.
describe('TransactionDetailPage Save Changes and the link', () => {
  const linkBox = () => document.getElementById('external_link') as HTMLInputElement;
  beforeEach(() => { updateTransaction.mockClear(); navigate.mockClear(); });
  afterEach(() => { delete (transaction as { external_link?: string }).external_link; });

  it("doesn't send a link the box refuses, and refuses Save Changes beside it", async () => {
    const { unmount } = renderPage();
    await screen.findByDisplayValue('orig note');
    setField(linkBox(), 'javascript:alert(1)');
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(await screen.findByText('A website starts with http:// or https://.')).toBeInTheDocument();
    expect(linkBox()).toHaveFocus();
    expect(linkBox()).toHaveAttribute('aria-invalid', 'true');
    expect(navigate).not.toHaveBeenCalled();
    unmount();
    expect(updateTransaction.mock.calls.map(([arg]) => arg.data.external_link)).not.toContain('javascript:alert(1)');
  });

  it('saves a bare host as the web address the box would save', async () => {
    renderPage();
    await screen.findByDisplayValue('orig note');
    setField(linkBox(), 'example.com/r/1');
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/transactions'));
    expect(fullSaveData()?.external_link).toBe('https://example.com/r/1');
  });

  it('saves the rest, and leaves out a stored link the box would refuse that nobody changed', async () => {
    (transaction as { external_link?: string }).external_link = 'https://someone@example.com/r/1';
    renderPage();
    await screen.findByDisplayValue('orig note');
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/transactions'));
    expect(fullSaveData()).not.toHaveProperty('external_link');
  });
});

// The page decoded returnTo a second time (searchParams already had), and a split's
// redirect to its parent put it back unencoded, so a returnTo with a query lost its tail.
describe('TransactionDetailPage returnTo', () => {
  beforeEach(() => navigate.mockClear());
  afterEach(() => { txQueryOverride = null; });
  const withReturnTo = (returnTo: string, edit = true) =>
    `/?${edit ? 'edit=true&' : ''}returnTo=${encodeURIComponent(returnTo)}`;

  it('goes back to returnTo as it was given, a query in it included', async () => {
    renderPage(withReturnTo('/transactions?search=a%26b&page=2'));
    await screen.findByDisplayValue('orig note');
    await userEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(navigate).toHaveBeenCalledWith('/transactions?search=a%26b&page=2');
  });

  it.each(['https://evil.example/x', '//evil.example/x', '/\\evil.example/x', '/\t/evil.example', 'javascript:alert(1)', 'transactions'])(
    'never leads off the app: %j goes back to the list',
    async (returnTo) => {
      renderPage(withReturnTo(returnTo));
      await screen.findByDisplayValue('orig note');
      await userEvent.click(screen.getByRole('button', { name: 'Go back' }));
      expect(navigate).toHaveBeenCalledWith('/transactions');
    },
  );

  it.each([true, false])("takes a split to its parent's page with returnTo whole (edit: %s), in place of the split's", (edit) => {
    txQueryOverride = { data: { ...transaction, parent_transaction_id: 10, parent_transaction_uuid: 'parent-1' }, isLoading: false };
    renderPage(withReturnTo('/accounts/a-1?status=pending&page=2', edit));
    expect(navigate).toHaveBeenCalledTimes(1);
    const [to, options] = navigate.mock.calls[0] as [string, unknown];
    const url = new URL(to, 'https://app.example');
    expect(url.pathname).toBe('/transactions/parent-1');
    expect(url.searchParams.get('edit')).toBe(edit ? 'true' : null);
    expect(url.searchParams.get('returnTo')).toBe('/accounts/a-1?status=pending&page=2');
    // And the split it was opened as, whose place a list of splits (a tag's) steps from.
    expect(url.searchParams.get('split')).toBe(transaction.uuid);
    expect([...url.searchParams.keys()]).toEqual(edit ? ['edit', 'returnTo', 'split'] : ['returnTo', 'split']);
    // Back from the parent goes where the split was opened from, not to the split (which redirects again).
    expect(options).toEqual({ replace: true });
  });
});

// A side of a linked pair (a transfer, a payment or a savings move): the page shows the other
// side, offers only the pair's types (both sides change), and a savings move's side takes no
// budget item while the other side counts in the budget (the server refuses it, 409).
describe('a side of a savings move', () => {
  const OTHER = '0190a000-0000-7000-8000-000000000012';
  const side = (overrides: Record<string, unknown> = {}) => ({
    ...transaction,
    amount: 2000,
    type: 'savings move',
    merchant_name: 'Savings move: Everyday checking',
    account_uuid: 'acct-savings',
    account_name: 'Rainy day savings',
    transfer_transaction_id: 12,
    transfer_transaction_uuid: OTHER,
    transfer_account_uuid: 'acct-checking',
    transfer_account_name: 'Everyday checking',
    transfer_budget_item_uuid: 'item-from-savings',
    transfer_budget_item_name: 'From savings',
    ...overrides,
  });
  const show = (overrides: Record<string, unknown> = {}, route = '/?edit=true') => {
    txQueryOverride = { data: side(overrides), isLoading: false };
    return renderPage(route);
  };
  afterEach(() => {
    txQueryOverride = null;
    budgetItemsData = emptyArr;
  });

  // A Transfer line's actual counts in no budget total: a savings move's side isn't offered one.
  const savingsLine = budgetItem({ id: 7, name: 'Savings', expense_type: 'Expense' });
  const moves = budgetItem({ id: 9, name: 'Moves', expense_type: 'Transfer' });
  const cardPayment = budgetItem({ id: 10, name: 'Card payment', expense_type: 'Transfer: Payment' });
  const offeredItems = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: /^Budget item/ }));
    const names = (await screen.findAllByRole('option')).map((option) => option.textContent ?? '');
    await user.keyboard('{Escape}');
    return ['Savings', 'Moves', 'Card payment'].filter((name) => names.some((text) => text.includes(name)));
  };

  it('offers a savings move’s side no transfer line, keeping one it has; a transfer’s side is offered them', async () => {
    budgetItemsData = [savingsLine, moves, cardPayment];
    const user = userEvent.setup();
    const { unmount } = show({ transfer_budget_item_uuid: null, transfer_budget_item_name: null });
    await screen.findByDisplayValue('orig note');
    expect(await offeredItems(user)).toEqual(['Savings']);
    unmount();

    const kept = show({ budget_item_id: moves.id, budget_item_name: 'Moves', transfer_budget_item_uuid: null, transfer_budget_item_name: null });
    await screen.findByDisplayValue('orig note');
    expect(screen.getByRole('button', { name: /^Budget item/ })).toHaveTextContent('Moves');
    expect(await offeredItems(user)).toEqual(['Savings', 'Moves']);
    kept.unmount();

    show({ type: 'transfer', transfer_budget_item_uuid: null, transfer_budget_item_name: null });
    await screen.findByDisplayValue('orig note');
    expect(await offeredItems(user)).toEqual(['Savings', 'Moves', 'Card payment']);
  });

  it('says in words why a transfer line is refused (400 SAVINGS_MOVE_ITEM_KIND), on this side or the other', async () => {
    const refusedFor = (filed: string) =>
      Object.assign(new Error("A savings move counts in the budget under an income or expense line. Transfer lines don't count in its totals."), {
        status: 400,
        code: 'SAVINGS_MOVE_ITEM_KIND',
        response: { data: { code: 'SAVINGS_MOVE_ITEM_KIND', field: 'budget_item_id', transaction_uuid: filed } },
      });
    const user = userEvent.setup();
    for (const [filed, words] of [
      ['tx-1', 'A savings move counts in the budget under an income or an expense line. A transfer line counts in none of its totals: choose another budget item, or none.'],
      [
        OTHER,
        'The other side of this pair is filed under a transfer line, which counts in none of the budget’s totals, so the pair can’t be a savings move. Choose an income or an expense line for that side, or none, first.',
      ],
    ] as const) {
      updateTransaction.mockRejectedValueOnce(refusedFor(filed));
      vi.mocked(toast.error).mockClear();
      const { unmount } = show({ type: 'transfer', transfer_budget_item_uuid: null, transfer_budget_item_name: null });
      await screen.findByDisplayValue('orig note');
      await user.click(screen.getByRole('combobox', { name: /^Type/ }));
      await user.click(screen.getByRole('option', { name: 'Savings move' }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(words, expect.anything()));
      unmount();
    }
  });

  it('shows the other side: its account, linked to its page, and the budget item it counts under', async () => {
    show({}, '/');
    const label = await screen.findByText('Other side');
    const row = label.closest('.kv-row') as HTMLElement;
    const link = within(row).getByRole('link', { name: 'Everyday checking' });
    const href = new URL(link.getAttribute('href') ?? '', 'https://app.example');
    expect(href.pathname).toBe(`/transactions/${OTHER}`);
    expect(href.searchParams.get('returnTo')).toBe('/transactions/tx-1');
    expect(row).toHaveTextContent('Counts in the budget under From savings');
    expect(within(row).getByRole('link', { name: 'From savings' })).toHaveAttribute('href', '/budget-items/item-from-savings/view');
    // Its own budget item row says why it has none.
    expect(screen.getByText('The other side counts in the budget')).toBeInTheDocument();
    expect(screen.getByText(/one side of a savings move/)).toBeInTheDocument();
  });

  // Both sides are filed under the savings move's period, and one side at most has an item: a
  // side with the period and no item isn't partly assigned.
  it('says the other side counts, not a partial assignment, for a side filed under the period', async () => {
    show({ budget_period_id: 202611, budget_period_name: 'November 2026' }, '/');
    expect(await screen.findByText('The other side counts in the budget')).toBeInTheDocument();
    expect(screen.queryByText('Partial budget assignment')).toBeNull();
  });

  it('calls neither side of a savings move with no budget item partly assigned', async () => {
    show({ budget_period_id: 202611, budget_period_name: 'November 2026', transfer_budget_item_uuid: null, transfer_budget_item_name: null }, '/');
    await screen.findByText('Other side');
    expect(screen.queryByText('Partial budget assignment')).toBeNull();
    expect(screen.queryByText('The other side counts in the budget')).toBeNull();
  });

  it('calls a savings move’s side with an item and no period partly assigned', async () => {
    show({ budget_item_id: 7, budget_item_uuid: 'item-savings', budget_item_name: 'Savings', transfer_budget_item_uuid: null, transfer_budget_item_name: null }, '/');
    expect(await screen.findByText('Partial budget assignment')).toBeInTheDocument();
  });

  it('shows a transfer’s other side, which counts nowhere, without a budget item', async () => {
    show({ type: 'transfer', transfer_budget_item_uuid: null, transfer_budget_item_name: null }, '/');
    const row = (await screen.findByText('Other side')).closest('.kv-row') as HTMLElement;
    expect(within(row).getByRole('link', { name: 'Everyday checking' })).toBeInTheDocument();
    expect(row).not.toHaveTextContent('Counts in the budget');
    expect(screen.queryByText('The other side counts in the budget')).toBeNull();
  });

  it('turns the budget item off while the other side counts in the budget, saying so with a link to it', async () => {
    show();
    await screen.findByDisplayValue('orig note');
    const picker = screen.getByRole('button', { name: /^Budget item/ });
    expect(picker).toBeDisabled();
    expect(picker).toHaveAccessibleDescription(/The other side of this savings move counts in the budget, under From savings, and only one side does/);
    const link = screen.getByRole('link', { name: 'Open the other side' });
    expect(new URL(link.getAttribute('href') ?? '', 'https://app.example').pathname).toBe(`/transactions/${OTHER}`);
  });

  it('offers a budget item while the other side has none', async () => {
    show({ transfer_budget_item_uuid: null, transfer_budget_item_name: null });
    await screen.findByDisplayValue('orig note');
    expect(screen.getByRole('button', { name: /^Budget item/ })).toBeEnabled();
    expect(screen.queryByRole('link', { name: 'Open the other side' })).toBeNull();
  });

  it('offers a transfer’s side a budget item whatever the other side has: a transfer counts nowhere', async () => {
    show({ type: 'transfer' });
    await screen.findByDisplayValue('orig note');
    expect(screen.getByRole('button', { name: /^Budget item/ })).toBeEnabled();
  });

  it('offers only the pair’s types, which change both sides', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByDisplayValue('orig note');
    const type = screen.getByRole('combobox', { name: /^Type/ });
    expect(type).toHaveAccessibleDescription('Changes both sides of this savings move.');
    await user.click(type);
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Transfer', 'Payment', 'Savings move']);
  });

  it('offers no savings move to a pair on one account (a balance carried into the next period)', async () => {
    const user = userEvent.setup();
    show({ type: 'transfer', transfer_account_uuid: 'acct-savings', transfer_budget_item_uuid: null, transfer_budget_item_name: null });
    await screen.findByDisplayValue('orig note');
    await user.click(screen.getByRole('combobox', { name: /^Type/ }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Transfer', 'Payment']);
  });

  it('never offers a savings move to a transaction on its own', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByDisplayValue('orig note');
    await user.click(screen.getByRole('combobox', { name: /^Type/ }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).not.toContain('Savings move');
  });

  it('shows the server’s words when it refuses a second side in the budget (409 SAVINGS_MOVE_ONE_SIDE)', async () => {
    const reason =
      "The other side of this savings move is already filed under a budget item, and only one side counts in the budget. Clear the other side's budget item first, or leave this side without one.";
    updateTransaction.mockRejectedValueOnce(Object.assign(new Error(reason), { status: 409, code: 'SAVINGS_MOVE_ONE_SIDE' }));
    vi.mocked(toast.error).mockClear();
    const user = userEvent.setup();
    show({ type: 'transfer' });
    await screen.findByDisplayValue('orig note');
    await user.click(screen.getByRole('combobox', { name: /^Type/ }));
    await user.click(screen.getByRole('option', { name: 'Savings move' }));
    await waitFor(() => expect(updateTransaction).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'tx-1', data: { type: 'savings move' } })));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(reason, expect.anything()));
  });
});

// A tag a rule put on is marked with the rule; taking one off says it stays off, and the
// page asks for the server's set again (a report root's tag replaces its other one).
describe('TransactionDetailPage: tags from tag rules', () => {
  afterEach(resetLoading);

  it('marks a rule’s tag, says a tag taken off stays off, and takes it off', async () => {
    const user = userEvent.setup();
    txTagsData = [
      { id: 7, uuid: '0190a000-0022-7000-8000-000000000007', name: 'Groceries', color: '#22C55E', icon: null, parent_id: null, level: 0, tagging_type: 'auto', tag_rule_uuid: '0190a000-003e-7000-8000-000000000001', tag_rule_name: 'Costco runs' },
    ] as never;
    api = mockApi({
      ...emptyChat,
      'DELETE /tags/transaction/:uuid/tag/:tagId': { success: true, message: 'Tag removed' },
      'GET /categories': [],
    });
    renderPage();
    expect(await screen.findByText('A tag you take off stays off: no tag rule puts it back until you add it again.')).toBeInTheDocument();
    const remove = screen.getByRole('button', { name: 'Remove Groceries (Added by the rule “Costco runs”: it comes off when the rule stops matching.)' });
    await user.click(remove);
    await waitFor(() => expect(api.calls('DELETE /tags/transaction/:uuid/tag/:tagId')[0]?.params).toEqual({ uuid: 'tx-1', tagId: '7' }));
    expect(toast.success).toHaveBeenCalledWith('Tags updated');
  });
});
