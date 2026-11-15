import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import type { ZeroBalanceAccount, ZeroBalanceSummary } from '../../../services/api';
import ZeroBalanceAccountsSection from '../ZeroBalanceAccountsSection';
import EnvelopeReconciliationSection from '../EnvelopeReconciliationSection';

const clearing: ZeroBalanceAccount = {
  uuid: '0190c3a0-0000-7000-8000-000000000001',
  name: 'Payroll clearing',
  account_type: 'checking',
  icon: 'Wallet',
  color: '#3b82f6',
  period_balance: 0,
  current_balance: 0,
  is_balanced: true,
  adjustment_needed: 0,
  adjustment_direction: 'balanced',
};
const summary = { total_accounts: 1, balanced_accounts: 1, unbalanced_accounts: 0 } as unknown as ZeroBalanceSummary;

const renderSection = (props: { accounts?: ZeroBalanceAccount[]; isLoading?: boolean; failed?: boolean }) =>
  renderWithProviders(
    <Theme>
      <ZeroBalanceAccountsSection accounts={[]} summary={summary} periodId="p-1" fullAccounts={[]} budgetPeriods={[]} {...props} />
    </Theme>,
  );

/**
 * Tailwind layout on an element: spacing, margins, padding and grids, which belong in
 * Radix props (a Card's padding is its `size`).
 */
const TAILWIND_LAYOUT = /^-?(?:space-[xy]|[mp][trblxy]?|gap(?:-[xy])?|grid-cols)-\d+$|^(?:grid|block|flex)$/;
const tailwindLayout = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>('*')].flatMap((el) =>
    [...el.classList].filter((name) => TAILWIND_LAYOUT.test(name)).map((name) => `${el.tagName.toLowerCase()}.${name}`),
  );

describe('ZeroBalanceAccountsSection', () => {
  // The loading and empty states drew a bare Info icon, with no tip behind it, where
  // the envelope reconciliation beside it has an InfoPopover in every state.
  it.each([
    ['loading', { isLoading: true }],
    ['with no zero-balance accounts', {}],
    ['with its accounts', { accounts: [clearing] }],
  ])('explains the section from its tip when %s', async (_state, props) => {
    renderSection(props);
    await userEvent.click(screen.getByRole('button', { name: 'About zero-balance accounts' }));
    expect(await screen.findByText(/require a zero balance at month-end/)).toBeInTheDocument();
  });

  it.each([
    ['loading', { isLoading: true }],
    ['with no zero-balance accounts', {}],
    ['with its accounts', { accounts: [clearing] }],
  ])('is laid out with Radix, not Tailwind spacing, when %s', (_state, props) => {
    const { container } = renderSection(props);
    expect(tailwindLayout(container)).toEqual([]);
  });
});

describe('the zero-balance accounts as one list', () => {
  it('draws one card for the section, and a row for each account in it', () => {
    const second = { ...clearing, uuid: '0190c3a0-0000-7000-8000-000000000002', name: 'Travel card' };
    const { container } = renderSection({ accounts: [clearing, second] });
    // One card, not a card per account in a grid.
    expect(container.querySelectorAll('.rt-Card')).toHaveLength(1);
    expect(container.querySelector('.rt-Grid')).toBeNull();
    const rows = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(rows.map((row) => within(row).getByRole('link', { name: 'Transactions' }).getAttribute('href'))).toEqual([
      `/accounts/${clearing.uuid}`,
      `/accounts/${second.uuid}`,
    ]);
    expect(screen.getByRole('heading', { level: 2, name: 'Zero-balance accounts' })).toBeInTheDocument();
  });

  it('says what the section is for, and where to set an account up, when there is none', () => {
    renderSection({});
    expect(screen.getByText('No zero-balance accounts')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Configure accounts' })).toHaveAttribute('href', '/accounts');
  });

  it("says the accounts aren't checked when the audit didn't load, not that none is set up", () => {
    renderSection({ failed: true });
    expect(screen.getByText('Zero-balance accounts unavailable')).toBeInTheDocument();
    expect(screen.queryByText('No zero-balance accounts')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Configure accounts' })).toBeNull();
  });
});

describe('EnvelopeReconciliationSection layout', () => {
  // Its empty state's card kept `p-12`.
  it.each([
    ['loading', { isLoading: true }],
    ['with no envelope account', {}],
  ])('is laid out with Radix, not Tailwind spacing, when %s', (_state, props) => {
    const { container } = renderWithProviders(
      <Theme>
        <EnvelopeReconciliationSection reconciliation={null} {...props} />
      </Theme>,
    );
    expect(tailwindLayout(container)).toEqual([]);
  });
});
