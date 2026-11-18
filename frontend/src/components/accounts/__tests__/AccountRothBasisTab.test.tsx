import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { mockApi } from '../../../test/apiServer';
import AccountRothBasisTab from '../AccountRothBasisTab';
import { ACCOUNT_UUID, basisAnswer, basisEntry } from './rothBasisFixtures';

/** The account page's Roth basis tab in its states: nothing entered, deposits to tag, a basis above the balance. Made-up figures. */

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const account = { uuid: ACCOUNT_UUID, name: 'Test Roth', id: 42 };
const renderTab = (answer: ReturnType<typeof basisAnswer>) => {
  const api = mockApi({ [`GET /retirement-basis/accounts/${ACCOUNT_UUID}`]: answer, 'GET /accounts': [] });
  renderWithProviders(
    <Theme>
      <AccountRothBasisTab account={account} />
    </Theme>,
  );
  return api;
};

afterEach(() => vi.unstubAllGlobals());

describe('AccountRothBasisTab', () => {
  it('explains an account with nothing recorded and offers the two ways in', async () => {
    renderTab(basisAnswer({ opening_recorded: false, first_tax_year_set: null, untagged: { count: 3, cents: 90_000 } }, { entries: [] }));
    expect(await screen.findByRole('heading', { name: 'No Roth basis recorded' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Tag transactions (3)' })).toHaveAttribute('href', '/transactions?basisToTag=true&accountId=42');
    expect(screen.getByText(/takes the whole Roth balance as contributions, free of tax/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add opening basis' }).length).toBeGreaterThan(0);
    expect(screen.queryByText('Layers')).not.toBeInTheDocument();
  });

  it('shows the summary, the layers with their five-year dates, and the entries', async () => {
    renderTab(basisAnswer());
    expect(await screen.findByText('Conversion · 2023')).toBeInTheDocument();
    expect(screen.getByText('Free of the 10% from Jan 1, 2028')).toBeInTheDocument();
    expect(screen.getByText('Contributions (2018–2025)')).toBeInTheDocument();
    expect(screen.getByText('Every deposit and withdrawal is tagged')).toBeInTheDocument();
    expect(screen.getByText('Opening basis')).toBeInTheDocument();
    expect(screen.queryByText(/aren’t tagged|isn’t tagged/)).not.toBeInTheDocument();
    expect(screen.queryByText('Retirement doesn’t use these entries yet')).not.toBeInTheDocument();
    expect(screen.queryByText(/more than the Roth balance/)).not.toBeInTheDocument();
  });

  it('warns of untagged deposits, naming them, with a way to tag them', async () => {
    renderTab(
      basisAnswer(
        { untagged: { count: 2, cents: 60_000 } },
        {
          untagged_transactions: [
            { transaction_uuid: '0193a1b2-0000-7000-8000-0000000000d1', transaction_date: '2026-11-01', amount: '200.00', from_account_name: 'Test Checking' },
            { transaction_uuid: '0193a1b2-0000-7000-8000-0000000000d2', transaction_date: '2026-10-02', amount: '400.00', from_account_name: 'Test Checking' },
          ],
        },
      ),
    );
    expect(await screen.findByText('2 transactions aren’t tagged')).toBeInTheDocument();
    expect(screen.getByText(/both from Test Checking/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Tag them →' })).toHaveAttribute('href', '/transactions?basisToTag=true&accountId=42');
  });

  it('says in red when the basis is above the Roth balance', async () => {
    renderTab(basisAnswer({ basis_cents: 500_000, roth_balance_cents: 410_000, earnings_cents: 0, basis_over_balance_cents: 90_000 }));
    expect(await screen.findByText('The basis is $900.00 more than the Roth balance')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review entries →' })).toBeInTheDocument();
  });

  it('says the plan doesn’t use synced entries until an opening basis is set', async () => {
    renderTab(basisAnswer({ opening_recorded: false, first_tax_year_set: null }));
    expect(await screen.findByText('Retirement doesn’t use these entries yet')).toBeInTheDocument();
  });

  it('lists the entries to review: one that no longer fits its transaction, and one to confirm', async () => {
    const answer = basisAnswer(
      { stale: 1, to_confirm: 1 },
      {
        entries: [
          basisEntry({ uuid: '0193a1b2-0000-7000-8000-0000000000c5', transaction_uuid: '0193a1b2-0000-7000-8000-0000000000d5', stale: true, entry_date: '2026-05-01' }),
          basisEntry({ uuid: '0193a1b2-0000-7000-8000-0000000000c6', transaction_uuid: '0193a1b2-0000-7000-8000-0000000000d6', source: 'pre_tax', needs_confirmation: true, entry_date: '2026-05-02' }),
          basisEntry({ uuid: '0193a1b2-0000-7000-8000-0000000000c7', entry_date: '2026-05-03' }),
        ],
      },
    );
    const api = mockApi({
      [`GET /retirement-basis/accounts/${ACCOUNT_UUID}`]: answer,
      'GET /accounts': [],
      'PATCH /retirement-basis/entries/:uuid': basisEntry({ uuid: '0193a1b2-0000-7000-8000-0000000000c6', source: 'pre_tax' }),
    });
    renderWithProviders(
      <Theme>
        <AccountRothBasisTab account={account} />
      </Theme>,
    );
    const user = userEvent.setup();
    expect(await screen.findByText('Entries to review')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Review →' }));
    expect(await screen.findByText('Show the Roth entries')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Doesn’t fit its transaction: fix it there' })).toHaveAttribute('href', '/transactions/0193a1b2-0000-7000-8000-0000000000d5');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await vi.waitFor(() => expect(api.calls('PATCH /retirement-basis/entries/:uuid')).toHaveLength(1));
    expect(api.calls('PATCH /retirement-basis/entries/:uuid')[0]?.body).toEqual({ needs_confirmation: false });
  });

  it('keeps an opening conversion’s taxable part when the opening basis is saved again', async () => {
    const answer = basisAnswer(
      {},
      {
        entries: [
          basisEntry({ uuid: '0193a1b2-0000-7000-8000-0000000000c8', opening: true, kind: 'opening', entry_date: '2024-12-31', tax_year: 2024, amount: '1700.00' }),
          basisEntry({ uuid: '0193a1b2-0000-7000-8000-0000000000c9', opening: true, kind: 'conversion', entry_date: '2024-12-31', tax_year: 2023, amount: '900.00', taxable_amount: '300.00' }),
        ],
      },
    );
    const api = mockApi({
      [`GET /retirement-basis/accounts/${ACCOUNT_UUID}`]: answer,
      [`PUT /retirement-basis/accounts/${ACCOUNT_UUID}/opening`]: answer,
      'GET /accounts': [],
    });
    renderWithProviders(
      <Theme>
        <AccountRothBasisTab account={account} />
      </Theme>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add opening basis' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Taxable when converted')).toHaveValue('300.00');
    await user.click(within(dialog).getByRole('button', { name: 'Save opening basis' }));
    await vi.waitFor(() => expect(api.calls(`PUT /retirement-basis/accounts/${ACCOUNT_UUID}/opening`)).toHaveLength(1));
    expect(api.calls(`PUT /retirement-basis/accounts/${ACCOUNT_UUID}/opening`)[0]?.body).toMatchObject({
      roth_contributions: '1700.00',
      conversions: [{ tax_year: 2023, amount: '900.00', taxable_amount: '300.00' }],
    });
  });

  it('opens the opening basis and the conversion dialogs', async () => {
    renderTab(basisAnswer());
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add opening basis' }));
    const opening = await screen.findByRole('dialog');
    expect(within(opening).getByRole('heading', { name: 'Opening basis' })).toBeInTheDocument();
    await user.click(within(opening).getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Record a conversion' }));
    expect(within(await screen.findByRole('dialog')).getByRole('heading', { name: 'Record a conversion' })).toBeInTheDocument();
  });
});
