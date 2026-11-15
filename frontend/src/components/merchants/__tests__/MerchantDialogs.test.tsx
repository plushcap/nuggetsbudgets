import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import type { Merchant } from '../../../services/api';
import DeleteMerchantDialog from '../DeleteMerchantDialog';
import MergeMerchantDialog from '../MergeMerchantDialog';

const acme = { id: 1, uuid: 'm-1', name: 'Acme', transaction_count: 4, rule_count: 1 } as Merchant;
const others = [{ id: 2, uuid: 'm-2', name: 'Acme Inc', transaction_count: 9, rule_count: 2 }] as Merchant[];

describe('the merchant dialogs', () => {
  it('delete: names its replacement choice, and deletes on confirm', async () => {
    const onConfirm = vi.fn();
    const onReplacementChange = vi.fn();
    render(
      <Theme>
        <DeleteMerchantDialog merchant={acme} merchants={others} replacementMerchant={null} onReplacementChange={onReplacementChange} onConfirm={onConfirm} onCancel={vi.fn()} />
      </Theme>,
    );
    // A merchant with transactions says how many there are to move.
    expect(screen.getByRole('dialog', { name: 'Delete merchant' })).toHaveTextContent('Acme has 4 transactions');
    await userEvent.click(screen.getByRole('button', { name: 'Move what uses it to No replacement' }));
    await userEvent.click(await screen.findByRole('option', { name: /Acme Inc/ }));
    expect(onReplacementChange).toHaveBeenCalledWith('m-2');
    await userEvent.click(screen.getByRole('button', { name: 'Delete merchant' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('delete: shows the replacement chosen', () => {
    render(
      <Theme>
        <DeleteMerchantDialog merchant={acme} merchants={others} replacementMerchant="m-2" onReplacementChange={vi.fn()} onConfirm={vi.fn()} onCancel={vi.fn()} />
      </Theme>,
    );
    expect(screen.getByRole('button', { name: 'Move what uses it to Selected merchant: Acme Inc' })).toBeInTheDocument();
  });

  it('delete: offers no replacement when there is no other merchant', () => {
    render(
      <Theme>
        <DeleteMerchantDialog merchant={acme} merchants={[]} replacementMerchant={null} onReplacementChange={vi.fn()} onConfirm={vi.fn()} onCancel={vi.fn()} />
      </Theme>,
    );
    expect(screen.queryByRole('button', { name: /Move what uses it to/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete merchant' })).toBeEnabled();
  });

  it('merge: waits for a target, then shows what each merchant has now and after', () => {
    const props = { sourceMerchant: acme, onSourceChange: vi.fn(), merchants: [acme, ...others], onTargetChange: vi.fn(), onConfirm: vi.fn(), onCancel: vi.fn() };
    const { rerender } = render(<Theme><MergeMerchantDialog {...props} targetMerchant={null} /></Theme>);
    expect(screen.getByRole('button', { name: 'Into (kept) Choose the merchant to keep' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Merge merchants' })).toBeDisabled();
    expect(screen.queryByRole('table')).toBeNull();

    rerender(<Theme><MergeMerchantDialog {...props} targetMerchant="m-2" /></Theme>);
    expect(screen.getByRole('button', { name: 'Merge merchants' })).toBeEnabled();
    const rows = screen.getAllByRole('row').map((row) => row.textContent);
    expect(rows[1]).toBe('Acme4 transactions · 1 ruleDeleted');
    // The kept merchant takes the other's transactions; a rule both have isn't doubled.
    expect(rows[2]).toBe('Acme Inc9 transactions · 2 rules13 transactions · up to 3 rules');
  });

  it('merge: asks for both merchants when it opens with neither, and offers each side the others', async () => {
    const onSourceChange = vi.fn();
    const props = { onSourceChange, merchants: [acme, ...others], onTargetChange: vi.fn(), onConfirm: vi.fn(), onCancel: vi.fn() };
    render(<Theme><MergeMerchantDialog {...props} sourceMerchant={null} targetMerchant="m-2" /></Theme>);
    expect(screen.getByRole('button', { name: 'Merge merchants' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Merge Choose the duplicate' }));
    // The merchant that is kept isn't offered as the one merged away.
    expect(screen.queryByRole('option', { name: /Acme Inc/ })).toBeNull();
    await userEvent.click(await screen.findByRole('option', { name: /Acme/ }));
    expect(onSourceChange).toHaveBeenCalledWith(acme);
  });
});
