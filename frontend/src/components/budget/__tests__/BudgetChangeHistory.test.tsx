import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import BudgetChangeHistory from '../BudgetChangeHistory';
import type { BudgetEventHistory } from '../../../services/api';

const event = (over: Partial<BudgetEventHistory>): BudgetEventHistory => ({
  eventId: 1,
  timestamp: '2026-06-03T15:00:00.000Z',
  budgetItemName: 'Car Insurance',
  periodName: 'June 2026',
  eventType: 'budget_update',
  transactionType: 'add',
  amount: 114,
  description: 'Initial budget',
  userName: 'Pat',
  ...over,
});

const renderCard = (props: Partial<React.ComponentProps<typeof BudgetChangeHistory>> = {}) =>
  render(
    <Theme>
      <BudgetChangeHistory events={[]} loading={false} emptyText="Nothing has changed yet" {...props} />
    </Theme>,
  );

const rowOf = (text: string) => screen.getByText(text).closest('tr') as HTMLElement;

describe('BudgetChangeHistory', () => {
  it('says so while the events load, and when there are none', () => {
    const { unmount } = renderCard({ loading: true });
    expect(screen.getByText(/loading budget changes/i)).toBeInTheDocument();
    unmount();
    renderCard();
    expect(screen.getByText('No budget changes yet')).toBeInTheDocument();
    expect(screen.getByText('Nothing has changed yet')).toBeInTheDocument();
  });

  // The log holds each event's amount unsigned, with its direction beside it.
  it('shows money added or moved in as a plus and money removed or moved out as a minus', () => {
    renderCard({
      events: [
        event({ eventId: 1, description: 'Initial budget', transactionType: 'add', amount: 114 }),
        event({ eventId: 2, description: 'From Groceries', eventType: 'transfer', transactionType: 'move_in', amount: 60 }),
        event({ eventId: 3, description: 'Trimmed', transactionType: 'remove', amount: 14 }),
        event({ eventId: 4, description: 'To Gifts', eventType: 'transfer', transactionType: 'move_out', amount: 25.5 }),
      ],
    });
    expect(rowOf('Initial budget · Pat')).toHaveTextContent('Budget change');
    expect(rowOf('Initial budget · Pat')).toHaveTextContent('+$114.00');
    expect(rowOf('From Groceries · Pat')).toHaveTextContent('Transfer');
    expect(rowOf('From Groceries · Pat')).toHaveTextContent('+$60.00');
    expect(rowOf('Trimmed · Pat')).toHaveTextContent('($14.00)');
    expect(rowOf('To Gifts · Pat')).toHaveTextContent('($25.50)');
  });

  it('groups the events under their period, the three latest periods and five events of each', () => {
    const periods = ['June 2026', 'May 2026', 'April 2026', 'March 2026'];
    renderCard({
      events: periods.flatMap((periodName, p) =>
        Array.from({ length: 6 }, (_, i) => event({ eventId: p * 10 + i, periodName, description: `${periodName} change ${i + 1}` }))),
    });
    for (const shown of periods.slice(0, 3)) expect(screen.getByText(shown)).toBeInTheDocument();
    expect(screen.queryByText('March 2026')).not.toBeInTheDocument();
    expect(screen.getByText('June 2026 change 5 · Pat')).toBeInTheDocument();
    expect(screen.queryByText('June 2026 change 6 · Pat')).not.toBeInTheDocument();
    // Three period headings and five events under each.
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(1 + 3 * 6);
  });
});
