import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import RadixDatePicker from '../RadixDatePicker';
import { pinTimeZone } from '../../test/timeZone';
import { calendarList, jumpCalendar, pickDate } from '../../test/datePicker';

/**
 * The calendar's caption is two lists, the month and the year, so a date years back is a jump
 * and a day, not a click of the arrow for every month between.
 */

// West of UTC, where a day read as a UTC instant lands on the day before.
pinTimeZone('America/Los_Angeles', '2026-10-15T19:00:00Z');

const renderPicker = (value?: string, clearable = false) => {
  const onChange = vi.fn();
  render(
    <Theme>
      <RadixDatePicker aria-label="From" onChange={onChange} clearable={clearable} {...(value ? { value } : {})} />
    </Theme>,
  );
  return { onChange, trigger: screen.getByRole('button', { name: /^From/ }) };
};
const calendar = () => screen.getByRole('dialog');
/** The days the calendar shows of the month it is on: their 'YYYY-MM-DD's. */
const shownMonth = () => calendar().querySelector('[data-day]:not([data-outside])')?.getAttribute('data-day')?.slice(0, 7);

describe('RadixDatePicker: the month and year jump', () => {
  it('reaches a day three years back with a year, a month and a day', async () => {
    const user = userEvent.setup();
    const { onChange, trigger } = renderPicker();
    await user.click(trigger);
    // It opens on today's month, named by the two lists.
    expect(calendarList('Month')).toHaveTextContent('October');
    expect(calendarList('Year')).toHaveTextContent('2026');

    await jumpCalendar('Year', '2023', user);
    expect(shownMonth()).toBe('2023-10');
    // Choosing a year or a month only moves the calendar: nothing is chosen yet.
    expect(onChange).not.toHaveBeenCalled();
    await jumpCalendar('Month', 'March', user);
    expect(shownMonth()).toBe('2023-03');
    expect(calendarList('Month')).toHaveTextContent('March');
    expect(calendarList('Year')).toHaveTextContent('2023');

    await user.click(within(calendar()).getByRole('button', { name: /March 10th, 2023/ }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('2023-03-10');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens on the month of the date it holds, with that day chosen', async () => {
    const user = userEvent.setup();
    const { trigger } = renderPicker('2023-03-10');
    await user.click(trigger);
    expect(calendarList('Month')).toHaveTextContent('March');
    expect(calendarList('Year')).toHaveTextContent('2023');
    expect(calendar().querySelector('.rdp-selected')).toHaveAttribute('data-day', '2023-03-10');
  });

  it('keeps the arrows, which move the lists with the calendar and say the month', async () => {
    const user = userEvent.setup();
    const { trigger } = renderPicker('2026-01-20');
    await user.click(trigger);
    await user.click(within(calendar()).getByRole('button', { name: /previous month/i }));
    expect(calendarList('Month')).toHaveTextContent('December');
    expect(calendarList('Year')).toHaveTextContent('2025');
    // The caption a screen reader hears when the month changes.
    expect(within(calendar()).getByRole('status')).toHaveTextContent('December 2025');
    await user.click(within(calendar()).getByRole('button', { name: /next month/i }));
    expect(within(calendar()).getByRole('status')).toHaveTextContent('January 2026');
  });

  it('lists thirty years back and ten ahead, and always the year it shows', async () => {
    const user = userEvent.setup();
    const { trigger } = renderPicker('1985-06-15');
    await user.click(trigger);
    expect(calendarList('Year')).toHaveTextContent('1985');
    await user.click(calendarList('Year'));
    const years = screen.getAllByRole('option').map((option) => option.textContent);
    expect(years[0]).toBe('1985');
    expect(years[years.length - 1]).toBe('2036');
    expect(years).toHaveLength(2036 - 1985 + 1);
    await user.keyboard('{Escape}');

    // From today, the list starts thirty years back.
    await jumpCalendar('Year', '2026', user);
    await user.click(calendarList('Year'));
    expect(screen.getAllByRole('option').map((option) => option.textContent)[0]).toBe('1996');
  });

  it('lists every year back to its earliest day and on to its latest, when it has them', async () => {
    const user = userEvent.setup();
    render(
      <Theme>
        <RadixDatePicker aria-label="Birth date" onChange={vi.fn()} earliest="1906-01-01" latest="2026-10-15" />
      </Theme>,
    );
    await user.click(screen.getByRole('button', { name: /^Birth date/ }));
    await user.click(calendarList('Year'));
    const years = screen.getAllByRole('option').map((option) => option.textContent);
    expect(years[0]).toBe('1906');
    expect(years[years.length - 1]).toBe('2026');
    await user.keyboard('{Escape}');
    // A 51-year-old's year, past the thirty-year default.
    await jumpCalendar('Year', '1975', user);
    expect(shownMonth()).toBe('1975-10');
  });

  it('is chosen through the helper the pages’ tests use', async () => {
    const { onChange, trigger } = renderPicker('2026-10-01');
    await pickDate(trigger, '2021-02-28');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('2021-02-28');
  });
});

describe('RadixDatePicker: clearing an optional date', () => {
  it('offers Clear only when asked and a date is chosen, and gives back no date', async () => {
    const user = userEvent.setup();
    const { onChange, trigger } = renderPicker('2023-03-10', true);
    await user.click(trigger);
    await user.click(within(calendar()).getByRole('button', { name: 'Clear' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['a picker that was not asked', '2023-03-10', false],
    ['one with no date yet', undefined, true],
  ] as const)('has no Clear in %s', async (_which, value, clearable) => {
    const user = userEvent.setup();
    const { trigger } = renderPicker(value, clearable);
    await user.click(trigger);
    expect(within(calendar()).queryByRole('button', { name: 'Clear' })).toBeNull();
  });
});

// East of UTC, where local midnight is still the day before in UTC: a day written from a UTC
// instant would come back a day early.
describe('RadixDatePicker east of UTC', () => {
  pinTimeZone('Pacific/Kiritimati', '2026-10-15T19:00:00Z');

  it('gives back the day that was clicked', async () => {
    const { onChange, trigger } = renderPicker();
    await pickDate(trigger, '2023-03-10');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('2023-03-10');
  });

  it('jumps to a year before 100 as that year, not the 1900s', async () => {
    const user = userEvent.setup();
    const { trigger } = renderPicker('0045-03-31');
    await user.click(trigger);
    await jumpCalendar('Year', '50', user);
    expect(calendarList('Year')).toHaveTextContent(/^50$/);
    expect(shownMonth()).toBe('0050-03');
  });
});
