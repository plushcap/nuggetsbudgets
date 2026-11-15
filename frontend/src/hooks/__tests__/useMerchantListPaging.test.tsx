import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { MERCHANT_SEARCH_DEBOUNCE_MS, useMerchantListPaging } from '../useMerchantListPaging';

function setup(route: string) {
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>;
  return renderHook(() => ({ paging: useMerchantListPaging(), location: useLocation(), navigate: useNavigate() }), { wrapper }).result;
}

describe('useMerchantListPaging', () => {
  afterEach(() => vi.useRealTimers());

  it("starts on the URL's page, and keeps the page in the URL", () => {
    const result = setup('/settings/merchants?page=3');
    expect(result.current.paging.currentPage).toBe(3);
    act(() => result.current.paging.setCurrentPage(4));
    expect(result.current.location.search).toBe('?page=4');
    act(() => result.current.paging.setCurrentPage(2));
    expect(result.current.location.search).toBe('?page=2');
  });

  // It compared window.location.search, which isn't the router's location (in a memory
  // router it is always empty), so going back to page 1 left ?page=3 in the URL.
  it("takes the page out of the router's URL on page 1", () => {
    const result = setup('/settings/merchants?page=3');
    act(() => result.current.paging.setCurrentPage(1));
    expect(result.current.location.search).toBe('');
  });

  it('asks for a search once the typing settles, keeps it in the URL, and goes back to page 1 then', () => {
    vi.useFakeTimers();
    const result = setup('/settings/merchants?page=3');
    act(() => result.current.paging.setSearchTerm('ac'));
    act(() => vi.advanceTimersByTime(MERCHANT_SEARCH_DEBOUNCE_MS - 1));
    expect(result.current.paging).toMatchObject({ searchTerm: 'ac', debouncedSearchTerm: '', currentPage: 3 });

    act(() => result.current.paging.setSearchTerm('acm'));
    act(() => vi.advanceTimersByTime(MERCHANT_SEARCH_DEBOUNCE_MS));
    expect(result.current.paging).toMatchObject({ debouncedSearchTerm: 'acm', currentPage: 1 });
    expect(result.current.location.search).toBe('?q=acm');

    // Emptied: no search, and no `q`.
    act(() => result.current.paging.setSearchTerm(''));
    act(() => vi.advanceTimersByTime(MERCHANT_SEARCH_DEBOUNCE_MS));
    expect(result.current.paging.debouncedSearchTerm).toBe('');
    expect(result.current.location.search).toBe('');
  });

  it("starts from the URL's search, and keeps the order and the view when it changes", () => {
    vi.useFakeTimers();
    const result = setup('/settings/merchants?q=50%25+off&sort=used&show=no-rules&page=2');
    expect(result.current.paging).toMatchObject({ searchTerm: '50% off', debouncedSearchTerm: '50% off', currentPage: 2 });
    // Nothing typed: nothing asked, and the page stays.
    act(() => vi.advanceTimersByTime(MERCHANT_SEARCH_DEBOUNCE_MS * 2));
    expect(result.current.paging.currentPage).toBe(2);

    act(() => result.current.paging.setSearchTerm('50%'));
    act(() => vi.advanceTimersByTime(MERCHANT_SEARCH_DEBOUNCE_MS));
    expect(result.current.location.search).toBe('?q=50%25&sort=used&show=no-rules');
  });

  it('reads spaces alone as no search, and leaves them in the box', () => {
    vi.useFakeTimers();
    const result = setup('/settings/merchants?page=2');
    act(() => result.current.paging.setSearchTerm('  '));
    act(() => vi.advanceTimersByTime(MERCHANT_SEARCH_DEBOUNCE_MS * 2));
    expect(result.current.paging).toMatchObject({ searchTerm: '  ', debouncedSearchTerm: '', currentPage: 2 });
    expect(result.current.location.search).toBe('?page=2');
  });

  it('shows the search of a link followed while the list is open', () => {
    vi.useFakeTimers();
    const result = setup('/settings/merchants?q=acme');
    act(() => { void result.current.navigate('/settings/merchants?q=bolt&page=2'); });
    expect(result.current.paging).toMatchObject({ searchTerm: 'bolt', debouncedSearchTerm: 'bolt', currentPage: 2 });
    act(() => { void result.current.navigate('/settings/merchants'); });
    expect(result.current.paging).toMatchObject({ searchTerm: '', debouncedSearchTerm: '' });
    // The box followed the link; it doesn't write the old search back.
    act(() => vi.advanceTimersByTime(MERCHANT_SEARCH_DEBOUNCE_MS * 2));
    expect(result.current.location.search).toBe('');
  });

  // The page was kept in state, seeded from the URL once, so a link to the list (or to
  // another page of it) while it was open was put back to the page in state.
  it.each([
    ['/settings/merchants', 1, ''],
    ['/settings/merchants?page=2', 2, '?page=2'],
  ])('follows a link to %j while on page 3', (to, page, search) => {
    const result = setup('/settings/merchants?page=3');
    act(() => { void result.current.navigate(to); });
    expect(result.current.paging.currentPage).toBe(page);
    expect(result.current.location.search).toBe(search);
  });

  it("reads the order and the cleanup view from the URL, and leaves the defaults out of it", () => {
    const result = setup('/settings/merchants?sort=used&show=no-rules&page=3');
    expect(result.current.paging).toMatchObject({ sort: 'used', show: 'no-rules', currentPage: 3 });
    // A new order or view starts from its first page.
    act(() => result.current.paging.setShow('no-logo'));
    expect(result.current.location.search).toBe('?sort=used&show=no-logo');
    act(() => result.current.paging.setCurrentPage(2));
    act(() => result.current.paging.setSort('newest'));
    expect(result.current.location.search).toBe('?sort=newest&show=no-logo');
    act(() => result.current.paging.setSort('name'));
    act(() => result.current.paging.setShow('all'));
    expect(result.current.location.search).toBe('');
    expect(result.current.paging).toMatchObject({ sort: 'name', show: 'all', currentPage: 1 });
  });

  it.each(['?sort=price', '?show=everything', '?sort=&show='])('reads %j as every merchant by name', (search) => {
    const result = setup(`/settings/merchants${search}`);
    expect(result.current.paging).toMatchObject({ sort: 'name', show: 'all' });
  });

  it('clears the search, the order, the view and the page at once', () => {
    vi.useFakeTimers();
    const result = setup('/settings/merchants?sort=used&show=no-rules&page=2');
    act(() => result.current.paging.setSearchTerm('ac'));
    act(() => vi.advanceTimersByTime(MERCHANT_SEARCH_DEBOUNCE_MS));
    expect(result.current.paging.debouncedSearchTerm).toBe('ac');
    expect(result.current.location.search).toBe('?sort=used&show=no-rules&q=ac');
    act(() => result.current.paging.clear());
    expect(result.current.paging).toMatchObject({ searchTerm: '', debouncedSearchTerm: '', sort: 'name', show: 'all', currentPage: 1 });
    expect(result.current.location.search).toBe('');
  });

  it.each(['?page=abc', '?page=0', '?page=-2', '?page=1.5'])('reads %j as page 1', (search) => {
    const result = setup(`/settings/merchants${search}`);
    expect(result.current.paging.currentPage).toBe(1);
  });
});
