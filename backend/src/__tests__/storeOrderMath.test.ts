import { describe, expect, it } from 'vitest';
import { cardEndingOf, itemPriceCents, itemsOfCharge, namesPerson, planOrderSplit, shareCents, storeCreateSchema, storeOrderLink, storeOrderStatusOf } from '@nuggets/shared';

const GROCERIES = '0190a000-0001-7000-8000-000000000001';
const CLOTHES = '0190a000-0001-7000-8000-000000000002';
const item = (id: string, price_cents: number | null, budget_item_uuid: string) => ({ name: `Item ${id}`, price_cents, budget_item_uuid });

describe('shareCents', () => {
  it('shares to the cent, whatever the sign, and always adds up', () => {
    expect(shareCents(-1000, [1, 1, 1])).toEqual([-334, -333, -333]);
    expect(shareCents(1000, [1, 1, 1])).toEqual([334, 333, 333]);
    expect(shareCents(-24738, [14500, 8195])).toEqual([-15805, -8933]);
    expect(shareCents(-1, [5, 0, 5])).toEqual([-1, 0, 0]);
    for (let cents = 1; cents < 400; cents += 7) {
      const parts = shareCents(-cents, [cents, 3, 199, 1]);
      expect(parts.reduce((sum, part) => sum + part, 0)).toBe(-cents);
    }
  });
});

describe('planOrderSplit', () => {
  it('makes a part for each budget item, tax spread by price', () => {
    const plan = planOrderSplit(-1100, [item('a', 300, GROCERIES), item('b', 500, CLOTHES), item('c', 200, GROCERIES.toUpperCase())]);
    expect(plan.problem).toBeNull();
    expect(plan.parts.map(({ budget_item_uuid, names, cents }) => [budget_item_uuid, names, cents])).toEqual([
      [GROCERIES, ['Item a', 'Item c'], -550],
      [CLOTHES, ['Item b'], -550],
    ]);
  });
  it('gives one budget item the whole charge without needing a price', () => {
    expect(planOrderSplit(-999, [item('a', null, GROCERIES), item('b', 100, GROCERIES)]).parts).toMatchObject([{ cents: -999, names: ['Item a', 'Item b'] }]);
  });
  it('says why it can’t split: no price, a share of nothing, no item', () => {
    expect(planOrderSplit(-999, [item('a', null, GROCERIES), item('b', 100, CLOTHES)]).problem).toBe('unpriced');
    expect(planOrderSplit(-999, [item('a', 0, GROCERIES), item('b', 100, CLOTHES)]).problem).toBe('nothing');
    expect(planOrderSplit(-999, [item('a', 0, GROCERIES), item('b', 0, CLOTHES)]).problem).toBe('nothing');
    expect(planOrderSplit(-999, []).problem).toBe('nothing');
  });
});

describe('the items a charge paid for', () => {
  const items = [
    { quantity: 2, unit_price: 4.35, line_total: null },
    { quantity: 1, unit_price: 9, line_total: 8.5 },
    { quantity: 1, unit_price: null, line_total: null },
  ];
  it('prices an item by its line, else its price times how many', () => {
    expect(items.map(itemPriceCents)).toEqual([870, 850, null]);
  });
  it('are the one of its price on an order charged more than once, else every item', () => {
    expect(itemsOfCharge({ amount: -8.5 }, items, 2)).toEqual([items[1]]);
    expect(itemsOfCharge({ amount: -8.5 }, items, 1)).toEqual(items);
    expect(itemsOfCharge({ amount: -30 }, items, 2)).toEqual(items);
  });
});

describe('reading what a store writes', () => {
  it.each([
    ['Delivered December 3', 'delivered'],
    ['Out for delivery', 'placed'],
    ['Estimated delivery June 25', 'placed'],
    ['Delivering tomorrow', 'placed'],
    ['Not yet delivered', 'placed'],
    ['Partially shipped', 'placed'],
    ['Partially cancelled', 'placed'],
    ['Not cancelled', 'placed'],
    ['Has not been delivered', 'placed'],
    ['Delivered, may be returned until April 1', 'delivered'],
    ['Refund issued', 'refunded'],
    ['Refunds issued', 'refunded'],
    ['Hasn’t been delivered', 'placed'],
    ['Delivered. Eligible for refund', 'delivered'],
    ['Delivery complete', 'delivered'],
    ['Order cancellation confirmed', 'cancelled'],
    ['Cancellation requested', 'placed'],
    ['Undeliverable', 'placed'],
    ['Cancelled', 'cancelled'],
    ['Return complete, refunded', 'refunded'],
    ['Partially refunded', 'delivered'],
    [null, 'placed'],
  ])('%s is %s', (words, status) => {
    expect(storeOrderStatusOf(words)).toBe(status);
  });
  it.each([
    ['Visa ****1234', '1234'],
    ['Mastercard (ending in 1234)', '1234'],
    ['1234', '1234'],
    ['Gift card', null],
    ['Card 12345', null],
    ['Visa ending in 1234 exp 12/2030', null],
    ['Visa ****1234 exp 2030', null],
    ['Visa/1234', '1234'],
    [null, null],
  ])('the card of %s is %s', (method, ending) => {
    expect(cardEndingOf(method)).toBe(ending);
  });
  it('knows a person by name, first name or uuid', () => {
    const alex = { uuid: GROCERIES, name: 'Alex Example' };
    expect(['alex example', 'Alex', GROCERIES.toUpperCase(), 'Example', CLOTHES].map((text) => namesPerson(text, alex))).toEqual(['exact', 'first', 'exact', null, null]);
  });
});

describe('a store’s link to an order', () => {
  it('encodes the number', () => {
    expect(storeOrderLink('https://store.example/o?id={order_number}', 'A 1&b=$&')).toBe('https://store.example/o?id=A%201%26b%3D%24%26');
    expect(storeOrderLink(null, '1')).toBeNull();
  });
  it('is a web address with the number’s place in it', () => {
    const link = (order_link: string) => storeCreateSchema.safeParse({ name: 'Store', order_link }).success;
    expect(['https://store.example/{order_number}', ''].map(link)).toEqual([true, true]);
    expect(['https://store.example/', 'javascript:alert({order_number})', 'store.example/{order_number}'].map(link)).toEqual([false, false, false]);
  });
});
