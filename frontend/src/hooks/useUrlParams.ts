import { useCallback } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';

/** A change to the address's query: a value sets the param, null or '' removes it. */
export type UrlParamChanges = Readonly<Record<string, string | null>>;

export interface UrlParamOptions {
  /** Replace the history entry rather than add one (Back then leaves the page, not the change), keeping what the entry was opened with (`location.state`). */
  replace?: boolean;
}

export interface UrlParams {
  /** The address's query, as read on this render. */
  params: URLSearchParams;
  /**
   * Sets each param `changes` names, in its order, and keeps the others: a param already there
   * keeps its place, a new one goes last. Pushes a history entry unless `replace` (the hook's
   * own, else this call's) says to replace it.
   */
  set: (changes: UrlParamChanges, options?: UrlParamOptions) => void;
  /** Removes every param. */
  clear: (options?: UrlParamOptions) => void;
  /** The `page` param as a page number ({@link pageParam}). */
  page: number;
}

/** A `page` param as a page number: its leading digits, 1 when it has none or they are below 1. */
export const pageParam = (param: string | null): number => Math.max(1, Number.parseInt(param ?? '1', 10) || 1);

/**
 * The address's query, to read and to change: the filters, choices and page a list or report
 * keeps in the address. `defaults.replace` is what `set` and `clear` do when a call doesn't say.
 */
export function useUrlParams(defaults: UrlParamOptions = {}): UrlParams {
  const [params, setSearchParams] = useSearchParams();
  const { state } = useLocation();
  const replaceByDefault = defaults.replace;
  const navigation = useCallback(
    (options: UrlParamOptions | undefined) => {
      const replace = options?.replace ?? replaceByDefault;
      if (replace === undefined) return undefined;
      return replace ? { replace, state } : { replace };
    },
    [replaceByDefault, state],
  );
  const set = useCallback(
    (changes: UrlParamChanges, options?: UrlParamOptions) =>
      setSearchParams((current) => {
        const next = new URLSearchParams(current);
        for (const [name, value] of Object.entries(changes)) {
          if (value === null || value === '') next.delete(name);
          else next.set(name, value);
        }
        return next;
      }, navigation(options)),
    [setSearchParams, navigation],
  );
  const clear = useCallback((options?: UrlParamOptions) => setSearchParams(new URLSearchParams(), navigation(options)), [setSearchParams, navigation]);
  return { params, set, clear, page: pageParam(params.get('page')) };
}
