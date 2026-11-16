import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { toast } from 'react-hot-toast';
import type { Transaction } from '../services/api';
import { CURRENT_ROW_ATTRIBUTE } from '../components/transactions/currentRow';
import { closedPeriodLockWords, isLockedByClosedPeriod } from '../components/transactions/transactionRows';
import type { TransactionListPage } from './useTransactionListPage';
import { isInteractiveTarget, isOverlayOpen, isTypingTarget, usePageShortcuts } from './usePageShortcuts';

/** The keyboard's place in the list, and what it waits for. */
interface Cursor {
  /** The row the keyboard is on, or null: none until J or K is pressed. */
  uuid: string | null;
  /** Where that row was in its page: the row that takes its place when it leaves the list. */
  index: number;
  /** A page asked for with J or K: the row to land on once another page of rows is shown, and the rows shown when it was asked. */
  edge: { at: 'first' | 'last'; from: readonly Transaction[] } | null;
  /** The row R just marked reviewed: the focus goes to the row that takes its place, once it has left. */
  leaving: string | null;
  /** Raised by each key that moves the cursor: the focus follows once (0: nothing to follow). */
  focusToken: number;
}

const START: Cursor = { uuid: null, index: 0, edge: null, leaving: null, focusToken: 0 };

/** The current row as the person sees it: the table's, or the phone list's in a narrow card (both are in the page; one is hidden). */
const shownCurrentRow = (container: HTMLElement | null): HTMLElement | null => {
  const rows = Array.from(container?.querySelectorAll<HTMLElement>(`[${CURRENT_ROW_ATTRIBUTE}]`) ?? []);
  return rows.find((row) => row.getClientRects().length > 0) ?? rows[0] ?? null;
};

/** The row's own link: its payee, which opens the transaction. */
const rowLink = (row: HTMLElement | null): HTMLAnchorElement | null => row?.querySelector<HTMLAnchorElement>('a[href]') ?? null;

/** Puts the focus on the current row's link and brings the row into view. */
const focusCurrentRow = (container: HTMLElement | null): void => {
  const row = shownCurrentRow(container);
  const link = rowLink(row);
  if (!row || !link) return;
  link.focus({ preventScroll: true });
  // jsdom has no scrollIntoView.
  if (typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' });
};

/**
 * The keys of a page that lists transactions to review (Tasks): J and K move a current row
 * down and up, R marks it reviewed with the review circle's own action, O (or Enter) opens it.
 *
 * - There is no current row until J or K is pressed; the first press takes the first row.
 * - J on a page's last row goes to the next page's first row, K on its first row to the
 *   previous page's last; at either end of the list they stay.
 * - The focus follows the current row, on its payee link, so Tab goes on from it and a screen
 *   reader says where the keyboard is. After R the row leaves the list and the row that takes
 *   its place (the next task) becomes current; when it was the last of the last page, the new
 *   last row; when the list is empty, `container` takes the focus.
 * - A row a closed budget period locks isn't changed: R says why, as its review circle does.
 * - A row the focus enters another way (Tab, a click on its review circle or checkbox) becomes
 *   the current row.
 * - Another view, filter or page chosen by hand starts over with no current row.
 *
 * `container` wraps the list; `toggleReviewed` is the table's quick action. Returns the
 * current row's uuid, for `CurrentRowProvider`.
 */
export function useTransactionListKeys(
  list: TransactionListPage,
  container: RefObject<HTMLElement | null>,
  toggleReviewed: (transaction: Transaction) => Promise<boolean>,
): string | null {
  const rows = list.transactions;
  const [cursor, setCursor] = useState<Cursor>(START);
  const reviewing = useRef(false);
  const focusedToken = useRef(0);
  const tokens = useRef(0);
  const nextToken = () => (tokens.current += 1);

  // Other filters or rows per page: the list is another one. Another page, unless J or K asked for it, too.
  const filtersKey = JSON.stringify([list.filters, list.pageSize]);
  const [seen, setSeen] = useState({ filtersKey, page: list.page });
  if (seen.filtersKey !== filtersKey) {
    setSeen({ filtersKey, page: list.page });
    setCursor(START);
  } else if (seen.page !== list.page) {
    setSeen({ filtersKey, page: list.page });
    if (!cursor.edge) setCursor(START);
  }

  const index = cursor.uuid === null ? -1 : rows.findIndex((row) => row.uuid === cursor.uuid);
  if (!list.loading) {
    const landing = cursor.edge && rows !== cursor.edge.from && rows.length > 0 ? rows[cursor.edge.at === 'first' ? 0 : rows.length - 1] : undefined;
    if (cursor.edge && landing) {
      // The page J or K asked for is here.
      setCursor({ ...cursor, uuid: landing.uuid, index: cursor.edge.at === 'first' ? 0 : rows.length - 1, edge: null, leaving: null });
    } else if (cursor.uuid !== null && index === -1 && !cursor.edge) {
      // The current row left the list (it was reviewed): the row now in its place, else the last.
      const next = rows[Math.min(cursor.index, rows.length - 1)];
      if (next) setCursor({ ...cursor, uuid: next.uuid, index: Math.min(cursor.index, rows.length - 1), leaving: null });
      // The page is empty: the list goes back a page (usePageInRange), and its last row is next.
      else if (list.page > 1) setCursor({ ...cursor, uuid: null, edge: { at: 'last', from: rows }, leaving: null });
      else setCursor({ ...cursor, uuid: null, leaving: null });
    } else if (index !== -1 && index !== cursor.index) {
      setCursor({ ...cursor, index });
    }
  }

  const current = index === -1 ? undefined : rows[index];
  const currentUuid = current?.uuid ?? null;

  // The focus follows the cursor once per key, when the row it moved to is shown.
  const waiting = cursor.edge !== null || (cursor.leaving !== null && cursor.leaving === currentUuid);
  const { focusToken } = cursor;
  useLayoutEffect(() => {
    if (focusToken === 0 || focusToken === focusedToken.current || waiting) return;
    focusedToken.current = focusToken;
    // Someone has moved on meanwhile (into a field, a dialog, another control on the page): the
    // focus stays theirs. A focus on something that only holds it (the heading the shell focuses
    // after a navigation, the page's <main> after a click on a blank part) is nowhere: it follows.
    const active = document.activeElement;
    const elsewhere = !!active && (isTypingTarget(active) || (!container.current?.contains(active) && isInteractiveTarget(active)));
    if (elsewhere || isOverlayOpen()) return;
    if (currentUuid !== null) focusCurrentRow(container.current);
    // Nothing left to review here: the list itself, so the keyboard isn't left on a row that is gone.
    else container.current?.focus({ preventScroll: true });
  }, [focusToken, waiting, currentUuid, container]);

  // A row the focus goes into by other means (Tab, a click on one of its controls) becomes the
  // current row, so R never acts on a row other than the one the keyboard is seen to be on.
  const rowsNow = useRef(rows);
  useEffect(() => {
    rowsNow.current = rows;
  });
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const onFocusIn = (event: FocusEvent) => {
      const row = (event.target as Element | null)?.closest('tr, [data-transaction-row]');
      const href = rowLink(row as HTMLElement | null)?.getAttribute('href') ?? '';
      const at = rowsNow.current.findIndex((candidate) => href.includes(`/transactions/${candidate.uuid}`));
      const uuid = rowsNow.current[at]?.uuid;
      if (uuid) setCursor((now) => (now.uuid === uuid || now.edge ? now : { ...now, uuid, index: at, leaving: null }));
    };
    element.addEventListener('focusin', onFocusIn);
    return () => element.removeEventListener('focusin', onFocusIn);
  }, [container]);

  const move = (delta: 1 | -1) => {
    if (list.loading || rows.length === 0 || cursor.edge) return;
    const first = rows[0];
    if (index === -1) {
      if (first) setCursor({ ...START, uuid: first.uuid, focusToken: nextToken() });
      return;
    }
    const next = rows[index + delta];
    if (next) {
      setCursor({ ...cursor, uuid: next.uuid, index: index + delta, focusToken: nextToken() });
    } else if (delta === 1 ? list.page < list.totalPages : list.page > 1) {
      list.setPage(list.page + delta);
      setCursor({ ...cursor, edge: { at: delta === 1 ? 'first' : 'last', from: rows }, focusToken: nextToken() });
    } else {
      // The end of the list: the row stays, with the focus.
      focusCurrentRow(container.current);
    }
  };

  const review = () => {
    // Still saving, or saved and not yet gone from the list: a second R waits for the next task, never the same one again.
    if (!current || reviewing.current || cursor.edge || cursor.leaving === current.uuid) return;
    if (isLockedByClosedPeriod(current)) {
      toast.error(closedPeriodLockWords(current) ?? 'This transaction’s budget period is closed');
      return;
    }
    reviewing.current = true;
    const leaving = current.uuid;
    setCursor({ ...cursor, leaving, focusToken: nextToken() });
    void toggleReviewed(current).then((saved) => {
      reviewing.current = false;
      // Refused (the reason has been shown): the row stays, and nothing waits for it to leave.
      if (!saved) setCursor((now) => (now.leaving === leaving ? { ...now, leaving: null, focusToken: 0 } : now));
    });
  };

  const open = () => {
    rowLink(shownCurrentRow(container.current))?.click();
  };

  usePageShortcuts({ j: () => move(1), k: () => move(-1), r: (event) => !event.repeat && review(), o: open, Enter: open });

  return currentUuid;
}
