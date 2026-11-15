import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import MonthlySuggestion, { fallsShort } from '../MonthlySuggestion';
import { monthlyToTarget } from '../../utils/envelopeSavings';

const TODAY = '2026-10-25';
// 600.00 left over the 6 months to April: 100.00 a month.
const needed = monthlyToTarget(1000, 400, '2027-04-30', TODAY);
const past = monthlyToTarget(1000, 400, '2026-10-01', TODAY);
const funded = monthlyToTarget(1000, 1000, '2027-04-30', TODAY);
const noDate = monthlyToTarget(1000, 400, null, TODAY);
const noTarget = monthlyToTarget(0, 0, '2027-04-30', TODAY);

const show = (props: React.ComponentProps<typeof MonthlySuggestion>) =>
  render(
    <Theme>
      <p data-testid="line">
        <MonthlySuggestion {...props} />
      </p>
    </Theme>,
  );
const line = () => screen.getByTestId('line').textContent;

describe('MonthlySuggestion in a form', () => {
  it('says the monthly amount that gets there, and puts it in the box when asked', async () => {
    const onUse = vi.fn();
    show({ plan: needed, monthly: 50, onUse, fallback: 'Optional.' });
    expect(line()).toBe('$100.00 a month gets there by Apr 30, 2027. Use it');
    await userEvent.click(screen.getByRole('button', { name: 'Use it' }));
    expect(onUse).toHaveBeenCalledWith(100);
  });

  it('offers it with no amount entered, or one it cannot read', () => {
    for (const monthly of [undefined, null, 0, NaN]) {
      const { unmount } = show({ plan: needed, monthly, onUse: () => {} });
      expect(screen.getByRole('button', { name: 'Use it' })).toBeInTheDocument();
      unmount();
    }
  });

  it('still says it, without the offer, once the amount entered gets there', () => {
    for (const monthly of [100, 250]) {
      const { unmount } = show({ plan: needed, monthly, onUse: () => {}, fallback: 'Optional.' });
      expect(line()).toBe('$100.00 a month gets there by Apr 30, 2027.');
      expect(screen.queryByRole('button')).toBeNull();
      unmount();
    }
  });

  it('says a date that has passed needs moving', () => {
    show({ plan: past, monthly: 50, onUse: () => {}, fallback: 'Optional.' });
    expect(line()).toBe('That date has passed. Pick a later one to see what it takes each month.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the field\'s own hint while there is nothing to suggest', () => {
    for (const plan of [funded, noDate, noTarget]) {
      const { unmount } = show({ plan, monthly: 50, onUse: () => {}, fallback: 'Optional.' });
      expect(line()).toBe('Optional.');
      unmount();
    }
  });
});

describe('MonthlySuggestion as a summary', () => {
  it('says what is left, the months, and by how much the plan falls short', () => {
    show({ plan: needed, monthly: 50, detail: 'summary' });
    expect(line()).toBe('$100.00 a month gets there by Apr 30, 2027: $600.00 left over 6 months. The planned $50.00 a month is $50.00 short.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says a plan that gets there covers it', () => {
    show({ plan: needed, monthly: 100, detail: 'summary' });
    expect(line()).toBe('$100.00 a month gets there by Apr 30, 2027: $600.00 left over 6 months. The planned $100.00 a month covers it.');
  });

  it('says no contribution is planned', () => {
    show({ plan: needed, monthly: 0, detail: 'summary' });
    expect(line()).toBe('$100.00 a month gets there by Apr 30, 2027: $600.00 left over 6 months. No monthly contribution is planned.');
  });

  it('counts one month in the singular', () => {
    show({ plan: monthlyToTarget(1000, 400, '2026-11-30', TODAY), monthly: 600, detail: 'summary' });
    expect(line()).toBe('$600.00 a month gets there by Nov 30, 2026: $600.00 left over 1 month. The planned $600.00 a month covers it.');
  });

  it('says a date that has passed, and what is still left', () => {
    show({ plan: past, monthly: 50, detail: 'summary' });
    expect(line()).toBe('The target date, Oct 1, 2026, has passed with $600.00 left to save. Move the date to see what it takes each month.');
  });

  it('says a saved target needs nothing more', () => {
    show({ plan: funded, monthly: 50, detail: 'summary' });
    expect(line()).toBe('The target is saved: nothing more is needed each month.');
  });

  it('asks for a date, or a target, when there is none', () => {
    const first = show({ plan: noDate, detail: 'summary' });
    expect(line()).toBe('$600.00 is left to save. Set a target date to see what it takes each month.');
    first.unmount();
    show({ plan: noTarget, detail: 'summary' });
    expect(line()).toBe('Set a target amount to see what it takes each month.');
  });
});

describe('fallsShort', () => {
  it('compares by the cents, and only where a monthly amount is needed', () => {
    expect(fallsShort(needed, 99.99)).toBe(true);
    expect(fallsShort(needed, 100)).toBe(false);
    expect(fallsShort(needed, null)).toBe(true);
    expect(fallsShort(past, 0)).toBe(false);
    expect(fallsShort(funded, 0)).toBe(false);
  });
});
