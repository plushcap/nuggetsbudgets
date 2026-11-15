import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useForm } from 'react-hook-form';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import ExpenseFormFields, { createDefaultExpenseForm, type ExpenseFormData } from '../ExpenseFormFields';

vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

/** YYYY-MM-DD for the 1st of the month `months` from now. */
const monthsAhead = (months: number) => {
  const d = new Date();
  const target = new Date(d.getFullYear(), d.getMonth() + months, 1);
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}-01`;
};

function Envelope({ values, currentBalance = null }: { values: Partial<ExpenseFormData>; currentBalance?: number | null }) {
  const form = useForm<ExpenseFormData>({
    defaultValues: { ...createDefaultExpenseForm(), type: 'Envelope', rollover: true, subtype: 'Fixed', ...values },
  });
  return (
    <ExpenseFormFields
      form={form}
      categories={[]}
      tags={[]}
      selectedTags={[]}
      onTagsChange={() => {}}
      autoTag={null}
      onAutoTagChange={() => {}}
      currentBalance={currentBalance}
    />
  );
}

const renderEnvelope = (values: Partial<ExpenseFormData>, currentBalance?: number | null) =>
  renderWithProviders(<Theme><Envelope values={values} currentBalance={currentBalance} /></Theme>);

describe('ExpenseFormFields envelope savings check', () => {
  it("doesn't ask for the whole target in one month when there's no target date", () => {
    renderEnvelope({ default_budget_amount: 15, rollover_target_amount: 175 });
    expect(screen.getByRole('button', { name: /^Target date/ })).toBeInTheDocument();
    expect(screen.queryByText('Monthly amount is too low')).not.toBeInTheDocument();
  });

  it('accepts a monthly amount that reaches the target by the target date', () => {
    // $175 over 12 months is $14.59 a month.
    renderEnvelope({ default_budget_amount: 15, rollover_target_amount: 175, rollover_target_date: monthsAhead(12) });
    expect(screen.queryByText('Monthly amount is too low')).not.toBeInTheDocument();
  });

  it("warns when the monthly amount won't get there, dividing by the months left", () => {
    renderEnvelope({ default_budget_amount: 15, rollover_target_amount: 175, rollover_target_date: monthsAhead(2) });
    expect(screen.getByText('Monthly amount is too low')).toBeInTheDocument();
    expect(screen.getByText(/÷ 2 months until the target date = \$87\.50/)).toBeInTheDocument();
  });

  it('asks for exactly what is left, to the cent', () => {
    // Rounding up a float asked for $150.31 of $150.30.
    renderEnvelope({ default_budget_amount: 100, rollover_target_amount: 150.3, rollover_target_date: monthsAhead(0) });
    expect(screen.getByText(/÷ 1 month until the target date = \$150\.30$/)).toBeInTheDocument();
  });

  it("measures an existing envelope from what's in it now", () => {
    renderEnvelope({ default_budget_amount: 15, rollover_target_amount: 175, rollover_starting_balance: 0, rollover_target_date: monthsAhead(2) }, 145);
    // ($175 - $145) ÷ 2 = $15: enough.
    expect(screen.queryByText('Monthly amount is too low')).not.toBeInTheDocument();
  });
});

// What to enter, as soon as the envelope has a target and a date: the too-low warning needs
// an amount to warn about, and a new item has none yet.
describe('ExpenseFormFields envelope: the monthly amount that reaches the target', () => {
  it('shows it with no monthly amount entered, and puts it in the box when asked', async () => {
    // $175 over 2 months is $87.50 a month.
    renderEnvelope({ rollover_target_amount: 175, rollover_target_date: monthsAhead(2) });
    expect(screen.getByText(/^\$87\.50 a month gets there by /)).toBeInTheDocument();
    expect(screen.queryByText('Monthly amount is too low')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Use it' }));
    expect(screen.getByRole('textbox', { name: /^Monthly amount/ })).toHaveValue('87.50');
    // In the box, it is enough: still said, nothing left to offer or warn of.
    expect(screen.getByText(/^\$87\.50 a month gets there by /)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use it' })).not.toBeInTheDocument();
    expect(screen.queryByText('Monthly amount is too low')).not.toBeInTheDocument();
  });

  it('counts the starting balance entered, and an existing envelope\'s balance instead', () => {
    const first = renderEnvelope({ rollover_target_amount: 175, rollover_starting_balance: 75, rollover_target_date: monthsAhead(2) });
    expect(screen.getByText(/^\$50\.00 a month gets there by /)).toBeInTheDocument();
    first.unmount();
    renderEnvelope({ rollover_target_amount: 175, rollover_starting_balance: 75, rollover_target_date: monthsAhead(2) }, 145);
    expect(screen.getByText(/^\$15\.00 a month gets there by /)).toBeInTheDocument();
  });

  it('leaves it to the warning when the amount entered is too low', () => {
    renderEnvelope({ default_budget_amount: 15, rollover_target_amount: 175, rollover_target_date: monthsAhead(2) });
    expect(screen.getByText('Monthly amount is too low')).toBeInTheDocument();
    expect(screen.queryByText(/a month gets there by/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use it' })).not.toBeInTheDocument();
  });

  it('says nothing without a target, without a date, once the target is saved, or outside an envelope', () => {
    for (const values of [
      { rollover_target_date: monthsAhead(2) },
      { rollover_target_amount: 175 },
      { rollover_target_amount: 175, rollover_starting_balance: 175, rollover_target_date: monthsAhead(2) },
      { type: 'Monthly' as const, rollover: false, rollover_target_amount: 175, rollover_target_date: monthsAhead(2) },
    ]) {
      const { unmount } = renderEnvelope(values);
      expect(screen.queryByText(/a month gets there by|date has passed/)).not.toBeInTheDocument();
      unmount();
    }
  });

  it('says a target date already past needs moving, rather than a monthly amount', () => {
    renderEnvelope({ rollover_target_amount: 175, rollover_target_date: '2020-01-31' });
    expect(screen.getByText('That date has passed. Pick a later one to see what it takes each month.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use it' })).not.toBeInTheDocument();
  });
});
