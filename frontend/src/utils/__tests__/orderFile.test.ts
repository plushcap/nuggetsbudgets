import { describe, expect, it } from 'vitest';
import { STORE_ORDERS_IMPORT_MAX } from '@nuggets/shared';
import { orderBatches, readOrderFile } from '../orderFile';

const order = (order_number: string, more: object = {}) => ({ order_number, items: [{ name: 'Lamp' }], charges: [{ charge_date: '2026-03-01', amount: -5 }], ...more });
const read = (content: unknown) => readOrderFile(typeof content === 'string' ? content : JSON.stringify(content));

describe('readOrderFile', () => {
  it('reads the store and its orders, and counts what they hold', () => {
    expect(read({ store: ' Made-up Shop ', order_link: 'https://shop.example/{order_number}', orders: [order('1'), order('2', { items: [] })] }).file).toMatchObject({
      store: 'Made-up Shop', orderLink: 'https://shop.example/{order_number}', items: 1, charges: 2,
    });
  });
  it('reads a list of orders alone', () => {
    expect(read([order('1')]).file).toMatchObject({ store: null, orderLink: null, items: 1 });
  });
  it('refuses the whole file, saying which order and field the server would refuse', () => {
    const { file, problems } = read({ orders: [order('1'), order('2', { charges: [{ charge_date: '2026-13-01', amount: -5 }] }), order('1')] });
    expect(file).toBeNull();
    expect(problems).toHaveLength(2);
    expect(problems?.[0]).toMatch(/2.*charges\.0\.charge_date/);
    expect(problems?.[1]).toMatch(/1.*twice/);
  });
  it('refuses a store it couldn’t make, and a null character; sends only the fields the server knows', () => {
    expect(read({ store: 'x'.repeat(101), orders: [order('1')] }).problems).toHaveLength(1);
    expect(read({ store: 'Shop', order_link: 'https://shop.example/', orders: [order('1')] }).problems).toHaveLength(1);
    expect(read([order('1', { items: [{ name: 'La\u0000mp' }] })]).problems?.[0]).toMatch(/Order 1/);
    expect(read([order('1', { items: [{ name: 'A \\u0000 lamp' }] })]).problems).toBeNull();
    expect(read({ store: 'Sh\u0000op', orders: [order('1')] }).problems).toHaveLength(1);
    expect(read([order('1', { raw_page: 'x' })]).file?.orders[0]).toEqual(order('1'));
  });
  it('shows a few of many problems, and how many more there are', () => {
    const { problems } = read(Array.from({ length: 9 }, () => ({})));
    expect(problems).toHaveLength(6);
    expect(problems?.[5]).toBe('…and 4 more.');
  });
  it.each(['not json', '{}', '[]', '{"orders": 3}', 'null'])('refuses %s', (text) => {
    expect(read(text).problems).toHaveLength(1);
  });
});

describe('orderBatches', () => {
  it('sends at most what one import takes, in order, none left out', () => {
    const orders = Array.from({ length: STORE_ORDERS_IMPORT_MAX * 2 + 1 }, (_, n) => n);
    const batches = orderBatches(orders);
    expect(batches.map((batch) => batch.length)).toEqual([STORE_ORDERS_IMPORT_MAX, STORE_ORDERS_IMPORT_MAX, 1]);
    expect(batches.flat()).toEqual(orders);
  });
  it('starts a new batch before one request gets too long', () => {
    expect(orderBatches(['x'.repeat(300_000), 'y'.repeat(300_000), 'z']).map((batch) => batch.length)).toEqual([1, 2]);
    // Three bytes each.
    expect(orderBatches(['灯'.repeat(100_000), '灯'.repeat(100_000)])).toHaveLength(2);
  });
});
