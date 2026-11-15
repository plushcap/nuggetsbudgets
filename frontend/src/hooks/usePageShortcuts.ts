import { useEffect, useRef } from 'react';

/**
 * A page's keyboard shortcuts, by key: a letter ('j'), a named key ('Enter'), or either with
 * Shift ('Shift+M'). Names are matched whatever their case, so Caps Lock changes nothing.
 */
export type PageShortcuts = Readonly<Record<string, (event: KeyboardEvent) => void>>;

interface KeyLike {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/** Where typing is typing: a field, a select, an editable element, or a control that reads keys as text. */
const TYPING =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], [role="searchbox"], [role="combobox"], [role="spinbutton"]';

/** A control with a keyboard action of its own: Enter and Space are its, not the page's. */
const INTERACTIVE = 'a[href], button, summary, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="radio"], [role="tab"], [role="treeitem"]';

/** What is open over the page while a dialog, a popover, a menu or a select's list shows. */
const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

const elementOf = (target: EventTarget | null): Element | null => (target instanceof Element ? target : null);

/** Whether a key pressed on `target` is typed text: the page's shortcuts leave it alone. */
export const isTypingTarget = (target: EventTarget | null): boolean => !!elementOf(target)?.closest(TYPING);

/** Whether `target` is a control that acts on Enter or Space itself. */
export const isInteractiveTarget = (target: EventTarget | null): boolean => !!elementOf(target)?.closest(INTERACTIVE);

/** Whether a dialog, a popover, a menu or a select's list is open: the keys are its. */
export const isOverlayOpen = (root: ParentNode = document): boolean => root.querySelector(OVERLAY) !== null;

/** Whether the key is held with Ctrl, Meta (Cmd) or Alt: the browser's and the system's shortcuts. */
export const hasCommandModifier = (event: Pick<KeyLike, 'ctrlKey' | 'metaKey' | 'altKey'>): boolean =>
  event.ctrlKey || event.metaKey || event.altKey;

/** A key event's name as the shortcuts are written: 'j', 'enter', 'shift+m'. */
export const shortcutName = (event: Pick<KeyLike, 'key' | 'shiftKey'>): string =>
  `${event.shiftKey ? 'shift+' : ''}${event.key.toLowerCase()}`;

/**
 * Page-level keyboard shortcuts that stay out of the way. A key does nothing while the person
 * is typing (a field, a select, an editable element), while a dialog, popover, menu or
 * select's list is open, with Ctrl, Meta or Alt held, during an IME composition, or when
 * something nearer the key has already handled it. Enter and Space are also left to a focused
 * button or link. A shortcut that runs keeps the key from the browser.
 *
 * `enabled: false` turns them all off (a page that is loading, a phone).
 */
export function usePageShortcuts(shortcuts: PageShortcuts, { enabled = true }: { enabled?: boolean } = {}): void {
  // The handlers of the latest render, so a shortcut never acts on an older page of rows.
  const latest = useRef(shortcuts);
  useEffect(() => {
    latest.current = shortcuts;
  });

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || hasCommandModifier(event)) return;
      const name = shortcutName(event);
      const entry = Object.entries(latest.current).find(([key]) => key.toLowerCase() === name);
      if (!entry) return;
      if (isTypingTarget(event.target) || isOverlayOpen()) return;
      if ((event.key === 'Enter' || event.key === ' ') && isInteractiveTarget(event.target)) return;
      event.preventDefault();
      entry[1](event);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
}
