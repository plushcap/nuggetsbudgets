import React, { useId, useState } from 'react';
import { Button, Dialog, Flex, Select } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import type { BudgetPeriod } from '../../services/api';
import { useCreateBudgetPeriodMutation } from '../../hooks/queries';
import { apiErrorMessage, errorCode } from '../../utils/errors';
import { todayLocal } from '../../utils/dateUtils';
import { logger } from '../../utils/logger';
import FormSection, { FormField } from '../FormSection';
import FormActions from '../FormActions';

const MONTHS = Array.from({ length: 12 }, (_, i) => ({
  value: i + 1,
  label: new Date(2000, i).toLocaleDateString('en-US', { month: 'long' }),
}));

/** A month's name ("December"), by its number, 1 to 12. */
export const monthName = (month: number): string => MONTHS[month - 1]?.label ?? '';

/**
 * The month the dialog offers to create: the first one, from this month on, that has no period
 * yet (an archived period still holds its month), looking a year ahead; this month when every
 * one of them has. `today` is a calendar date, 'YYYY-MM-DD'.
 */
export function nextPeriodMonth(
  budgetPeriods: readonly Pick<BudgetPeriod, 'year' | 'month_number'>[],
  today: string = todayLocal(),
): { year: number; month: number } {
  const thisYear = Number(today.slice(0, 4));
  const thisMonth = Number(today.slice(5, 7));
  for (let ahead = 0; ahead <= 12; ahead += 1) {
    const year = thisYear + Math.floor((thisMonth - 1 + ahead) / 12);
    const month = ((thisMonth - 1 + ahead) % 12) + 1;
    if (!budgetPeriods.some((period) => period.year === year && period.month_number === month)) return { year, month };
  }
  return { year: thisYear, month: thisMonth };
}

/**
 * What the button that opens the dialog says: the month it will offer ("Create December
 * period"), or "Create period" when that month already has one (every month of the coming year
 * has), so the button never names a month it can't create.
 */
export function createPeriodLabel(budgetPeriods: readonly Pick<BudgetPeriod, 'year' | 'month_number'>[], today: string = todayLocal()): string {
  const { year, month } = nextPeriodMonth(budgetPeriods, today);
  const taken = budgetPeriods.some((period) => period.year === year && period.month_number === month);
  return taken ? 'Create period' : `Create ${monthName(month)} period`;
}

/**
 * The dialog that creates a budget period, for a month of last year, this year or next, opened
 * by `trigger` (the header's button, or the empty state's: a ledger with no periods yet needs a
 * way forward). It opens on the next month without a period (`nextPeriodMonth`), which is the
 * one usually wanted; any other month can be chosen. `showPeriod` shows the first period it
 * matches once the list is fresh: the one created, or the one another member created first.
 */
const CreatePeriodDialog: React.FC<{
  trigger: React.ReactElement;
  budgetPeriods: BudgetPeriod[];
  showPeriod: (match: (period: BudgetPeriod) => boolean) => Promise<void>;
}> = ({ trigger, budgetPeriods, showPeriod }) => {
  const createPeriod = useCreateBudgetPeriodMutation();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [{ year, month }, setChosen] = useState(() => nextPeriodMonth(budgetPeriods));
  const setYear = (value: number) => setChosen((chosen) => ({ ...chosen, year: value }));
  const setMonth = (value: number) => setChosen((chosen) => ({ ...chosen, month: value }));
  const thisYear = Number(todayLocal().slice(0, 4));
  // Each time it opens it starts from the next month without a period, as the list is then.
  const changeOpen = (next: boolean) => {
    if (next) setChosen(nextPeriodMonth(budgetPeriods));
    setOpen(next);
  };

  const create = async () => {
    const monthLabel = new Date(year, month - 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const existing = budgetPeriods.find((p) => p.year === year && p.month_number === month);
    // An archived period still holds its month, and the picker leaves it out: show it, and say
    // where it is restored.
    if (existing?.archived_at) {
      await showPeriod((p) => p.id === existing.id);
      toast(`${monthLabel} has an archived budget period, so it's shown. Restore it in Settings → Budget Periods to list it again`);
      setOpen(false);
      return;
    }
    if (existing) {
      toast.error('This budget period already exists');
      return;
    }
    try {
      const created = await createPeriod.mutateAsync([year, month]);
      await showPeriod((p) => p.id === created.id);
      toast.success(`Budget period created for ${monthLabel}`);
      setOpen(false);
    } catch (err) {
      // Another member created the month since this list loaded: show theirs.
      if (errorCode(err) === 'BUDGET_PERIOD_EXISTS') {
        await showPeriod((p) => p.year === year && p.month_number === month);
        toast(`${monthLabel} already has a budget period, so it's shown instead`);
        setOpen(false);
        return;
      }
      // The server's reason, e.g. a busy transaction of the month's (TRANSACTION_BUSY:
      // nothing was saved, try again).
      logger.error({ err }, 'Failed to create budget period');
      toast.error(apiErrorMessage(err, 'Failed to create budget period'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={changeOpen}>
      <Dialog.Trigger>{trigger}</Dialog.Trigger>

      <Dialog.Content maxWidth="450px">
        <Dialog.Title>Create budget period</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          A period is one month of the budget. Choose the month to plan.
        </Dialog.Description>

        <Flex direction="column" gap="4">
          <FormSection>
            <FormField label="Month" htmlFor={`${fieldId}-month`}>
              <Select.Root size="3" value={String(month)} onValueChange={(value) => setMonth(parseInt(value))}>
                <Select.Trigger id={`${fieldId}-month`} />
                <Select.Content>
                  {MONTHS.map((m) => (
                    <Select.Item key={m.value} value={String(m.value)}>{m.label}</Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </FormField>
            <FormField label="Year" htmlFor={`${fieldId}-year`}>
              <Select.Root size="3" value={String(year)} onValueChange={(value) => setYear(parseInt(value))}>
                <Select.Trigger id={`${fieldId}-year`} />
                <Select.Content>
                  {[thisYear - 1, thisYear, thisYear + 1].map((y) => (
                    <Select.Item key={y} value={String(y)}>{y}</Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </FormField>
          </FormSection>

          <FormActions>
            <Dialog.Close>
              <Button size="3" variant="soft" color="gray">Cancel</Button>
            </Dialog.Close>
            <Button size="3" onClick={create} loading={createPeriod.isPending}>Create period</Button>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default CreatePeriodDialog;
