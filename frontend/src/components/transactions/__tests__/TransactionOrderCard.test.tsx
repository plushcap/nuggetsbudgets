import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import { transactionResponseSchema } from '@nuggets/shared';
import TransactionOrderCard from '../../storeOrders/TransactionOrderCard';
import { mockApi } from '../../../test/apiServer';
import { transaction } from '../../../test/fixtures';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { orderCharge, orderItem, orderTransaction, storeOrder } from '../../../test/storeOrderFixtures';

const paid = transactionResponseSchema.parse(transaction({ id: 1 })) as React.ComponentProps<typeof TransactionOrderCard>['transaction'];
const charge = orderCharge({ link_method: 'rule', transaction: orderTransaction({ uuid: paid.uuid }) });
const show = (answer: object, locked = false) => {
  const api = mockApi({ 'GET /store-orders/transaction/:uuid': answer });
  return { api, ...renderWithProviders(<Theme><TransactionOrderCard transaction={paid} locked={locked} /></Theme>) };
};

afterEach(() => vi.unstubAllGlobals());

describe('TransactionOrderCard', () => {
  it('shows what was bought, a few items and how many more, and the way to the order', async () => {
    const order = storeOrder({ items: Array.from({ length: 8 }, (_, n) => orderItem(n + 1, n === 0 ? { quantity: 2, unit_price: 4.5 } : {})), charges: [charge] });
    show({ order, charge_uuid: charge.uuid });
    expect(await screen.findByText('Made-up Shop order')).toBeInTheDocument();
    expect(screen.getByText('Product 1 × 2').closest('li')).toHaveTextContent('$9.00');
    expect(screen.getAllByRole('listitem')).toHaveLength(6);
    expect(screen.getByText('and 2 more')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open order' })).toHaveAttribute('href', `/orders/${order.uuid}`);
    expect(screen.getByRole('button', { name: 'Split by items' })).toBeEnabled();
  });

  it('shows nothing for a transaction with no order', async () => {
    const { api } = show({ order: null, charge_uuid: null });
    await waitFor(() => expect(api.calls('GET /store-orders/transaction/:uuid')).toHaveLength(1));
    expect(screen.queryByText(/order/i)).not.toBeInTheDocument();
  });

  it('offers no split in a closed month', async () => {
    show({ order: storeOrder({ charges: [charge] }), charge_uuid: charge.uuid }, true);
    expect(await screen.findByRole('button', { name: 'Split by items' })).toBeDisabled();
  });
});
