import React, { useState } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import RadixDatePicker, { INVALID_TYPED_DATE } from '../RadixDatePicker';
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

/**
 * A date can be typed as well as picked: ISO 'YYYY-MM-DD', or the numbers in the order the
 * person's locale writes them, read when the field loses the focus or on Enter.
 */
describe('RadixDatePicker: a typed date', () => {
  pinTimeZone('America/Los_Angeles', '2026-11-17T19:00:00Z');

  /** Run `Intl.DateTimeFormat(undefined, …)`, the browser's own locale, as `locale`. */
  const useLocale = (locale: string) => {
    const Real = Intl.DateTimeFormat;
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      return new Real(locales ?? locale, options);
    } as unknown as typeof Intl.DateTimeFormat);
  };
  afterEach(() => vi.restoreAllMocks());

  const renderTyped = (props: Partial<React.ComponentProps<typeof RadixDatePicker>> = {}) => {
    const onChange = vi.fn();
    render(
      <Theme>
        <span id="birth-label">Birth date</span>
        <RadixDatePicker id="birth" aria-labelledby="birth-label" aria-describedby="birth-hint" onChange={onChange} {...props} />
        <span id="birth-hint">The day they were born</span>
        <button type="button">Elsewhere</button>
      </Theme>,
    );
    return { onChange, input: screen.getByRole('textbox', { name: 'Birth date' }) };
  };

  it.each([
    ['en-US', '2/13/1975'],
    ['en-US', '02/13/1975'],
    ['en-US', '2-13-1975'],
    ['en-US', '2 13 1975'],
    ['en-GB', '13/02/1975'],
    ['en-GB', '13.2.1975'],
    ['de-DE', '13.02.1975'],
    ['en-US', '1975-02-13'],
    ['en-GB', '1975-02-13'],
    ['en-US', 'Feb 13, 1975'],
  ])('in %s reads %s as Feb 13, 1975 when the field loses the focus', async (locale, typed) => {
    useLocale(locale);
    const user = userEvent.setup();
    const { onChange, input } = renderTyped();
    await user.type(input, typed);
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('1975-02-13');
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('reads the date on Enter, without leaving the field', async () => {
    useLocale('en-US');
    const user = userEvent.setup();
    const { onChange, input } = renderTyped();
    await user.type(input, '2/13/1975{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('1975-02-13');
    expect(input).toHaveFocus();
  });

  it('is the text input a form focuses, named by its label and described by its hint', () => {
    const { input } = renderTyped({ value: '1975-02-13' });
    expect(input).toHaveAttribute('id', 'birth');
    expect(input).toHaveValue('Feb 13, 1975');
    expect(input).toHaveAccessibleDescription('The day they were born');
  });

  it('shows the date it is given from outside, formatted', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <Theme>
        <RadixDatePicker aria-label="Start" value="2026-01-05" onChange={onChange} />
      </Theme>,
    );
    expect(screen.getByRole('textbox', { name: 'Start' })).toHaveValue('Jan 5, 2026');
    rerender(
      <Theme>
        <RadixDatePicker aria-label="Start" value="2026-03-09" onChange={onChange} />
      </Theme>,
    );
    expect(screen.getByRole('textbox', { name: 'Start' })).toHaveValue('Mar 9, 2026');
  });

  it.each([
    ['an impossible day', '2/30/1975', 'There’s no such day: type a date like 2/13/1975'],
    ['words', 'next tuesday', 'Type a date like 2/13/1975'],
    ['a two-digit year', '2/13/75', 'Type the year in full, like 2/13/1975'],
  ])('refuses %s, says why and keeps the text to correct', async (_which, typed, message) => {
    useLocale('en-US');
    const user = userEvent.setup();
    const { onChange, input } = renderTyped();
    await user.type(input, typed);
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    // The form is told the field holds no date it can save.
    expect(onChange).toHaveBeenCalledExactlyOnceWith(INVALID_TYPED_DATE);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveValue(typed);
    // The field's own hint first, then the problem.
    expect(input).toHaveAccessibleDescription(`The day they were born ${message}`);

    // Corrected, the problem goes.
    onChange.mockClear();
    await user.clear(input);
    await user.type(input, '2/13/1975{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('1975-02-13');
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input).toHaveAccessibleDescription('The day they were born');
  });

  it('names the example in the locale’s own order', async () => {
    useLocale('en-GB');
    const user = userEvent.setup();
    const { input } = renderTyped();
    await user.type(input, '13/13/1975{Enter}');
    expect(input).toHaveAccessibleDescription('The day they were born There’s no such day: type a date like 13/02/1975');
  });

  it.each([
    ['after its latest day', '11/18/2026', 'Pick a date on or before Nov 17, 2026'],
    ['before its earliest day', '12/31/1905', 'Pick a date on or after Jan 1, 1906'],
  ])('refuses a date %s', async (_which, typed, message) => {
    useLocale('en-US');
    const user = userEvent.setup();
    const { onChange, input } = renderTyped({ earliest: '1906-01-01', latest: '2026-11-17' });
    await user.type(input, `${typed}{Enter}`);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(INVALID_TYPED_DATE);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(input).toHaveValue(typed);
  });

  it.each([
    ['ISO', '0001-01-01'],
    ['the locale’s order', '12/31/0099'],
    ['the shown form', 'Dec 31, 0999'],
  ])('refuses a year before 1000 in %s, with no limits set', async (_which, typed) => {
    useLocale('en-US');
    const user = userEvent.setup();
    const { onChange, input } = renderTyped();
    await user.type(input, `${typed}{Enter}`);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(INVALID_TYPED_DATE);
    expect(screen.getByText('Type the year in full, like 2/13/1975')).toBeInTheDocument();
  });

  /** A picker whose value is kept, as a form's is, and shown under it. */
  const Held: React.FC<{ initial: string; clearable?: boolean; latest?: string; onValue: (value: string) => void }> = ({ initial, clearable = false, latest, onValue }) => {
    const [value, setValue] = useState(initial);
    return (
      <Theme>
        <span id="held-label">Due</span>
        <RadixDatePicker
          id="held"
          aria-labelledby="held-label"
          value={value}
          clearable={clearable}
          {...(latest ? { latest } : {})}
          onChange={(next) => {
            setValue(next);
            onValue(next);
          }}
        />
        <output data-testid="held-value">{value}</output>
        <button type="button">Save</button>
      </Theme>
    );
  };

  it.each([
    ['an impossible date', '13/45/2026', {}],
    ['a date after its latest', '12/1/2027', { latest: '2026-12-31' }],
  ])('never leaves the date it held for the form when %s is typed over it', async (_which, typed, limits) => {
    useLocale('en-US');
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<Held initial="2026-03-01" clearable onValue={onValue} {...limits} />);
    const input = screen.getByRole('textbox', { name: 'Due' });
    await user.clear(input);
    await user.type(input, typed);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByTestId('held-value')).toHaveTextContent(INVALID_TYPED_DATE);
    expect(onValue).toHaveBeenLastCalledWith(INVALID_TYPED_DATE);
    // The text stays to correct, with its problem.
    expect(input).toHaveValue(typed);
    expect(input).toHaveAttribute('aria-invalid', 'true');

    // Corrected, the form has the day.
    await user.clear(input);
    await user.type(input, '4/2/2026{Enter}');
    expect(screen.getByTestId('held-value')).toHaveTextContent('2026-04-02');
    expect(input).toHaveValue('Apr 2, 2026');
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('puts back the date it held when a picker without clearing is emptied after a bad date', async () => {
    useLocale('en-US');
    const user = userEvent.setup();
    render(<Held initial="2026-03-01" onValue={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: 'Due' });
    await user.clear(input);
    await user.type(input, 'soon{Enter}');
    expect(screen.getByTestId('held-value')).toHaveTextContent(INVALID_TYPED_DATE);
    await user.clear(input);
    await user.tab();
    expect(screen.getByTestId('held-value')).toHaveTextContent('2026-03-01');
    expect(input).toHaveValue('Mar 1, 2026');
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('keeps the date it holds while a bad one is typed when asked to (a filter, saving nothing)', async () => {
    useLocale('en-US');
    const user = userEvent.setup();
    const { onChange, input } = renderTyped({ value: '2026-03-01', whileInvalid: 'keep' });
    await user.clear(input);
    await user.type(input, 'soon{Enter}');
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });

  it('gives back no date when an optional one is cleared', async () => {
    const user = userEvent.setup();
    const { onChange, input } = renderTyped({ value: '1975-02-13', clearable: true });
    await user.clear(input);
    await user.tab();
    expect(onChange).toHaveBeenCalledExactlyOnceWith('');
  });

  it('puts back the date a picker without clearing holds when it is cleared', async () => {
    const user = userEvent.setup();
    const { onChange, input } = renderTyped({ value: '1975-02-13' });
    await user.clear(input);
    await user.tab();
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveValue('Feb 13, 1975');
  });

  it('calls nothing when the date it shows is left as it is', async () => {
    const user = userEvent.setup();
    const { onChange, input } = renderTyped({ value: '1975-02-13' });
    await user.click(input);
    await user.tab();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('opens the calendar on the openTo month without a date', async () => {
    const user = userEvent.setup();
    const { onChange } = renderTyped({ openTo: '1986-11-17' });
    await user.click(screen.getByRole('button', { name: /^Birth date/ }));
    expect(shownMonth()).toBe('1986-11');
    await user.click(within(calendar()).getByRole('button', { name: /November 3rd, 1986/ }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('1986-11-03');
  });

  it('opens on the date it holds rather than openTo', async () => {
    const user = userEvent.setup();
    renderTyped({ openTo: '1986-11-17', value: '1975-02-13' });
    await user.click(screen.getByRole('button', { name: /^Birth date/ }));
    expect(shownMonth()).toBe('1975-02');
  });

  it('still picks a day from the calendar, which the text then shows', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(
      <Theme>
        <RadixDatePicker aria-label="Due" value="" onChange={onChange} />
      </Theme>,
    );
    await pickDate(screen.getByRole('button', { name: /^Due/ }), '2026-11-03', user);
    expect(onChange).toHaveBeenCalledExactlyOnceWith('2026-11-03');
    rerender(
      <Theme>
        <RadixDatePicker aria-label="Due" value="2026-11-03" onChange={onChange} />
      </Theme>,
    );
    expect(screen.getByRole('textbox', { name: 'Due' })).toHaveValue('Nov 3, 2026');
  });
});
