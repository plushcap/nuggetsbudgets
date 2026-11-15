import { describe, it, expect, beforeEach } from 'vitest';
import {
  TRANSACTION_LIST_CONTEXT_KEY,
  forgetTransactionList,
  listAddress,
  rememberTransactionList,
  returnToPageOf,
  transactionListContextFor,
  transactionListFor,
} from '../transactionListContext';

describe('the list a transaction was opened from', () => {
  beforeEach(() => sessionStorage.clear());

  it('answers the filters recorded at the address returnTo leads to', () => {
    rememberTransactionList('/transactions?reviewStatus=needs+review&search=rent&page=3', { review_status: 'needs review', search: 'rent' });
    expect(transactionListFor('/transactions?reviewStatus=needs+review&search=rent&page=3')).toEqual({ review_status: 'needs review', search: 'rent' });
    // The same address written another way: the parameters' order, a space's spelling, a fragment.
    expect(transactionListFor('/transactions?page=3&search=rent&reviewStatus=needs%20review#top')).toEqual({ review_status: 'needs review', search: 'rent' });
  });

  it('answers none for another path, other filters, another page of the list, or no returnTo', () => {
    rememberTransactionList('/transactions?search=rent', { search: 'rent' });
    expect(transactionListFor('/transactions?search=rent')).toEqual({ search: 'rent' });
    expect(transactionListFor('/tasks?search=rent')).toBeNull();
    expect(transactionListFor('/transactions')).toBeNull();
    expect(transactionListFor('/transactions?search=rental')).toBeNull();
    expect(transactionListFor('/transactions?search=rent&page=2')).toBeNull();
    expect(transactionListFor('/transactions/abc?search=rent')).toBeNull();
    expect(transactionListFor(null)).toBeNull();
    expect(transactionListFor('')).toBeNull();
  });

  it('keeps one list: the latest page to record one', () => {
    rememberTransactionList('/transactions?search=rent', { search: 'rent' });
    rememberTransactionList('/merchants/abc', { merchant_uuid: 'abc' });
    expect(transactionListFor('/transactions?search=rent')).toBeNull();
    expect(transactionListFor('/merchants/abc')).toEqual({ merchant_uuid: 'abc' });
  });

  it('forgets the list of a page that shows another kind of list now, and only that page’s', () => {
    rememberTransactionList('/accounts/abc?page=2', { account_uuid: 'abc' });
    forgetTransactionList('/accounts/other');
    forgetTransactionList('/accounts');
    expect(transactionListFor('/accounts/abc?page=2')).toEqual({ account_uuid: 'abc' });
    forgetTransactionList('/accounts/abc');
    expect(transactionListFor('/accounts/abc?page=2')).toBeNull();
    // Nothing stored is nothing to forget.
    forgetTransactionList('/accounts/abc');
  });

  it('never passes on a page or a size, and reads anything but text filters as no list', () => {
    sessionStorage.setItem(TRANSACTION_LIST_CONTEXT_KEY, JSON.stringify({ address: '/tasks', params: { page: '4', limit: '50', type: 'expense' } }));
    expect(transactionListFor('/tasks')).toEqual({ type: 'expense' });
    for (const stored of ['{', '7', 'null', '[]', JSON.stringify({ address: '/tasks' }), JSON.stringify({ address: '/tasks', params: { account_id: 3 } }), JSON.stringify({ address: '/tasks', params: null }), JSON.stringify({ address: 7, params: {} })]) {
      sessionStorage.setItem(TRANSACTION_LIST_CONTEXT_KEY, stored);
      expect(transactionListFor('/tasks')).toBeNull();
      forgetTransactionList('/tasks');
    }
  });

  it('compares addresses by their parameters, in any order and spelling', () => {
    expect(listAddress('/a?b=2&a=1')).toBe('/a?a=1&b=2');
    expect(listAddress('/a?q=x%20y')).toBe(listAddress('/a?q=x+y'));
    expect(listAddress('/a?')).toBe('/a');
    expect(listAddress('/a#frag')).toBe('/a');
    expect(listAddress('/a?b=1#frag')).toBe('/a?b=1');
  });

  it('keeps a tag list’s tag and a page size beside the filters, and reads bad ones as none', () => {
    const tag = '0190a000-0000-7000-8000-0000000000f0';
    rememberTransactionList(`/tags/${tag}`, {}, { tagUuid: tag });
    expect(transactionListContextFor(`/tags/${tag}`)).toEqual({ params: {}, tagUuid: tag, pageSize: null });
    rememberTransactionList('/tasks', { review_status: 'needs review' }, { pageSize: 25 });
    expect(transactionListContextFor('/tasks')).toEqual({ params: { review_status: 'needs review' }, tagUuid: null, pageSize: 25 });
    // A tag that isn't a uuid is no list; a page size that isn't a count is none.
    sessionStorage.setItem(TRANSACTION_LIST_CONTEXT_KEY, JSON.stringify({ address: '/tags/x', params: {}, tagUuid: '../../admin' }));
    expect(transactionListContextFor('/tags/x')).toBeNull();
    for (const pageSize of [0, -5, 2.5, '50', null]) {
      sessionStorage.setItem(TRANSACTION_LIST_CONTEXT_KEY, JSON.stringify({ address: '/tasks', params: {}, pageSize }));
      expect(transactionListContextFor('/tasks')?.pageSize).toBeNull();
    }
  });

  it('leads Back to the page that holds the row, keeping the rest of the address', () => {
    expect(returnToPageOf('/transactions?search=rent&page=2', 50, 99)).toBe('/transactions?search=rent&page=2');
    expect(returnToPageOf('/transactions?search=rent&page=2', 50, 100)).toBe('/transactions?search=rent&page=3');
    expect(returnToPageOf('/transactions?search=rent&page=2', 50, 0)).toBe('/transactions?search=rent');
    expect(returnToPageOf('/transactions?page=2', 50, 3)).toBe('/transactions');
    expect(returnToPageOf('/transactions', 50, 3)).toBe('/transactions');
    expect(returnToPageOf('/transactions', 25, 30)).toBe('/transactions?page=2');
    expect(returnToPageOf('/tasks?reviewStatus=needs+review#top', 10, 10)).toBe('/tasks?reviewStatus=needs+review&page=2');
    // No page size (a list without its page in its address), or no position yet: as it was.
    expect(returnToPageOf('/merchants/abc', null, 500)).toBe('/merchants/abc');
    expect(returnToPageOf('/transactions?page=4', 50, undefined)).toBe('/transactions?page=4');
  });
});
