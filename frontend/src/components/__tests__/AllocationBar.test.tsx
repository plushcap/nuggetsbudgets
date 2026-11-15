import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { setFormatMoneyDefaults } from '@nuggets/shared';
import AllocationBar, { allocationShares, type AllocationSegment } from '../AllocationBar';

const plain = (text: string | null) => (text ?? '').replace(/[\u00a0\u202f]/g, ' ');

/** The drawn segments of the one bar on the page, in order. */
const drawn = () => [...screen.getByRole('img').querySelectorAll<HTMLElement>('[data-tone]')];

const month: AllocationSegment[] = [
  { label: 'Spending', amount: 500, tone: 'ink' },
  { label: 'Envelopes', amount: '250.00', tone: 'gold' },
  { label: 'Goals', amount: 150, tone: 'blue' },
  { label: 'Left this month', amount: 100, tone: 'muted' },
];

afterEach(() => setFormatMoneyDefaults({}));

describe('allocationShares', () => {
  it("gives each amount's share of the total", () => {
    expect(allocationShares([{ amount: 500 }, { amount: '250.00' }, { amount: 150 }, { amount: 100 }])).toEqual([0.5, 0.25, 0.15, 0.1]);
  });

  it('gives an amount below zero, or one that is not a number, no room, and shares the bar among the rest', () => {
    expect(allocationShares([{ amount: 300 }, { amount: -200 }, { amount: 'n/a' }, { amount: 100 }])).toEqual([0.75, 0, 0, 0.25]);
  });

  it('gives every share as 0 when nothing is above zero', () => {
    expect(allocationShares([{ amount: 0 }, { amount: -5 }])).toEqual([0, 0]);
    expect(allocationShares([])).toEqual([]);
  });

  it('works in whole cents, so float amounts add up exactly', () => {
    const shares = allocationShares([{ amount: 0.1 }, { amount: 0.2 }, { amount: 0.3 }]);
    expect(shares).toEqual([10 / 60, 20 / 60, 30 / 60]);
    expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1, 12);
  });
});

describe('AllocationBar', () => {
  it('draws one segment per share, as wide as its share, in its tone', () => {
    render(<AllocationBar segments={month} />);
    const segments = drawn();
    expect(segments.map((segment) => segment.dataset['tone'])).toEqual(['ink', 'gold', 'blue', 'muted']);
    expect(segments.map((segment) => segment.style.width)).toEqual(['50%', '25%', '15%', '10%']);
    expect(segments[0]).toHaveClass('bg-[var(--bar-ink)]');
    expect(segments[1]).toHaveClass('bg-[var(--bar-gold)]');
    expect(segments[2]).toHaveClass('bg-[var(--bar-blue)]');
    expect(segments[3]).toHaveClass('bg-[var(--bar-muted)]');
  });

  it('reads as one image that names each share and its percentage', () => {
    render(<AllocationBar segments={month} label="Where income has gone" />);
    expect(screen.getByRole('img')).toHaveAccessibleName('Where income has gone: Spending 50.0%, Envelopes 25.0%, Goals 15.0%, Left this month 10.0%');
  });

  it("lists each share with its amount in the ledger's money format under the bar", () => {
    render(<AllocationBar segments={month} />);
    const items = screen.getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['Spending $500.00', 'Envelopes $250.00', 'Goals $150.00', 'Left this month $100.00']);
    // Each has a swatch in its segment's colour.
    expect(items[1]!.querySelector('[aria-hidden="true"]')).toHaveClass('bg-[var(--bar-gold)]');
  });

  it("follows the ledger's currency and locale", () => {
    setFormatMoneyDefaults({ currency: 'EUR', locale: 'de-DE' });
    render(<AllocationBar segments={[{ label: 'Spending', amount: 1234.5 }]} />);
    expect(plain(screen.getByRole('listitem').textContent)).toBe('Spending 1.234,50 €');
  });

  it('shows a negative share in the legend, in parentheses, though it takes no room on the bar', () => {
    render(
      <AllocationBar
        segments={[
          { label: 'Spending', amount: 300 },
          { label: 'Left this month', amount: -40 },
        ]}
      />,
    );
    expect(drawn().map((segment) => segment.style.width)).toEqual(['100%', '0%']);
    expect(screen.getAllByRole('listitem')[1]).toHaveTextContent('Left this month ($40.00)');
  });

  it('gives segments without a tone the series colours in turn', () => {
    render(<AllocationBar segments={['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((label) => ({ label, amount: 1 }))} />);
    expect(drawn().map((segment) => segment.dataset['tone'])).toEqual(['ink', 'gold', 'blue', 'muted', 'plum', 'green', 'ink']);
  });

  it('shows percentages in the inline legend when asked', () => {
    render(<AllocationBar segments={month} showPercent />);
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Spending $500.00 · 50.0%');
  });

  it('as a list puts one share per line with its amount and percentage', () => {
    render(<AllocationBar segments={month} legend="list" />);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(within(items[2]!).getByText('Goals')).toBeInTheDocument();
    expect(within(items[2]!).getByText('$150.00')).toHaveClass('tabular-nums');
    expect(items[2]).toHaveTextContent('15.0%');
  });

  it('leaves the percentage off the list when told to', () => {
    render(<AllocationBar segments={month} legend="list" showPercent={false} />);
    expect(screen.getAllByRole('listitem')[0]).not.toHaveTextContent('%');
  });

  it('has no legend when told to have none', () => {
    render(<AllocationBar segments={month} legend="none" />);
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(drawn()).toHaveLength(4);
  });

  it('shows what a segment gives as its display in place of the money', () => {
    render(<AllocationBar segments={[{ label: 'Shares', amount: 12, display: '12 shares' }]} />);
    expect(screen.getByRole('listitem')).toHaveTextContent('Shares 12 shares');
  });

  it('draws the heading and the aside above the bar', () => {
    render(<AllocationBar segments={month} heading={<>Where the income has gone</>} aside="Plan: balanced" />);
    const heading = screen.getByText('Where the income has gone');
    const bar = screen.getByRole('img');
    expect(heading.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Plan: balanced')).toHaveClass('text-[var(--accent-11)]');
  });

  it('draws an empty track when there is nothing to divide', () => {
    render(<AllocationBar segments={[{ label: 'Spending', amount: 0 }]} />);
    expect(screen.getByRole('img')).toHaveClass('bg-[var(--bar-track)]');
    expect(drawn()[0]!.style.width).toBe('0%');
    expect(screen.getByRole('img')).toHaveAccessibleName('Spending 0.0%');
  });
});
