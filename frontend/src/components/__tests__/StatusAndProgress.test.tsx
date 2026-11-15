import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import StatusDot, { Dot, statusTone } from '../StatusDot';
import ProgressBar, { progressPercent } from '../ProgressBar';
import { BAR_FILL, BAR_SERIES, TONE_ACCENT, TONE_DOT, TONE_TEXT, classes } from '../displayTones';

describe('StatusDot', () => {
  it('is a dot and the status in words, both in the tone\'s colour', () => {
    render(<StatusDot tone="green">Paid</StatusDot>);
    const word = screen.getByText('Paid');
    expect(word).toHaveClass('note-text', 'text-[var(--green-11)]');
    const dot = word.previousElementSibling!;
    expect(dot).toHaveAttribute('data-tone', 'green');
    expect(dot).toHaveClass('rounded-full', 'bg-[var(--green-9)]');
    // The word says it; the dot only repeats it.
    expect(dot).toHaveAttribute('aria-hidden', 'true');
  });

  it.each([
    ['green', 'bg-[var(--green-9)]', 'text-[var(--green-11)]'],
    ['amber', 'bg-[var(--amber-9)]', 'text-[var(--amber-11)]'],
    ['red', 'bg-[var(--red-9)]', 'text-[var(--red-11)]'],
    ['gray', 'bg-[var(--gray-8)]', 'text-[var(--gray-11)]'],
    ['gold', 'bg-[var(--accent-9)]', 'text-[var(--accent-11)]'],
    ['blue', 'bg-[var(--blue-9)]', 'text-[var(--blue-11)]'],
  ] as const)('has a %s tone', (tone, dotClass, textClass) => {
    render(<StatusDot tone={tone}>Status</StatusDot>);
    expect(screen.getByText('Status')).toHaveClass(textClass);
    expect(screen.getByText('Status').previousElementSibling).toHaveClass(dotClass);
  });

  it('as plain keeps the words muted beside a coloured dot', () => {
    render(
      <StatusDot tone="green" variant="plain" size="2">
        9 of 10 connections healthy
      </StatusDot>,
    );
    const words = screen.getByText('9 of 10 connections healthy');
    expect(words).toHaveClass('text-[var(--gray-11)]');
    expect(words).not.toHaveClass('text-[var(--green-11)]');
    expect(words.previousElementSibling).toHaveClass('bg-[var(--green-9)]');
  });

  it('alone, with a label, is an image named by it', () => {
    render(<StatusDot tone="red" label="Overdue" />);
    const dot = screen.getByRole('img', { name: 'Overdue' });
    expect(dot).toHaveAttribute('data-tone', 'red');
    expect(dot).not.toHaveAttribute('aria-hidden');
  });

  it('exports the dot on its own, hidden unless it is named', () => {
    const { container } = render(<Dot tone="amber" size="2" className="mine" />);
    const dot = container.querySelector('[data-tone="amber"]')!;
    expect(dot).toHaveAttribute('aria-hidden', 'true');
    expect(dot).toHaveClass('mine', 'bg-[var(--amber-9)]');
  });
});

describe('statusTone', () => {
  it('gives the same word the same colour everywhere, whatever its case', () => {
    expect(statusTone('Paid')).toBe('green');
    expect(statusTone('CLEARED')).toBe('green');
    expect(statusTone(' on track ')).toBe('green');
    expect(statusTone('Due soon')).toBe('amber');
    expect(statusTone('pending')).toBe('amber');
    expect(statusTone('Overdue')).toBe('red');
    expect(statusTone('Over')).toBe('red');
  });

  it('is gray for a word it does not know', () => {
    expect(statusTone('Upcoming')).toBe('gray');
    expect(statusTone('Skipped')).toBe('gray');
    expect(statusTone('')).toBe('gray');
  });
});

describe('progressPercent', () => {
  it('is value of max as a percentage, kept between 0 and 100', () => {
    expect(progressPercent(25)).toBe(25);
    expect(progressPercent(30, 120)).toBe(25);
    expect(progressPercent(150, 100)).toBe(100);
    expect(progressPercent(-5, 100)).toBe(0);
  });

  it('is 0 when either number is unusable', () => {
    expect(progressPercent(Number.NaN)).toBe(0);
    expect(progressPercent(10, 0)).toBe(0);
    expect(progressPercent(10, -4)).toBe(0);
    expect(progressPercent(10, Number.POSITIVE_INFINITY)).toBe(0);
    expect(progressPercent(Number.POSITIVE_INFINITY, 10)).toBe(0);
  });
});

describe('ProgressBar', () => {
  const fill = () => screen.getByRole('progressbar').firstElementChild as HTMLElement;

  it('is a progressbar with a track and an ink fill as wide as the value', () => {
    render(<ProgressBar value={62} label="Groceries" />);
    const bar = screen.getByRole('progressbar', { name: 'Groceries' });
    expect(bar).toHaveAttribute('aria-valuenow', '62');
    expect(bar).toHaveAttribute('aria-valuetext', '62%');
    expect(bar).toHaveClass('bg-[var(--bar-track)]');
    expect(fill().style.width).toBe('62%');
    expect(fill()).toHaveClass('bg-[var(--bar-ink)]');
    expect(bar).not.toHaveAttribute('data-over');
  });

  it('fills in gold for goals and envelopes, or in a status colour', () => {
    const { unmount } = render(<ProgressBar value={82} tone="gold" />);
    expect(fill()).toHaveClass('bg-[var(--bar-gold)]');
    unmount();
    render(<ProgressBar value={100} tone="green" />);
    expect(fill()).toHaveClass('bg-[var(--green-9)]');
  });

  it('works out the share from value and max', () => {
    render(<ProgressBar value={412.6} max={650} valueText="$412.60 of $650.00" />);
    expect(Number.parseFloat(fill().style.width)).toBeCloseTo((412.6 / 650) * 100, 3);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '63');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '$412.60 of $650.00');
  });

  it('fills and turns red once the value is over the max, whatever its tone', () => {
    render(<ProgressBar value={130} max={100} tone="gold" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('data-over', 'true');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Over');
    expect(fill().style.width).toBe('100%');
    expect(fill()).toHaveClass('bg-[var(--red-9)]');
    expect(fill()).not.toHaveClass('bg-[var(--bar-gold)]');
  });

  it('can be told it is over, or that running past the end is not', () => {
    const { unmount } = render(<ProgressBar value={40} over />);
    expect(fill()).toHaveClass('bg-[var(--red-9)]');
    expect(fill().style.width).toBe('100%');
    unmount();
    render(<ProgressBar value={130} max={100} tone="gold" over={false} />);
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('data-over');
    expect(fill()).toHaveClass('bg-[var(--bar-gold)]');
    expect(fill().style.width).toBe('100%');
  });

  it('draws an empty bar, not a full or a red one, for a figure that did not load', () => {
    render(<ProgressBar value={Number.NaN} max={100} />);
    expect(fill().style.width).toBe('0%');
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('data-over');
  });

  it('draws an empty bar when there is nothing to be out of', () => {
    render(<ProgressBar value={50} max={0} />);
    expect(fill().style.width).toBe('0%');
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('data-over');
  });
});

describe('displayTones', () => {
  it('joins class names and leaves out the empty ones', () => {
    expect(classes('a', undefined, false, null, '', 'b')).toBe('a b');
    expect(classes()).toBe('');
  });

  it('takes every colour from the theme: a Radix step or a token, never a written-out one', () => {
    const all = [...Object.values(TONE_TEXT), ...Object.values(TONE_DOT), ...Object.values(BAR_FILL), ...Object.values(TONE_ACCENT)];
    for (const name of all) expect(name).toMatch(/^(text|bg)-\[var\(--[a-z]+-[a-z0-9]+\)\]$/);
  });

  it('has a fill for every tone in the series', () => {
    for (const tone of BAR_SERIES) expect(BAR_FILL[tone]).toBeTruthy();
    expect(new Set(BAR_SERIES).size).toBe(BAR_SERIES.length);
  });
});
