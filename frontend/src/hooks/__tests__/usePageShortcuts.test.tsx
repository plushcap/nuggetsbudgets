import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { usePageShortcuts, shortcutName, isOverlayOpen, isTypingTarget, type PageShortcuts } from '../usePageShortcuts';

/**
 * Page-level shortcuts: a key runs its handler from anywhere on the page that isn't typing,
 * and never while a field has the key, an overlay is open, or a command key is held.
 */
const Page = ({ shortcuts, enabled, children }: { shortcuts: PageShortcuts; enabled?: boolean; children?: React.ReactNode }) => {
  usePageShortcuts(shortcuts, enabled === undefined ? {} : { enabled });
  return <div>{children}</div>;
};

const j = vi.fn();
const move = vi.fn();
const enter = vi.fn();
const shortcuts = { j, 'Shift+M': move, Enter: enter };
/** Presses a key on `target`; answers whether the page took it (kept it from the browser). */
const press = (target: Element, init: KeyboardEventInit) => !fireEvent.keyDown(target, init);

beforeEach(() => {
  j.mockClear();
  move.mockClear();
  enter.mockClear();
});

describe('usePageShortcuts', () => {
  it('runs a key pressed on the page, and keeps it from the browser', () => {
    render(<Page shortcuts={shortcuts} />);
    expect(press(document.body, { key: 'j' })).toBe(true);
    expect(j).toHaveBeenCalledTimes(1);
  });

  it('reads a letter whatever its case (Caps Lock), and Shift as part of the name', () => {
    render(<Page shortcuts={shortcuts} />);
    press(document.body, { key: 'J' });
    expect(j).toHaveBeenCalledTimes(1);
    // Shift+J is another shortcut, which this page doesn't have.
    expect(press(document.body, { key: 'J', shiftKey: true })).toBe(false);
    expect(j).toHaveBeenCalledTimes(1);
    press(document.body, { key: 'M', shiftKey: true });
    expect(move).toHaveBeenCalledTimes(1);
    // A plain m isn't Shift+M.
    press(document.body, { key: 'm' });
    expect(move).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['Meta', { metaKey: true }],
    ['Alt', { altKey: true }],
  ])('leaves a key held with %s to the browser', (_name, modifier) => {
    render(<Page shortcuts={shortcuts} />);
    expect(press(document.body, { key: 'j', ...modifier })).toBe(false);
    expect(j).not.toHaveBeenCalled();
  });

  it.each([
    ['a text field', <input aria-label="field" />],
    ['a search box', <input type="search" aria-label="field" />],
    ['a text area', <textarea aria-label="field" />],
    ['a select', <select aria-label="field"><option>one</option></select>],
    ['an editable element', <div contentEditable aria-label="field" role="textbox" />],
    ['an editable element without a role', <div contentEditable="true" data-testid="field" />],
    ['a select’s button (it reads letters as a search)', <button role="combobox" aria-controls="x" aria-expanded="false" aria-label="field" />],
  ])('does nothing while the key is typed in %s', (_name, field) => {
    render(<Page shortcuts={shortcuts}>{field}</Page>);
    const target = screen.queryByLabelText('field') ?? screen.getByTestId('field');
    expect(isTypingTarget(target)).toBe(true);
    expect(press(target, { key: 'j' })).toBe(false);
    expect(press(target, { key: 'M', shiftKey: true })).toBe(false);
    expect(press(target, { key: 'Enter' })).toBe(false);
    expect(j).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
    expect(enter).not.toHaveBeenCalled();
  });

  it('does nothing for a key typed in something inside an editable element', () => {
    render(<Page shortcuts={shortcuts}><div contentEditable="true"><span data-testid="inner">text</span></div></Page>);
    press(screen.getByTestId('inner'), { key: 'j' });
    expect(j).not.toHaveBeenCalled();
  });

  it.each(['dialog', 'alertdialog', 'menu', 'listbox'])('does nothing while a %s is open, wherever the key lands', (role) => {
    const { rerender } = render(<Page shortcuts={shortcuts}><div role={role} aria-label="open"><button>Inside</button></div><button>Outside</button></Page>);
    expect(isOverlayOpen()).toBe(true);
    press(screen.getByRole('button', { name: 'Inside' }), { key: 'j' });
    press(screen.getByRole('button', { name: 'Outside' }), { key: 'j' });
    press(document.body, { key: 'j' });
    expect(j).not.toHaveBeenCalled();

    // Closed again: the page has its keys back.
    rerender(<Page shortcuts={shortcuts}><button>Outside</button></Page>);
    expect(isOverlayOpen()).toBe(false);
    press(document.body, { key: 'j' });
    expect(j).toHaveBeenCalledTimes(1);
  });

  it('leaves Enter and Space to a focused button or link, and takes a letter there', () => {
    const space = vi.fn();
    render(<Page shortcuts={{ ...shortcuts, ' ': space }}><button>Save</button><a href="/x">Open</a></Page>);
    for (const control of [screen.getByRole('button', { name: 'Save' }), screen.getByRole('link', { name: 'Open' })]) {
      expect(press(control, { key: 'Enter' })).toBe(false);
      expect(press(control, { key: ' ' })).toBe(false);
    }
    expect(enter).not.toHaveBeenCalled();
    expect(space).not.toHaveBeenCalled();
    press(screen.getByRole('button', { name: 'Save' }), { key: 'j' });
    expect(j).toHaveBeenCalledTimes(1);
    // Enter on the page itself is the page's.
    press(document.body, { key: 'Enter' });
    expect(enter).toHaveBeenCalledTimes(1);
  });

  it('leaves a key something nearer has already handled, and one of an IME composition', () => {
    render(<Page shortcuts={shortcuts}><button data-testid="own" onKeyDown={(event) => event.preventDefault()} /></Page>);
    press(screen.getByTestId('own'), { key: 'j' });
    press(document.body, { key: 'j', isComposing: true });
    expect(j).not.toHaveBeenCalled();
  });

  it('leaves every other key alone', () => {
    render(<Page shortcuts={shortcuts} />);
    expect(press(document.body, { key: 'x' })).toBe(false);
    expect(press(document.body, { key: 'Tab' })).toBe(false);
  });

  it('runs the handler of the latest render, and none once turned off or unmounted', () => {
    const later = vi.fn();
    const { rerender, unmount } = render(<Page shortcuts={shortcuts} />);
    rerender(<Page shortcuts={{ j: later }} />);
    press(document.body, { key: 'j' });
    expect(j).not.toHaveBeenCalled();
    expect(later).toHaveBeenCalledTimes(1);

    rerender(<Page shortcuts={{ j: later }} enabled={false} />);
    expect(press(document.body, { key: 'j' })).toBe(false);
    rerender(<Page shortcuts={{ j: later }} />);
    unmount();
    expect(press(document.body, { key: 'j' })).toBe(false);
    expect(later).toHaveBeenCalledTimes(1);
  });

  it('names a key as the shortcuts are written', () => {
    expect(shortcutName({ key: 'J', shiftKey: false })).toBe('j');
    expect(shortcutName({ key: 'M', shiftKey: true })).toBe('shift+m');
    expect(shortcutName({ key: 'Enter', shiftKey: false })).toBe('enter');
  });
});
