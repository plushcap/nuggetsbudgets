import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { Toaster } from 'react-hot-toast';
import type { StoreOrder } from '@nuggets/shared';
import { apiError, mockApi, type ApiRequest } from '../../test/apiServer';
import { account, accountsResponse, budgetItem, merchantLite, uuidFor } from '../../test/fixtures';
import { renderWithProviders } from '../../test/renderWithProviders';
import { candidates, importAnswer, orderCharge, orderItem, orderTransaction, paymentCards, store, storeOrder, storeOrders, withoutOrder } from '../../test/storeOrderFixtures';
import OrderPage from '../OrderPage';
import OrderStoresPage from '../OrderStoresPage';
import OrdersImportPage from '../OrdersImportPage';
import OrdersMissingPage from '../OrdersMissingPage';
import OrdersPage from '../OrdersPage';

Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const groceries = budgetItem({ id: 1, name: 'Groceries' });
const household = budgetItem({ id: 2, name: 'Household' });
const CHARGE = '/store-orders/charges/:uuid';

type Api = Parameters<typeof mockApi>[0];
let api: ReturnType<typeof mockApi>;
const render = (route: string, routes: Api = {}) => {
  api = mockApi({
    'GET /settings/general': [],
    'GET /stores': { stores: [store()] },
    'GET /household-people': { people: [] },
    'GET /budgets/items': [groceries, household],
    'GET /merchants': [],
    ...routes,
  });
  return renderWithProviders(
    <Theme>
      <Toaster />
      <Routes>
        <Route path="/orders" element={<OrdersPage />} />
        <Route path="/orders/missing" element={<OrdersMissingPage />} />
        <Route path="/orders/stores" element={<OrderStoresPage />} />
        <Route path="/orders/import" element={<OrdersImportPage />} />
        <Route path="/orders/:uuid" element={<OrderPage />} />
      </Routes>
    </Theme>,
    { route },
  );
};
const bodies = (key: string) => api.calls(key).map((call: ApiRequest) => call.body);

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('OrdersPage', () => {
  it('lists each order by its products, with its store, total and what is left to find', async () => {
    render('/orders', { 'GET /store-orders': storeOrders([storeOrder(), storeOrder({ uuid: uuidFor(85, 2), order_number: 'A-101', items: [], charges: [], status: 'cancelled', total: 0 })]) });
    const row = await screen.findByRole('row', { name: /Product 1 and 1 more/ });
    for (const text of ['Made-up Shop · A-100 · Alex Example', 'Mar 2, 2026', 'Delivered', '1 charge to find', '$33.00']) expect(row).toHaveTextContent(text);
    expect(within(row).getByRole('link')).toHaveAttribute('href', `/orders/${storeOrder().uuid}`);
    expect(screen.getByRole('row', { name: /Order A-101/ })).toHaveTextContent('No charges yet');
  });

  it('asks the server for the filters in the address, and for a search once the typing stops', async () => {
    render(`/orders?view=needs_transaction&status=delivered&store=${store().uuid}`, { 'GET /store-orders': storeOrders([]) });
    expect(await screen.findByText('No orders match')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox'), 'lamp');
    await waitFor(() => expect(api.calls('GET /store-orders')).toHaveLength(2));
    expect(Object.fromEntries(api.calls('GET /store-orders')[1].query)).toMatchObject({ view: 'needs_transaction', status: 'delivered', store: store().uuid, search: 'lamp' });
    expect(api.calls('GET /store-orders').map((call) => call.query.get('search'))).toEqual([null, 'lamp']);
  });

  it('says how orders get here while there are none, and offers another try when they don’t load', async () => {
    const { unmount } = render('/orders', { 'GET /store-orders': storeOrders([]) });
    expect(await screen.findByRole('link', { name: 'Import a file' })).toHaveAttribute('href', '/orders/import');
    expect(screen.getByText('No orders yet')).toBeInTheDocument();
    unmount();
    render('/orders', { 'GET /store-orders': apiError(500, 'no', 'INTERNAL') });
    expect(await screen.findByText('Orders didn’t load')).toBeInTheDocument();
  });
});

describe('OrderPage', () => {
  const page = (order: StoreOrder, routes: Api = {}) => render(`/orders/${order.uuid}`, { 'GET /store-orders/:uuid': order, ...routes });
  /** The order as the server has it: `first`, then `after` once a charge changed. */
  const changing = (first: StoreOrder, after: StoreOrder): Api => {
    let now = first;
    return { 'GET /store-orders/:uuid': () => now, [`PATCH ${CHARGE}`]: () => (now = after) };
  };
  const linked = orderCharge({ link_method: 'rule', transaction: orderTransaction() });
  const more = () => screen.findByRole('button', { name: 'More for the charge of Mar 3, 2026' });

  it('links a charge to the transaction chosen from those that fit', async () => {
    page(storeOrder(), {
      [`GET ${CHARGE}/candidates`]: candidates([{}, { uuid: uuidFor(82, 2), merchant_name: 'OTHER SHOP', same_card: false, store_merchant: false, days_apart: 0 }]),
      ...changing(storeOrder(), storeOrder({ charges: [linked] })),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Find it' }));
    const dialog = await screen.findByRole('dialog', { name: 'Find its transaction' });
    expect(await within(dialog).findByText('Same card')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Link SHOP.EXAMPLE of Mar 4, 2026' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(bodies(`PATCH ${CHARGE}`)).toEqual([{ transaction_uuid: orderTransaction().uuid }]);
    expect((await screen.findAllByRole('link', { name: 'SHOP.EXAMPLE' }))[0]).toHaveAttribute('href', expect.stringContaining(`/transactions/${orderTransaction().uuid}`));
  });

  it('says when no transaction fits', async () => {
    page(storeOrder(), { [`GET ${CHARGE}/candidates`]: candidates([]) });
    await userEvent.click(await screen.findByRole('button', { name: 'Find it' }));
    expect(await screen.findByText('No transaction fits')).toBeInTheDocument();
  });

  it('unlinks a transaction, and marks a charge as paid elsewhere', async () => {
    page(storeOrder({ charges: [linked] }), changing(storeOrder({ charges: [linked] }), storeOrder()));
    const user = userEvent.setup();
    await user.click(await more());
    await user.click(await screen.findByRole('menuitem', { name: 'Unlink transaction' }));
    await screen.findByRole('button', { name: 'Find it' });
    await user.click(await more());
    await user.click(await screen.findByRole('menuitem', { name: 'Paid elsewhere' }));
    await waitFor(() => expect(bodies(`PATCH ${CHARGE}`)).toEqual([{ transaction_uuid: null }, { paid_elsewhere: true }]));
  });

  it('splits by items: each under its budget item, tax shared, what was chosen last time offered', async () => {
    const order = storeOrder({ items: [orderItem(1, { suggested_budget_item: { uuid: groceries.uuid, name: 'Groceries' } }), orderItem(2, { unit_price: 20 })], charges: [linked] });
    page(order, { [`POST ${CHARGE}/split`]: order });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Split by items' }));
    const dialog = await screen.findByRole('dialog', { name: 'Split by items' });
    expect(await within(dialog).findByText('Where the same product went last time.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Split' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: /^Product 2/ }));
    await user.click(await screen.findByRole('option', { name: /Household/ }));
    for (const share of ['($11.00)', '($22.00)', '($33.00)']) expect(within(dialog).getByText(share)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Split into 2 parts' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(bodies(`POST ${CHARGE}/split`)).toEqual([
      { items: [{ item_uuid: order.items[0]!.uuid, budget_item_uuid: groceries.uuid }, { item_uuid: order.items[1]!.uuid, budget_item_uuid: household.uuid }] },
    ]);
  });

  it('files the whole transaction when every item is under one budget item', async () => {
    const filed = { uuid: groceries.uuid, name: 'Groceries' };
    page(storeOrder({ items: [orderItem(1, { budget_item: filed }), orderItem(2, { budget_item: filed, unit_price: null })], charges: [linked] }));
    await userEvent.click(await screen.findByRole('button', { name: 'Split by items' }));
    expect(await screen.findByRole('button', { name: 'File transaction' })).toBeEnabled();
  });

  it('warns that a split transaction’s splits are replaced, and says so to the server', async () => {
    const order = storeOrder({
      items: [orderItem(1, { budget_item: { uuid: groceries.uuid, name: 'Groceries' } }), orderItem(2, { budget_item: { uuid: household.uuid, name: 'Household' } })],
      charges: [orderCharge({ link_method: 'person', transaction: orderTransaction({ is_split_parent: true }) })],
    });
    page(order, { [`POST ${CHARGE}/split`]: apiError(409, 'A split of it pays a bill', 'SPLIT_PAYS_BILL') });
    await userEvent.click(await screen.findByRole('button', { name: 'Split by items' }));
    expect(await screen.findByText(/Saving replaces its splits/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Split into 2 parts' }));
    expect(await screen.findByText('A split of it pays a bill')).toBeInTheDocument();
    expect(bodies(`POST ${CHARGE}/split`)).toMatchObject([{ replace: true }]);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('offers no split of a single item', async () => {
    page(storeOrder({ items: [orderItem(1)], charges: [linked] }));
    await more();
    expect(screen.queryByRole('button', { name: 'Split by items' })).not.toBeInTheDocument();
  });

  it('deletes the order once confirmed, and goes back to the list', async () => {
    page(storeOrder(), { 'DELETE /store-orders/:uuid': { success: true }, 'GET /store-orders': storeOrders([]) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(api.calls('DELETE /store-orders/:uuid')).toHaveLength(0);
    await user.click(await screen.findByRole('button', { name: 'Delete order' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Orders' })).toBeInTheDocument();
  });

  it('says an order isn’t there', async () => {
    render(`/orders/${uuidFor(85, 9)}`, { 'GET /store-orders/:uuid': apiError(404, 'Order not found', 'NOT_FOUND') });
    expect(await screen.findByRole('heading', { level: 1, name: 'Order not found' })).toBeInTheDocument();
  });
});

describe('OrdersMissingPage', () => {
  it('lists the stores’ transactions with no order, each to its page', async () => {
    render('/orders/missing', { 'GET /store-orders/missing': withoutOrder([{ budget_item: { uuid: groceries.uuid, name: 'Groceries' } }]) });
    const row = await screen.findByRole('row', { name: /SHOP\.EXAMPLE/ });
    for (const text of ['Mar 4, 2026', 'Everyday card', 'Groceries', '($33.00)']) expect(row).toHaveTextContent(text);
    expect(within(row).getByRole('link')).toHaveAttribute('href', `/transactions/${orderTransaction().uuid}?returnTo=%2Forders%2Fmissing`);
  });
});

describe('OrderStoresPage', () => {
  const card = account({ id: 5, name: 'Everyday card' });
  const routes = { 'GET /store-orders/cards': paymentCards([{}]), 'GET /accounts': accountsResponse([card]) };

  it('adds a store with its merchants, checking its link as it is typed', async () => {
    const shop = merchantLite({ id: 7, name: 'NEW SHOP' });
    render('/orders/stores', { ...routes, 'GET /merchants': [shop], 'POST /stores': { status: 201, body: store({ uuid: uuidFor(80, 2), name: 'New Shop' }) } });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add store' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a store' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'New Shop');
    await user.type(within(dialog).getByLabelText(/^Link to an order/), 'https://new.example/');
    await user.click(within(dialog).getByRole('button', { name: /^Merchants/ }));
    await user.click(await screen.findByRole('option', { name: /NEW SHOP/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Add store' }));
    expect(await within(dialog).findByText(/with \{order_number\} where the order’s number goes/)).toBeInTheDocument();
    expect(api.calls('POST /stores')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText(/^Link to an order/), '{{order_number}');
    await user.click(within(dialog).getByRole('button', { name: 'Add store' }));
    await waitFor(() => expect(bodies('POST /stores')).toEqual([{ name: 'New Shop', order_link: 'https://new.example/{order_number}', merchant_uuids: [shop.uuid] }]));
  });

  it('says which account a card is, or that it isn’t kept here', async () => {
    let cards = paymentCards([{}]);
    render('/orders/stores', {
      ...routes,
      'GET /store-orders/cards': () => cards,
      'PUT /store-orders/cards': () => (cards = paymentCards([{ kept: 'account', account: { uuid: card.uuid, name: card.name } }])),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('combobox', { name: 'Card ending 4321' }));
    await user.click(await screen.findByRole('option', { name: 'Everyday card' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Card ending 4321' })).toHaveTextContent('Everyday card'));
    await user.click(screen.getByRole('combobox', { name: 'Card ending 4321' }));
    await user.click(await screen.findByRole('option', { name: 'Not kept in Nuggets' }));
    await waitFor(() => expect(bodies('PUT /store-orders/cards')).toEqual([{ ending: '4321', kept: 'account', account_uuid: card.uuid }, { ending: '4321', kept: 'elsewhere' }]));
  });

  it('offers deleting only a store with no orders', async () => {
    const empty = store({ uuid: uuidFor(80, 3), name: 'Empty Shop', order_count: 0 });
    render('/orders/stores', { ...routes, 'GET /stores': { stores: [store(), empty] }, 'DELETE /stores/:uuid': { success: true } });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Delete Empty Shop' }));
    expect(screen.queryByRole('button', { name: 'Delete Made-up Shop' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Delete store' }));
    await waitFor(() => expect(api.calls('DELETE /stores/:uuid')[0]?.params).toEqual({ uuid: empty.uuid }));
  });
});

describe('OrdersImportPage', () => {
  const orders = Array.from({ length: 101 }, (_, n) => ({ order_number: `N-${n}`, items: [{ name: 'Lamp' }] }));
  const pick = async (content: object) => {
    await screen.findByText('Choose file');
    await userEvent.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, new File([JSON.stringify(content)], 'orders.json', { type: 'application/json' }));
  };

  it('makes the store the file names, sends every order in batches, and adds up the answers', async () => {
    const charge = orderCharge();
    const answered = (created: number, linkedNow: number) => importAnswer({ created, linked: linkedNow, orders: [{ uuid: uuidFor(85, 1), order_number: 'N-1', result: 'created', charges: [charge] }] });
    render('/orders/import', {
      'GET /stores': { stores: [] },
      'POST /stores': { status: 201, body: store({ name: 'Lamp Shop', merchants: [] }) },
      'POST /store-orders/import': (req: ApiRequest) => answered((req.body as { orders: unknown[] }).orders.length, 3),
    });
    await pick({ store: 'Lamp Shop', orders });
    await userEvent.click(await screen.findByRole('button', { name: 'Import 101 orders' }));
    expect(await screen.findByRole('link', { name: 'See the charges to find' })).toHaveAttribute('href', `/orders?view=needs_transaction&store=${store().uuid}`);
    expect(bodies('POST /stores')).toEqual([{ name: 'Lamp Shop', order_link: '', merchant_uuids: [] }]);
    expect(bodies('POST /store-orders/import').map((body) => (body as { orders: unknown[]; store_uuid: string }).orders.length)).toEqual([100, 1]);
    expect(screen.getByText('101 of 101')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Stores and cards' })).toHaveAttribute('href', '/orders/stores');
  });

  it('stops where the server refuses, saying what was saved, and lets the file be sent again', async () => {
    let sent = 0;
    render('/orders/import', { 'POST /store-orders/import': () => (++sent === 2 ? apiError(400, 'Nobody is named Pat', 'UNKNOWN_PERSON') : importAnswer({ created: 100 })) });
    await pick({ store: 'made-up shop', orders });
    await userEvent.click(await screen.findByRole('button', { name: 'Import 101 orders' }));
    expect(await screen.findByText(/Nobody is named Pat/)).toBeInTheDocument();
    expect(screen.getByText('100 of 101')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import 101 orders' })).toBeEnabled();
  });

  it('sends nothing of a file it can’t read', async () => {
    render('/orders/import');
    await pick({ store: 'Lamp Shop', orders: [{ order_date: '2026-03-01' }] });
    expect(await screen.findByText('This file can’t be brought in')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Import/ })).not.toBeInTheDocument();
  });
});
