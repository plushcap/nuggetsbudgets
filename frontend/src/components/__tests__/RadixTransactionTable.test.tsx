import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import RadixTransactionTable from '../RadixTransactionTable';
import { updateTransaction, type BudgetPeriod, type Transaction, type User } from '../../services/api';

vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return { ...actual, updateTransaction: vi.fn(), getTags: vi.fn(async () => []), getBudgetItems: vi.fn(async () => []) };
});
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const transaction = {
  id: 1,
  uuid: 't-1',
  description: 'Corner store',
  amount: -12.5,
  transaction_date: '2026-10-20',
  review_status: 'needs review',
  status: 'posted',
  assigned_to: null,
  tags: [],
} as unknown as Transaction;
const users = [{ id: 7, first_name: 'Alice', last_name: 'Smith' }] as unknown as User[];
const budgetPeriods = [{ id: 3, name: 'October 2026' }] as unknown as BudgetPeriod[];

// The merchant, tag and budget item pages pass the table no handlers.
const renderTable = () =>
  renderWithProviders(
    <Theme>
      <RadixTransactionTable transactions={[transaction]} users={users} budgetPeriods={budgetPeriods} budgetItems={[]} />
    </Theme>,
  );

describe('RadixTransactionTable quick actions on a page without handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(updateTransaction).mockResolvedValue({} as Awaited<ReturnType<typeof updateTransaction>>);
  });

  it('assigns the transaction through the context menu', async () => {
    renderTable();
    fireEvent.contextMenu(screen.getAllByText('Corner store')[0]);
    await userEvent.click(await screen.findByText('Assign to'));
    await userEvent.click(await screen.findByText('Alice Smith'));

    await waitFor(() => expect(updateTransaction).toHaveBeenCalledWith('t-1', { assigned_to: 7 }));
    expect(toast.success).toHaveBeenCalledWith('Transaction assigned to Alice');
  });

  it('says why a change failed instead of failing silently', async () => {
    vi.mocked(updateTransaction).mockRejectedValue(new Error('This transaction is split; assign its parts instead'));
    renderTable();
    fireEvent.contextMenu(screen.getAllByText('Corner store')[0]);
    await userEvent.click(await screen.findByText('Assign to'));
    await userEvent.click(await screen.findByText('Unassign'));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This transaction is split; assign its parts instead'));
    expect(updateTransaction).toHaveBeenCalledWith('t-1', { assigned_to: null });
  });
});

describe('RadixTransactionTable status icons', () => {
  it('words its review-status, assignee and tag icons for a screen reader', () => {
    renderWithProviders(
      <Theme>
        <RadixTransactionTable
          transactions={[
            transaction,
            {
              ...transaction,
              id: 2,
              uuid: 't-2',
              review_status: 'flagged',
              assigned_to: 7,
              tags: [{ id: 1, name: 'Groceries', icon: 'Tag', color: '#2563eb' }, { id: 2, name: 'Vacation', icon: 'Tag' }],
            } as unknown as Transaction,
          ]}
          users={users}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
        />
      </Theme>,
    );
    const [, firstRow, secondRow] = screen.getAllByRole('row');
    // The review circle says the status, and what a click does.
    expect(within(firstRow).getByRole('button', { name: /^Needs review\. Mark reviewed: Corner store/ })).toBeInTheDocument();
    expect(firstRow).toHaveTextContent('Unassigned');
    expect(within(secondRow).getByRole('button', { name: /^Flagged\. Mark reviewed: Corner store/ })).toBeInTheDocument();
    expect(secondRow).toHaveTextContent('Assigned to Alice Smith');
    expect(secondRow).toHaveTextContent('Groceries, Vacation');
  });
});

// The status showed the stored value ('cleared') and coloured it through toLowerCase(); it shows
// the label and compares the value itself, keeping a value from before today's list as it is.
describe('RadixTransactionTable status', () => {
  it("shows each status's label with its dot: green once cleared, amber while pending, a legacy value as it is", () => {
    renderWithProviders(
      <Theme>
        <RadixTransactionTable
          transactions={[
            { ...transaction, status: 'cleared' } as unknown as Transaction,
            { ...transaction, id: 2, uuid: 't-2', status: 'pending' } as unknown as Transaction,
            { ...transaction, id: 3, uuid: 't-3', status: 'reconciled' } as unknown as Transaction,
            { ...transaction, id: 4, uuid: 't-4', status: 'posted' } as unknown as Transaction,
          ]}
          users={users}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
        />
      </Theme>,
    );
    const [, cleared, pending, reconciled, legacy] = screen.getAllByRole('row');
    const status = (row: HTMLElement | undefined) => row?.querySelector('[data-status-tone]');
    expect(status(cleared)).toHaveTextContent('Cleared');
    expect(status(cleared)).toHaveAttribute('data-status-tone', 'green');
    expect(status(pending)).toHaveTextContent('Pending');
    expect(status(pending)).toHaveAttribute('data-status-tone', 'amber');
    expect(status(reconciled)).toHaveTextContent('Reconciled');
    expect(status(reconciled)).toHaveAttribute('data-status-tone', 'green');
    expect(status(legacy)).toHaveTextContent('posted');
    expect(status(legacy)).toHaveAttribute('data-status-tone', 'gray');
  });
});

describe('RadixTransactionTable selection checkboxes', () => {
  it('names each checkbox after its row, and selects from the keyboard', async () => {
    const onTransactionSelect = vi.fn();
    const onSelectAll = vi.fn();
    renderWithProviders(
      <Theme>
        <RadixTransactionTable
          transactions={[transaction]}
          users={users}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
          onTransactionSelect={onTransactionSelect}
          onSelectAll={onSelectAll}
        />
      </Theme>,
    );

    // One per layout (the desktop table and the phone rows).
    const rowBoxes = screen.getAllByRole('checkbox', { name: 'Select Corner store, 10/20/2026' });
    expect(rowBoxes).toHaveLength(2);
    rowBoxes[0].focus();
    await userEvent.keyboard(' ');
    expect(onTransactionSelect).toHaveBeenCalledWith('t-1');

    await userEvent.click(screen.getByRole('checkbox', { name: 'Select all transactions' }));
    expect(onSelectAll).toHaveBeenCalled();
  });
});

// A person's initials were white on their own colour, however light it was.
describe("RadixTransactionTable on a person's colour", () => {
  it("draws the assignee's initials in a colour that reads on theirs", () => {
    const pale = { id: 8, first_name: 'Bea', last_name: 'Lane', default_color: '#FEF08A' } as unknown as User;
    renderWithProviders(
      <Theme>
        <RadixTransactionTable
          transactions={[{ ...transaction, assigned_to: 8, assigned_user: pale } as unknown as Transaction]}
          users={[pale]}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
        />
      </Theme>,
    );
    const avatar = screen.getAllByTitle('Bea Lane')[0];
    expect(avatar).toHaveStyle({ backgroundColor: '#FEF08A', color: '#000000' });
    expect(avatar).not.toHaveClass('text-white');
  });

  // With no colour, the initials were white on gray-9 (3.30:1 on slate).
  it("draws the initials of someone with no colour in step-12 text on a gray tint", () => {
    const plain = { id: 9, first_name: 'Cal', last_name: 'Moss', default_color: null } as unknown as User;
    renderWithProviders(
      <Theme>
        <RadixTransactionTable
          transactions={[{ ...transaction, assigned_to: 9, assigned_user: plain } as unknown as Transaction]}
          users={[plain]}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
        />
      </Theme>,
    );
    for (const avatar of screen.getAllByTitle('Cal Moss')) {
      expect(avatar).toHaveClass('bg-[var(--gray-5)]', 'text-[var(--gray-12)]');
      expect(avatar).not.toHaveClass('text-[var(--gray-contrast)]');
    }
  });
});

// The sheet opens without a Dialog.Trigger, so Radix gave the focus back to nothing and
// it went to <body> when the sheet closed: a keyboard user started over from the page's top.
describe('RadixTransactionTable quick-actions sheet focus', () => {
  it('gives the focus back to the button that opened the sheet when it closes', async () => {
    const user = userEvent.setup();
    renderTable();
    const [quick] = screen.getAllByRole('button', { name: /^Quick actions for Corner store/ });
    quick.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(quick).toHaveFocus();
  });

  // Safari doesn't focus a button that is clicked, so the sheet took the focused element
  // (<body>) as its opener and gave the focus back to nothing. A click passes its button.
  it.each([0, 1])('gives the focus back to the button clicked without focusing it (Safari), layout %i', async (layout) => {
    const user = userEvent.setup();
    renderTable();
    const quick = screen.getAllByRole('button', { name: /^Quick actions for Corner store/ })[layout];
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.click(quick);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(quick).not.toHaveFocus();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(quick).toHaveFocus();
  });
});

describe('RadixTransactionTable row actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(updateTransaction).mockResolvedValue({} as Awaited<ReturnType<typeof updateTransaction>>);
  });

  it('marks a transaction reviewed from its review circle, and not reviewed again', async () => {
    renderWithProviders(
      <Theme>
        <RadixTransactionTable
          transactions={[transaction, { ...transaction, id: 2, uuid: 't-2', review_status: 'reviewed' } as unknown as Transaction]}
          users={users}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
        />
      </Theme>,
    );
    const [, open, reviewed] = screen.getAllByRole('row');
    const circle = within(open).getByRole('button', { name: /^Needs review\. Mark reviewed/ });
    expect(circle).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(circle);
    await waitFor(() => expect(updateTransaction).toHaveBeenCalledWith('t-1', { review_status: 'reviewed' }));

    const done = within(reviewed).getByRole('button', { name: /^Reviewed\. Mark as not reviewed/ });
    expect(done).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(done);
    await waitFor(() => expect(updateTransaction).toHaveBeenCalledWith('t-2', { review_status: 'needs review' }));
  });

  it("offers to assign a task nobody has, and opens the list of people", async () => {
    renderWithProviders(
      <Theme>
        <RadixTransactionTable
          transactions={[
            transaction,
            { ...transaction, id: 2, uuid: 't-2', assigned_to: 7 } as unknown as Transaction,
            { ...transaction, id: 3, uuid: 't-3', review_status: 'reviewed' } as unknown as Transaction,
          ]}
          users={users}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
        />
      </Theme>,
    );
    const [, unassigned, assigned, reviewed] = screen.getAllByRole('row');
    // Not on a row someone has, nor on one already reviewed.
    expect(within(assigned).queryByRole('button', { name: /^Assign Corner store/ })).not.toBeInTheDocument();
    expect(within(reviewed).queryByRole('button', { name: /^Assign Corner store/ })).not.toBeInTheDocument();

    await userEvent.click(within(unassigned).getByRole('button', { name: /^Assign Corner store/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Transaction actions' });
    await userEvent.click(within(dialog).getByRole('button', { name: /Alice Smith/ }));
    await waitFor(() => expect(updateTransaction).toHaveBeenCalledWith('t-1', { assigned_to: 7 }));
  });

  it("links a row to its transaction and to the open conversations about it, when the page knows of any", () => {
    renderWithProviders(
      <Theme>
        <RadixTransactionTable
          transactions={[transaction, { ...transaction, id: 2, uuid: 't-2' } as unknown as Transaction]}
          users={users}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
          openChats={new Map([['t-2', { count: 2, fromAgent: true, conversationUuid: 'c-1' }]])}
        />
      </Theme>,
      { route: '/tags/abc?page=2' },
    );
    const [, first, second] = screen.getAllByRole('row');
    const back = encodeURIComponent('/tags/abc?page=2');
    expect(within(first).getByRole('link', { name: 'Corner store' })).toHaveAttribute('href', `/transactions/t-1?returnTo=${back}`);
    expect(within(first).queryByRole('link', { name: /open conversation/ })).not.toBeInTheDocument();
    expect(within(second).getByRole('link', { name: '2 open conversations with an agent about Corner store, 10/20/2026' })).toHaveAttribute(
      'href',
      '/agent-chat?chat=c-1',
    );
  });

  it("names the charge a split's part belongs to, as a link to it, and nothing on another row", () => {
    const splitOf = { uuid: 't-9', amount: -74.48, merchant_name: 'Amazon', description: 'AMZN MKTP' };
    renderWithProviders(
      <Theme>
        <RadixTransactionTable
          transactions={[
            { ...transaction, split_of: splitOf } as unknown as Transaction,
            { ...transaction, id: 2, uuid: 't-2', split_of: { ...splitOf, merchant_name: null } } as unknown as Transaction,
            { ...transaction, id: 3, uuid: 't-3', split_of: null } as unknown as Transaction,
          ]}
          users={users}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
        />
      </Theme>,
      { route: '/tasks' },
    );
    const [, part, unnamed, whole] = screen.getAllByRole('row');
    expect(part).toHaveTextContent('Part of Amazon, $74.48');
    expect(within(part!).getByRole('link', { name: 'Amazon, $74.48' })).toHaveAttribute('href', '/transactions/t-9?returnTo=%2Ftasks');
    expect(unnamed).toHaveTextContent('Part of AMZN MKTP, $74.48');
    expect(whole).not.toHaveTextContent('Part of');
  });

  it('shows the account under the payee, the type as its label and income with a plus', () => {
    renderWithProviders(
      <Theme>
        <RadixTransactionTable
          transactions={[
            { ...transaction, account_name: 'Everyday checking', type: 'balance adjustment' } as unknown as Transaction,
            { ...transaction, id: 2, uuid: 't-2', type: 'income', amount: 2500, budget_item_name: 'Paycheck', budget_period_id: 3 } as unknown as Transaction,
          ]}
          users={users}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
          showAccount
        />
      </Theme>,
    );
    const [, adjustment, income] = screen.getAllByRole('row');
    expect(adjustment).toHaveTextContent('Everyday checking');
    expect(within(adjustment).getByTitle('Balance Adjustment')).toHaveTextContent('Adjustment');
    expect(adjustment).toHaveTextContent('Uncategorized');
    expect(adjustment).toHaveTextContent('($12.50)');
    expect(income).toHaveTextContent('+$2,500.00');
    expect(income).toHaveTextContent('Paycheck');
    expect(income).toHaveTextContent('October 2026');
  });
});

// A row a closed budget period locks (the list's `closed_period_name`, the server's word)
// looks locked before the click: the server would only refuse the change.
describe('RadixTransactionTable rows of a closed budget period', () => {
  const locked = { ...transaction, id: 2, uuid: 't-2', description: 'Old shop', closed_period_name: 'September 2026' } as unknown as Transaction;
  const REASON = 'September 2026 is closed: the amount, date, budget and review status stay as they are';
  const renderRows = () =>
    renderWithProviders(
      <Theme>
        <RadixTransactionTable transactions={[transaction, locked]} users={users} budgetPeriods={budgetPeriods} budgetItems={[{ id: 4, uuid: 'bi-4', name: 'Groceries', type: 'Monthly', status: 'active' }] as never} />
      </Theme>,
    );

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(updateTransaction).mockResolvedValue({} as Awaited<ReturnType<typeof updateTransaction>>);
  });

  it('marks the row with a padlock that says why, and turns its review circle off', async () => {
    renderRows();
    const [, open, closed] = screen.getAllByRole('row');
    // The padlock: its reason as a tooltip and for a screen reader.
    const mark = closed.querySelector('[data-locked]');
    expect(mark).toHaveAttribute('title', REASON);
    expect(mark).toHaveTextContent(REASON);
    expect(open.querySelector('[data-locked]')).toBeNull();

    // The circle still shows the status, and says why it stays.
    const circle = within(closed).getByRole('button', { name: /^Needs review\. September 2026 is closed: Old shop/ });
    expect(circle).toBeDisabled();
    await userEvent.click(circle);
    expect(updateTransaction).not.toHaveBeenCalled();
    expect(within(open).getByRole('button', { name: /^Needs review\. Mark reviewed/ })).toBeEnabled();

    // The row still opens: its name is the link to its page, and Edit and More stay.
    expect(within(closed).getByRole('link', { name: 'Old shop' })).toHaveAttribute('href', expect.stringContaining('/transactions/t-2'));
    expect(within(closed).getByRole('button', { name: /^Edit Old shop/ })).toBeEnabled();
    expect(within(closed).getByRole('button', { name: /^Quick actions for Old shop/ })).toBeEnabled();
  });

  it('shows the same on a phone row: the padlock with "Closed" where "Mark reviewed" was', () => {
    renderRows();
    const [open, closed] = Array.from(document.querySelectorAll<HTMLElement>('[data-transaction-row]'));
    expect(within(open).getByRole('button', { name: /^Mark reviewed: Corner store/ })).toBeEnabled();
    expect(within(closed).queryByRole('button', { name: /^Mark reviewed:/ })).not.toBeInTheDocument();
    const mark = closed.querySelector('[data-locked]');
    expect(mark).toHaveAttribute('title', REASON);
    expect(mark).toHaveTextContent('Closed');
    expect(within(closed).getByRole('button', { name: /^Needs review\. September 2026 is closed/ })).toBeDisabled();
  });

  it('turns off review, budget period and budget item in the right-click menu, and keeps assigning and tagging', async () => {
    renderRows();
    fireEvent.contextMenu(screen.getAllByText('Old shop')[0]);
    expect(await screen.findByText('September 2026 is closed')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Mark as reviewed' })).toHaveAttribute('data-disabled');
    expect(screen.getByRole('menuitem', { name: 'Budget period' })).toHaveAttribute('data-disabled');
    expect(screen.getByRole('menuitem', { name: 'Budget item' })).toHaveAttribute('data-disabled');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Assign to' }));
    await userEvent.click(await screen.findByText('Alice Smith'));
    await waitFor(() => expect(updateTransaction).toHaveBeenCalledWith('t-2', { assigned_to: 7 }));
  });

  it('turns the same off in the quick-actions sheet, with the reason, and keeps Assign and Edit', async () => {
    renderRows();
    const [, , closed] = screen.getAllByRole('row');
    await userEvent.click(within(closed).getByRole('button', { name: /^Quick actions for Old shop/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Transaction actions' });
    expect(within(sheet).getByRole('note')).toHaveTextContent('September 2026 is closed');
    expect(within(sheet).getByRole('button', { name: 'Mark as reviewed' })).toBeDisabled();
    expect(within(sheet).getByRole('button', { name: 'Budget period' })).toBeDisabled();
    expect(within(sheet).getByRole('button', { name: 'Budget item' })).toBeDisabled();
    expect(within(sheet).getByRole('button', { name: 'Assign to' })).toBeEnabled();
    expect(within(sheet).getByRole('button', { name: 'Edit transaction' })).toBeEnabled();
  });

  it('leaves the sheet of a row that is not locked as it was', async () => {
    renderRows();
    const [, open] = screen.getAllByRole('row');
    await userEvent.click(within(open).getByRole('button', { name: /^Quick actions for Corner store/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Transaction actions' });
    expect(within(sheet).queryByRole('note')).not.toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Mark as reviewed' })).toBeEnabled();
    expect(within(sheet).getByRole('button', { name: 'Budget item' })).toBeEnabled();
  });
});

describe('RadixTransactionTable card', () => {
  it('draws the filters above the rows and the pager under them, in one named card', () => {
    renderWithProviders(
      <Theme>
        <RadixTransactionTable
          label="Tasks"
          transactions={[transaction]}
          users={users}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
          toolbar={<div>the filters</div>}
          footer={<div>the pager</div>}
        />
      </Theme>,
    );
    const card = screen.getByRole('region', { name: 'Tasks' });
    expect(card).toHaveTextContent('the filters');
    expect(card).toHaveTextContent('the pager');
    expect(within(card).getByRole('table')).toBeInTheDocument();
  });

  it('says there are none, or what the page says instead, and keeps the filters', () => {
    const { rerender } = renderWithProviders(
      <Theme>
        <RadixTransactionTable transactions={[]} users={users} budgetPeriods={budgetPeriods} budgetItems={[]} toolbar={<div>the filters</div>} />
      </Theme>,
    );
    expect(screen.getByText('No transactions found')).toBeInTheDocument();
    expect(screen.getByText('the filters')).toBeInTheDocument();
    rerender(
      <Theme>
        <RadixTransactionTable transactions={[]} users={users} budgetPeriods={budgetPeriods} budgetItems={[]} emptyState={<p>Nothing to review</p>} />
      </Theme>,
    );
    expect(screen.getByText('Nothing to review')).toBeInTheDocument();
    expect(screen.queryByText('No transactions found')).not.toBeInTheDocument();
  });

  it('while it loads, keeps its card and its filters, and says it is loading', () => {
    renderWithProviders(
      <Theme>
        <RadixTransactionTable
          label="Transactions"
          loading
          transactions={[]}
          users={users}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
          selectedTransactions={new Set(['t-1'])}
          toolbar={(bulk) => <div data-testid="toolbar">{bulk}</div>}
        />
      </Theme>,
    );
    const card = screen.getByRole('region', { name: 'Transactions' });
    expect(within(card).getByLabelText('Loading transactions')).toHaveAttribute('aria-busy', 'true');
    expect(within(card).getByTestId('toolbar')).toBeEmptyDOMElement();
    expect(screen.queryByText('No transactions found')).not.toBeInTheDocument();
  });

  it('fits its card: a narrow one leaves out Type, Category and Status, a narrower one shows the phone rows', () => {
    const { rerender } = renderWithProviders(
      <Theme>
        <RadixTransactionTable transactions={[transaction]} users={users} budgetPeriods={budgetPeriods} budgetItems={[]} />
      </Theme>,
    );
    // The card's width decides (container queries), so the table also fits beside a side panel.
    const table = screen.getByRole('table');
    const heading = (name: string) => within(table).getByRole('columnheader', { name });
    expect(heading('Type')).toHaveClass('@max-[940px]:hidden');
    expect(heading('Status')).toHaveClass('@max-[940px]:hidden');
    expect(heading('Category')).toHaveClass('@max-[940px]:hidden');
    expect(heading('Amount')).not.toHaveClass('@max-[940px]:hidden');
    // Each row's cells follow their headings.
    expect(within(table).getAllByRole('row')[1].querySelectorAll('.\\@max-\\[940px\\]\\:hidden')).toHaveLength(3);
    expect(table.closest('.hidden')).toHaveClass('@min-[752px]:block');
    expect(document.querySelector('[data-transaction-row]')?.parentElement).toHaveClass('@min-[752px]:hidden');

    // With a balance column the table needs 100px more.
    rerender(
      <Theme>
        <RadixTransactionTable transactions={[transaction]} users={users} budgetPeriods={budgetPeriods} budgetItems={[]} showBalance />
      </Theme>,
    );
    expect(within(screen.getByRole('table')).getByRole('columnheader', { name: 'Type' })).toHaveClass('@max-[1040px]:hidden');
    expect(screen.getByRole('table').closest('.hidden')).toHaveClass('@min-[852px]:block');
  });

  it('hands the bulk actions to a toolbar that places them, and gives them a row of their own otherwise', () => {
    const selected = new Set(['t-1']);
    const { rerender } = renderWithProviders(
      <Theme>
        <RadixTransactionTable
          transactions={[transaction]}
          users={users}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
          selectedTransactions={selected}
          toolbar={(bulk) => <div data-testid="toolbar">{bulk}</div>}
        />
      </Theme>,
    );
    expect(within(screen.getByTestId('toolbar')).getByRole('group', { name: 'Selected transactions' })).toHaveTextContent('1 selected');
    expect(document.querySelector('[data-bulk-row]')).toBeNull();

    rerender(
      <Theme>
        <RadixTransactionTable transactions={[transaction]} users={users} budgetPeriods={budgetPeriods} budgetItems={[]} selectedTransactions={selected} />
      </Theme>,
    );
    expect(within(document.querySelector('[data-bulk-row]') as HTMLElement).getByRole('group', { name: 'Selected transactions' })).toBeInTheDocument();

    // Nothing selected, or a table without checkboxes: no bar.
    rerender(
      <Theme>
        <RadixTransactionTable
          transactions={[transaction]}
          users={users}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
          selectedTransactions={selected}
          showCheckboxes={false}
        />
      </Theme>,
    );
    expect(screen.queryByRole('group', { name: 'Selected transactions' })).not.toBeInTheDocument();
  });

  it('clears the selection through the page, or row by row without a handler', async () => {
    const onTransactionSelect = vi.fn();
    const onClearSelection = vi.fn();
    const table = (clear?: () => void) => (
      <Theme>
        <RadixTransactionTable
          transactions={[transaction, { ...transaction, id: 2, uuid: 't-2' } as unknown as Transaction]}
          users={users}
          budgetPeriods={budgetPeriods}
          budgetItems={[]}
          selectedTransactions={new Set(['t-1', 't-2', 'on-another-page'])}
          onTransactionSelect={onTransactionSelect}
          onClearSelection={clear}
        />
      </Theme>
    );
    const { rerender } = renderWithProviders(table());
    // Only the rows shown count.
    expect(screen.getByRole('group', { name: 'Selected transactions' })).toHaveTextContent('2 selected');
    await userEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(onTransactionSelect.mock.calls).toEqual([['t-1'], ['t-2']]);

    rerender(table(onClearSelection));
    await userEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(onClearSelection).toHaveBeenCalledTimes(1);
  });
});
