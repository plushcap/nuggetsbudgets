import { createContext, useContext } from 'react';

/**
 * The transaction the keyboard is on, by uuid, for a page that steps through its list with
 * keys (Tasks: J and K). Null, the default, on a page that doesn't: its rows mark nothing.
 */
const CurrentRowContext = createContext<string | null>(null);

/** Wraps a transaction table whose page moves through the rows with the keyboard. */
export const CurrentRowProvider = CurrentRowContext.Provider;

/** The attribute the keyboard's row carries; the page finds the row by it. */
export const CURRENT_ROW_ATTRIBUTE = 'data-current-row';

/** What marks the keyboard's row for the eye: the accent's tint, and a bar of the accent at its start. */
export const CURRENT_ROW_MARK = 'data-[current-row]:bg-[var(--accent-3)]! data-[current-row]:shadow-[inset_3px_0_0_var(--accent-9)]';

/** A row's attributes when the keyboard is on it (`aria-current` says so to a screen reader), else none. */
export const useCurrentRowProps = (uuid: string): { [CURRENT_ROW_ATTRIBUTE]?: ''; 'aria-current'?: 'true' } =>
  useContext(CurrentRowContext) === uuid ? { [CURRENT_ROW_ATTRIBUTE]: '', 'aria-current': 'true' } : {};
