import { describe, it, expect } from 'vitest';
import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom';
import { pageParam, useUrlParams, type UrlParamOptions } from '../useUrlParams';

function setup(route: string, defaults?: UrlParamOptions) {
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>;
  return renderHook(() => ({ url: useUrlParams(defaults), location: useLocation(), navigationType: useNavigationType() }), { wrapper }).result;
}

describe('useUrlParams', () => {
  it('reads the address and its page', () => {
    const result = setup('/list?person=p1&page=3');
    expect(result.current.url.params.get('person')).toBe('p1');
    expect(result.current.url.page).toBe(3);
  });

  it('sets the params it is given in their order, keeps the others, and removes one given null or empty', () => {
    const result = setup('/list?a=1&b=2&page=4');
    act(() => result.current.url.set({ c: '3', a: '9', page: null }));
    expect(result.current.location.search).toBe('?a=9&b=2&c=3');
    act(() => result.current.url.set({ b: '', d: '4' }));
    expect(result.current.location.search).toBe('?a=9&c=3&d=4');
    expect(result.current.url.page).toBe(1);
  });

  it('pushes a history entry unless told to replace it, by the hook or by the call', () => {
    const pushing = setup('/list');
    act(() => pushing.current.url.set({ a: '1' }));
    expect(pushing.current.navigationType).toBe('PUSH');
    act(() => pushing.current.url.set({ a: '2' }, { replace: true }));
    expect(pushing.current.navigationType).toBe('REPLACE');

    const replacing = setup('/list', { replace: true });
    act(() => replacing.current.url.set({ a: '1' }));
    expect(replacing.current.navigationType).toBe('REPLACE');
    act(() => replacing.current.url.set({ a: '2' }, { replace: false }));
    expect(replacing.current.navigationType).toBe('PUSH');
  });

  it('clears every param', () => {
    const result = setup('/list?a=1&other=x', { replace: true });
    act(() => result.current.url.clear());
    expect(result.current.location).toMatchObject({ pathname: '/list', search: '' });
    expect(result.current.navigationType).toBe('REPLACE');
  });
});

describe('pageParam', () => {
  it.each([
    [null, 1],
    ['', 1],
    ['3', 3],
    ['2abc', 2],
    ['0', 1],
    ['-4', 1],
    ['page', 1],
  ])('reads %j as page %i', (param, page) => {
    expect(pageParam(param)).toBe(page);
  });
});
