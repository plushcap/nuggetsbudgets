import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import BudgetItemRowMenu from '../BudgetItemRowMenu';

// jsdom lacks the pointer-capture and scroll APIs Radix DropdownMenu calls.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const renderMenu = (handlers: { onView?: () => void; onEdit?: () => void; onRetire?: () => void } = {}) =>
  renderWithProviders(
    <Theme>
      <BudgetItemRowMenu
        onView={handlers.onView ?? vi.fn()}
        onEdit={handlers.onEdit ?? vi.fn()}
        onRetire={handlers.onRetire ?? vi.fn()}
      />
    </Theme>,
  );

const entries = async () => (await screen.findAllByRole('menuitem')).map((entry) => entry.textContent?.trim());

describe('BudgetItemRowMenu', () => {
  it('renders the actions trigger', () => {
    renderMenu();
    expect(screen.getByRole('button', { name: /budget item actions/i })).toBeInTheDocument();
  });

  it('opens the menu and fires Edit', async () => {
    const onEdit = vi.fn();
    renderMenu({ onEdit });
    await userEvent.click(screen.getByRole('button', { name: /budget item actions/i }));
    await userEvent.click(await screen.findByText('Edit'));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('fires Archive or delete', async () => {
    const onRetire = vi.fn();
    renderMenu({ onRetire });
    await userEvent.click(screen.getByRole('button', { name: /budget item actions/i }));
    await userEvent.click(await screen.findByText('Archive or delete…'));
    expect(onRetire).toHaveBeenCalledTimes(1);
  });

  it('lists View, Edit and Archive, and nothing a row has no use for', async () => {
    renderMenu();
    await userEvent.click(screen.getByRole('button', { name: /budget item actions/i }));
    expect(await entries()).toEqual(['View', 'Edit', 'Archive or delete…']);
  });

  it('leaves Archive out for a row that has none, and adds Move money and Activity for one that asks', async () => {
    const onTransfer = vi.fn();
    const onActivity = vi.fn();
    renderWithProviders(
      <Theme>
        <BudgetItemRowMenu onView={vi.fn()} onEdit={vi.fn()} onTransfer={onTransfer} onActivity={onActivity} />
      </Theme>,
    );
    await userEvent.click(screen.getByRole('button', { name: /budget item actions/i }));
    expect(await entries()).toEqual(['Move money', 'Activity', 'View', 'Edit']);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move money' }));
    expect(onTransfer).toHaveBeenCalledTimes(1);
    expect(onActivity).not.toHaveBeenCalled();
  });
});
