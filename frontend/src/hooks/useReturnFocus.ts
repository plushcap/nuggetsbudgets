import { useMemo, useRef } from 'react';

/**
 * Focus back on the control that opened a dialog when it closes. A Radix Dialog returns focus to
 * its own `Dialog.Trigger`; one opened from state (an Edit button that sets what is edited, a
 * confirmation, an item of a menu) has none, so without this the focus falls to the page's body
 * and a keyboard user starts again from the top.
 *
 *   const focus = useReturnFocus();
 *   <Dialog.Content {...focus.contentProps}>   // or AlertDialog.Content
 *
 * The opener is the element focused when the dialog opens (its `onOpenAutoFocus` runs before the
 * focus moves in). A dialog opened from a menu item names the menu's trigger with `from(el)`
 * first, since the item itself is gone by the time the dialog closes. An opener no longer in the
 * page (its row was deleted) leaves the dialog's own default.
 */
export function useReturnFocus() {
  const opener = useRef<HTMLElement | null>(null);
  const named = useRef(false);
  return useMemo(
    () => ({
      /** The control to come back to, for a dialog opened from a menu item (the menu's trigger). */
      from: (element: HTMLElement | null) => {
        opener.current = element;
        named.current = element !== null;
      },
      contentProps: {
        onOpenAutoFocus: () => {
          if (named.current) return;
          const active = typeof document === 'undefined' ? null : document.activeElement;
          opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
        },
        onCloseAutoFocus: (event: Event) => {
          const element = opener.current;
          opener.current = null;
          named.current = false;
          if (element && element.isConnected) {
            event.preventDefault();
            element.focus();
          }
        },
      },
    }),
    [],
  );
}
