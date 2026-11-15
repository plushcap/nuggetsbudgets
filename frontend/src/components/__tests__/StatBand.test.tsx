import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { setFormatMoneyDefaults } from '@nuggets/shared';
import StatBand, { Stat } from '../StatBand';
import PlanCheck, { planCheck } from '../PlanCheck';

const at = (ui: React.ReactNode) =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={ui} />
        <Route path="/budgets" element={<p>The budget page</p>} />
        <Route path="/bills" element={<p>The bills page</p>} />
      </Routes>
    </MemoryRouter>,
  );

/** Intl separates a currency from its number with a no-break space in some locales. */
const plain = (text: string | null) => (text ?? '').replace(/[\u00a0\u202f]/g, ' ');

afterEach(() => setFormatMoneyDefaults({}));

describe('StatBand', () => {
  it('is a navy band with the gold rule under it, named for a screen reader, holding its figures', () => {
    at(
      <StatBand label="The month at a glance">
        <Stat lead label="Net worth" value="$1,000.00" note="Up since last month" noteTone="green" />
        <Stat label="To review" value="7" note="Transactions" />
      </StatBand>,
    );
    const band = screen.getByRole('group', { name: 'The month at a glance' });
    expect(band).toHaveAttribute('data-surface', 'navy');
    // A NavySurface: a dark theme nested in the page's.
    expect(band).toHaveClass('radix-themes', 'dark', 'navy-surface', 'border-b-[3px]', 'border-[var(--accent-9)]');
    expect(within(band).getByText('Net worth')).toHaveClass('caps-label', 'text-[var(--gray-11)]');
    expect(within(band).getByText('$1,000.00')).toHaveClass('figure-lead', 'text-[var(--gray-12)]');
    expect(within(band).getByText('Up since last month')).toHaveClass('note-text', 'text-[var(--green-11)]');
    // Only the lead figure is large and wide.
    expect(within(band).getByText('7')).toHaveClass('figure-1');
    expect(within(band).getByText('7')).not.toHaveClass('figure-lead');
    expect(band.querySelectorAll('.stat')).toHaveLength(2);
    expect(band.querySelectorAll('.stat-lead')).toHaveLength(1);
  });

  it('has no group role without a label, and no footer it was not given', () => {
    const { container } = at(
      <StatBand>
        <Stat label="A" value="1" />
      </StatBand>,
    );
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(container.querySelector('.border-t')).toBeNull();
  });

  it('puts the footer under the figures, past a hairline', () => {
    at(
      <StatBand footer={<p>Where income has gone</p>}>
        <Stat label="A" value="1" />
      </StatBand>,
    );
    const footer = screen.getByText('Where income has gone').parentElement!;
    expect(footer).toHaveClass('border-t', 'border-[var(--hairline)]');
    // After the row of figures.
    const row = document.querySelector('.stat-band-row')!;
    expect(row.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('colours a figure, its note and its label by tone', () => {
    at(
      <StatBand>
        <Stat label="At the bank" labelTone="gold" value="$5.00" tone="gold" />
        <Stat label="Difference" value="$1.00" tone="red" note="1 overdue" noteTone="red" />
      </StatBand>,
    );
    expect(screen.getByText('At the bank')).toHaveClass('text-[var(--gold-label)]');
    expect(screen.getByText('$5.00')).toHaveClass('text-[var(--accent-11)]');
    expect(screen.getByText('$1.00')).toHaveClass('text-[var(--red-11)]');
    expect(screen.getByText('1 overdue')).toHaveClass('text-[var(--red-11)]');
  });

  it('makes a figure with `to` one real link over its cell, described by its figure and note', async () => {
    at(
      <StatBand>
        <Stat label="Bills due" value="$40.00" note="2 bills" to="/bills" />
        <Stat label="No note" value="3" to="/budgets" />
      </StatBand>,
    );
    const link = screen.getByRole('link', { name: 'Bills due' });
    expect(link).toHaveClass('stat-link', 'caps-label');
    expect(link).toHaveAccessibleDescription('$40.00 2 bills');
    expect(screen.getByRole('link', { name: 'No note' })).toHaveAccessibleDescription('3');
    await userEvent.click(link);
    expect(screen.getByText('The bills page')).toBeInTheDocument();
  });

  it('draws a Stat\'s children under its note: a bar, a link', () => {
    at(
      <StatBand>
        <Stat lead label="Portfolio value" value="$9.00">
          <div data-testid="bar" />
        </Stat>
      </StatBand>,
    );
    expect(screen.getByTestId('bar').closest('.stat')).toHaveTextContent('Portfolio value');
  });

  describe('on a card', () => {
    it('is a strip of cells on a card, where no figure is the lead size', () => {
      at(
        <StatBand surface="card" label="Totals" footer={<p>Note</p>}>
          <Stat lead label="Assets" value="$10.00" />
          <Stat label="Liabilities" value="($4.00)" tone="red" />
        </StatBand>,
      );
      const strip = screen.getByRole('group', { name: 'Totals' });
      expect(strip).toHaveAttribute('data-surface', 'card');
      expect(strip).toHaveClass('rt-Card');
      expect(strip).not.toHaveClass('navy-surface');
      expect(strip.querySelector('.stat-strip')!.children).toHaveLength(2);
      expect(within(strip).getByText('$10.00')).toHaveClass('figure-1');
      expect(within(strip).getByText('$10.00')).not.toHaveClass('figure-lead');
      expect(within(strip).getByText('Note')).toBeInTheDocument();
    });

    it('draws an emphasised cell in navy, its label in gold', () => {
      at(
        <StatBand surface="card">
          <Stat label="Assets" value="$10.00" />
          <Stat label="Net worth" value="$6.00" emphasis />
        </StatBand>,
      );
      const cell = screen.getByText('Net worth').closest('.stat')!;
      expect(cell).toHaveAttribute('data-emphasis', 'true');
      expect(cell).toHaveClass('navy-surface', 'dark');
      expect(screen.getByText('Net worth')).toHaveClass('text-[var(--gold-label)]');
      expect(screen.getByText('Assets').closest('.stat')).not.toHaveClass('navy-surface');
    });
  });

  it('ignores `emphasis` on the navy band, which is navy already', () => {
    at(
      <StatBand>
        <Stat label="Net worth" value="$6.00" emphasis />
      </StatBand>,
    );
    expect(screen.getByText('Net worth').closest('.stat')).not.toHaveAttribute('data-emphasis');
  });

  it('lets a Stat stand on its own, outside any band', () => {
    at(<Stat label="Variance" value="+$4.00" tone="green" note="Unbudgeted interest" />);
    expect(screen.getByText('+$4.00')).toHaveClass('figure-1', 'text-[var(--green-11)]');
    expect(screen.getByText('Unbudgeted interest')).toHaveClass('note-text');
  });
});

describe('planCheck', () => {
  it('says "Over by" when the plan assigns more than planned income', () => {
    const result = planCheck(500000, 512345);
    expect(result.state).toBe('over');
    expect(result.differenceCents).toBe(12345);
    expect(result.text).toBe('Over by $123.45');
    expect(result.advice).toBe('Plan: assign $123.45 less to balance it');
    expect(result.tone).toBe('amber');
  });

  it('says how much is unassigned when planned income is more than the plan assigns', () => {
    const result = planCheck(500000, 475000);
    expect(result.state).toBe('unassigned');
    expect(result.differenceCents).toBe(25000);
    expect(result.text).toBe('$250.00 unassigned');
    expect(result.tone).toBe('gold');
  });

  it('says "Balanced" when they are equal, to the cent', () => {
    expect(planCheck(500000, 500000)).toMatchObject({ state: 'balanced', differenceCents: 0, text: 'Balanced', tone: 'green' });
    expect(planCheck(0, 0).state).toBe('balanced');
    expect(planCheck(500000, 500001).state).toBe('over');
    expect(planCheck(500001, 500000).state).toBe('unassigned');
  });

  it('never writes the difference as a negative amount', () => {
    expect(planCheck(0, 1).text).toBe('Over by $0.01');
    expect(planCheck(1, 0).text).toBe('$0.01 unassigned');
    expect(planCheck(100000, 250000).text).not.toMatch(/[-−(]/);
  });

  it('formats large differences exactly, from whole cents', () => {
    expect(planCheck(0, 123456789).text).toBe('Over by $1,234,567.89');
    // 0.1 + 0.2 as cents is 30, not 30.000000000000004.
    expect(planCheck(10 + 20, 0).text).toBe('$0.30 unassigned');
  });

  it("writes the difference in the ledger's money format", () => {
    setFormatMoneyDefaults({ currency: 'EUR', locale: 'de-DE' });
    expect(plain(planCheck(100000, 223456).text)).toBe('Over by 1.234,56 €');
  });
});

describe('PlanCheck', () => {
  it('is a Stat labelled "Plan check" in gold, with the verdict as its figure and a sentence under it', () => {
    at(
      <StatBand>
        <PlanCheck plannedIncomeCents={500000} assignedCents={512345} />
      </StatBand>,
    );
    expect(screen.getByText('Plan check')).toHaveClass('caps-label', 'text-[var(--gold-label)]');
    const verdict = screen.getByText('Over by $123.45');
    expect(verdict).toHaveAttribute('data-plan-check', 'over');
    expect(verdict.parentElement).toHaveClass('text-[var(--amber-11)]');
    expect(screen.getByText('The plan assigns more than planned income')).toHaveClass('note-text');
  });

  it('says "Balanced" in green and "$x unassigned" in gold', () => {
    const { unmount } = at(<PlanCheck plannedIncomeCents={1000} assignedCents={1000} />);
    expect(screen.getByText('Balanced').parentElement).toHaveClass('text-[var(--green-11)]');
    expect(screen.getByText('Every planned dollar is assigned')).toBeInTheDocument();
    unmount();
    at(<PlanCheck plannedIncomeCents={1000} assignedCents={400} />);
    expect(screen.getByText('$6.00 unassigned').parentElement).toHaveClass('text-[var(--accent-11)]');
  });

  it('leads to the page it is given, under a label of its own', async () => {
    at(<PlanCheck plannedIncomeCents={1000} assignedCents={400} to="/budgets" label="Every dollar assigned?" />);
    await userEvent.click(screen.getByRole('link', { name: 'Every dollar assigned?' }));
    expect(screen.getByText('The budget page')).toBeInTheDocument();
  });

  it('as text is the verdict alone, in its colour', () => {
    at(<PlanCheck as="text" plannedIncomeCents={1000} assignedCents={2500} className="figure-2" />);
    const verdict = screen.getByText('Over by $15.00');
    expect(verdict).toHaveClass('figure-2', 'tabular-nums', 'text-[var(--amber-11)]');
    expect(verdict).toHaveAttribute('data-plan-check', 'over');
    expect(screen.queryByText('Plan check')).not.toBeInTheDocument();
  });
});
