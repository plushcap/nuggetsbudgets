import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Radix's Select (the calendar's month and year lists) asks for these, which jsdom's elements don't have.
Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {} });

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The open calendar's month or year list. */
export const calendarList = (name: 'Month' | 'Year') => within(screen.getByRole('dialog')).getByRole('combobox', { name });

/** Choose from the open calendar's month or year list, as a member does: open it, click the choice. */
export async function jumpCalendar(name: 'Month' | 'Year', choice: string, user = userEvent.setup()): Promise<void> {
  await user.click(calendarList(name));
  await user.click(await screen.findByRole('option', { name: choice }));
}

/**
 * Choose `day` ('YYYY-MM-DD') in a RadixDatePicker as a member does: open the calendar from its
 * button, jump to the year and the month where they differ from the ones shown, click the day.
 * The calendar closes on the choice.
 */
export async function pickDate(trigger: HTMLElement, day: string, user = userEvent.setup()): Promise<void> {
  const [year = '', month = ''] = day.split('-');
  await user.click(trigger);
  await screen.findByRole('dialog');
  if (calendarList('Year').textContent !== year) await jumpCalendar('Year', year, user);
  const monthName = MONTHS[Number(month) - 1] ?? '';
  if (calendarList('Month').textContent !== monthName) await jumpCalendar('Month', monthName, user);
  const cell = screen.getByRole('dialog').querySelector<HTMLElement>(`[data-day="${day}"] button`);
  if (!cell) throw new Error(`The calendar shows no ${day}`);
  await user.click(cell);
  await waitFor(() => {
    if (screen.queryByRole('dialog')) throw new Error('The calendar stayed open');
  });
}
