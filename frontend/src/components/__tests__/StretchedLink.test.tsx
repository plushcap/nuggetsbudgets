import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import StretchedLink, { ABOVE_STRETCHED_LINK, LINKED_CARD_HOVER, STRETCHED_OVERLAY, rowClick } from '../StretchedLink';

describe('StretchedLink', () => {
  it('is a real link whose click area covers its card, and keeps its own classes', () => {
    render(
      <MemoryRouter>
        <StretchedLink to="/accounts/abc" className="font-bold">
          Everyday checking
        </StretchedLink>
      </MemoryRouter>,
    );
    const link = screen.getByRole('link', { name: 'Everyday checking' });
    expect(link).toHaveAttribute('href', '/accounts/abc');
    expect(link).toHaveClass('after:absolute', 'after:inset-0', 'font-bold');
  });

  it('follows its address when clicked', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<StretchedLink to="/goals">Goals</StretchedLink>} />
          <Route path="/goals" element={<p>The goals page</p>} />
        </Routes>
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole('link', { name: 'Goals' }));
    expect(screen.getByText('The goals page')).toBeInTheDocument();
  });

  it('draws its focus ring around the whole card, not around its text', () => {
    expect(STRETCHED_OVERLAY).toContain('focus-visible:after:outline-2');
    expect(STRETCHED_OVERLAY).toContain('focus-visible:outline-hidden');
  });

  it('lifts a control above the overlay, and darkens a linked card\'s outline under the pointer', () => {
    expect(ABOVE_STRETCHED_LINK).toBe('relative z-[1]');
    expect(LINKED_CARD_HOVER).toMatch(/^hover:after:\[box-shadow:/);
    expect(LINKED_CARD_HOVER).toContain('var(--nb-card-hover-border');
  });
});

describe('rowClick', () => {
  const row = (go: () => void) =>
    render(
      <table>
        <tbody>
          <tr onClick={rowClick(go)}>
            <td>Plain cell</td>
            <td>
              <a href="#name">Name</a>
            </td>
            <td>
              <button type="button">Edit</button>
            </td>
            <td>
              <label>
                Pick <input type="checkbox" />
              </label>
            </td>
            <td>
              <span role="checkbox" aria-checked="false" tabIndex={0}>
                Review
              </span>
            </td>
          </tr>
        </tbody>
      </table>,
    );

  it('opens the row for a click on a plain cell', async () => {
    const go = vi.fn();
    row(go);
    await userEvent.click(screen.getByText('Plain cell'));
    expect(go).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a link', () => screen.getByRole('link', { name: 'Name' })],
    ['a button', () => screen.getByRole('button', { name: 'Edit' })],
    ['a checkbox', () => screen.getByRole('checkbox', { name: 'Pick' })],
    ['a label', () => screen.getByText('Pick')],
    ['a custom checkbox', () => screen.getByRole('checkbox', { name: 'Review' })],
  ])('leaves a click on %s to that control', async (_name, find) => {
    const go = vi.fn();
    row(go);
    await userEvent.click(find());
    expect(go).not.toHaveBeenCalled();
  });
});
