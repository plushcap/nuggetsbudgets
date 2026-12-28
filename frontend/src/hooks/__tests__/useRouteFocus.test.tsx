import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { useRouteFocus } from '../useRouteFocus';

const Shell = () => {
  const main = useRef<HTMLElement>(null);
  useRouteFocus(main);
  return (
    <main ref={main}>
      <Routes>
        <Route path="/" element={<><h1>Home</h1><Link to="/help#guide">Guide</Link><Link to="/help#gone">Gone</Link></>} />
        <Route path="/help" element={<><h1>Help</h1><section id="guide" aria-label="The guide" /></>} />
      </Routes>
    </main>
  );
};

const follow = async (name: string) => {
  window.history.replaceState(null, '', '/');
  render(<BrowserRouter><Shell /></BrowserRouter>);
  await userEvent.click(screen.getByRole('link', { name }));
};

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('useRouteFocus, for a link that names a section', () => {
  it('focuses the section without scrolling back to the heading', async () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    await follow('Guide');
    await waitFor(() => expect(screen.getByRole('region', { name: 'The guide' })).toHaveFocus());
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    expect(document.title).toBe('Help – Nuggets');
  });

  it('focuses the heading when the page has no such section', async () => {
    await follow('Gone');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Help' })).toHaveFocus());
  });
});
