import { describe, it, expect } from 'vitest';
import type { Merchant } from '../../../services/api';
import { merchant as wireMerchant } from '../../../test/fixtures';
import { counted, merchantCounts, merchantListView, needsWholeList, pageOfList } from '../merchantListView';

/** A merchant as the API module hands it on (the fixture is the wire's own shape). */
const merchant = (overrides: Parameters<typeof wireMerchant>[0]) => wireMerchant(overrides) as Merchant;

/** In the server's order: by name. */
const merchants = [
  merchant({ id: 1, name: 'Alder Books', transaction_count: 3, rule_count: 0, created_at: '2026-01-10T00:00:00.000Z' }),
  merchant({ id: 2, name: 'Birch Cafe', transaction_count: 12, rule_count: 2, merchant_image: '/api/images/a', created_at: '2026-04-02T00:00:00.000Z' }),
  merchant({ id: 3, name: 'Cedar Fuel', transaction_count: 0, rule_count: 1, merchant_website: 'https://cedar.example', created_at: '2026-02-20T00:00:00.000Z' }),
  merchant({ id: 4, name: 'Dune Hardware', transaction_count: 12, rule_count: 0, notes: 'The Birch Street one', created_at: '2026-03-15T00:00:00.000Z' }),
];
const names = (view: Parameters<typeof merchantListView>[1]) => merchantListView(merchants, view).map((m) => m.name);
const every = { search: '', sort: 'name', show: 'all' } as const;

describe('merchantListView', () => {
  it('needs the whole list for any order but by name and any view but all', () => {
    expect(needsWholeList('name', 'all')).toBe(false);
    expect(needsWholeList('used', 'all')).toBe(true);
    expect(needsWholeList('name', 'no-rules')).toBe(true);
  });

  it('keeps the cleanup views to merchants without a logo, a rule or a transaction', () => {
    expect(names(every)).toEqual(['Alder Books', 'Birch Cafe', 'Cedar Fuel', 'Dune Hardware']);
    expect(names({ ...every, show: 'no-logo' })).toEqual(['Alder Books', 'Cedar Fuel', 'Dune Hardware']);
    expect(names({ ...every, show: 'no-rules' })).toEqual(['Alder Books', 'Dune Hardware']);
    expect(names({ ...every, show: 'no-transactions' })).toEqual(['Cedar Fuel']);
  });

  it('orders by use and by age, by name where they tie, without reordering the list it was given', () => {
    expect(names({ ...every, sort: 'used' })).toEqual(['Birch Cafe', 'Dune Hardware', 'Alder Books', 'Cedar Fuel']);
    expect(names({ ...every, sort: 'newest' })).toEqual(['Birch Cafe', 'Dune Hardware', 'Cedar Fuel', 'Alder Books']);
    expect(merchants.map((m) => m.id)).toEqual([1, 2, 3, 4]);
  });

  it('searches the name, the website and the notes, ignoring case and outer spaces', () => {
    expect(names({ ...every, search: ' BIRCH ' })).toEqual(['Birch Cafe', 'Dune Hardware']);
    expect(names({ ...every, search: 'cedar.example' })).toEqual(['Cedar Fuel']);
    expect(names({ ...every, search: 'birch', show: 'no-rules', sort: 'used' })).toEqual(['Dune Hardware']);
    expect(names({ ...every, search: 'nothing' })).toEqual([]);
  });
});

describe('pageOfList', () => {
  const items = [1, 2, 3, 4, 5];
  it('cuts a page, and counts the pages', () => {
    expect(pageOfList(items, 1, 2)).toEqual({ items: [1, 2], page: 1, totalPages: 3 });
    expect(pageOfList(items, 3, 2)).toEqual({ items: [5], page: 3, totalPages: 3 });
  });
  it('shows the last page for one past it, and nothing for an empty list', () => {
    expect(pageOfList(items, 9, 2)).toEqual({ items: [5], page: 3, totalPages: 3 });
    expect(pageOfList([], 2, 2)).toEqual({ items: [], page: 1, totalPages: 0 });
  });
});

describe('a merchant\'s counts', () => {
  it('names one and many, with thousands grouped', () => {
    expect(counted(1, 'rule')).toBe('1 rule');
    expect(counted(0, 'rule')).toBe('0 rules');
    expect(merchantCounts({ transaction_count: 1, rule_count: 3 })).toBe('1 transaction · 3 rules');
    expect(merchantCounts({})).toBe('0 transactions · 0 rules');
    expect(counted(1234, 'transaction')).toBe(`${(1234).toLocaleString()} transactions`);
  });
});
