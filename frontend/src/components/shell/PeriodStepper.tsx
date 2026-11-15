import React from 'react';
import { Button, DropdownMenu, IconButton } from '@radix-ui/themes';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useBudgetPeriodsQuery } from '../../hooks/queries';
import { periodLabel, useSharedPeriodSelection } from '../../hooks/useBudgetPeriodSelection';
import { periodChoices, periodKey } from '../../utils/budgetPeriods';
import { EMPTY_LIST } from '../../utils/emptyList';

/**
 * The header's period stepper: ‹ November 2026 ›. It shows and changes the one selected budget
 * period (useBudgetPeriodSelection), which the page beside it reads. The arrows step a month
 * at a time through the ledger's periods, leaving out the archived ones; the name between them
 * opens the list, for a jump further back.
 *
 * The shell shows it on a page that uses a period (FlexLayout), and it draws nothing until the
 * ledger has one.
 */
const PeriodStepper: React.FC = () => {
  const { data: budgetPeriods = EMPTY_LIST } = useBudgetPeriodsQuery();
  const { currentPeriod, selectPeriod } = useSharedPeriodSelection(budgetPeriods);
  if (!currentPeriod) return null;

  // Newest first: the one before the current period is the next month.
  const choices = periodChoices(budgetPeriods, currentPeriod.id);
  const index = choices.findIndex((period) => period.id === currentPeriod.id);
  const next = index > 0 ? choices[index - 1] : undefined;
  const previous = index >= 0 ? choices[index + 1] : undefined;
  const label = periodLabel(currentPeriod);

  return (
    <div className="shell-period" role="group" aria-label="Budget period">
      <IconButton
        type="button"
        variant="ghost"
        color="gray"
        className="shell-period-step"
        aria-label="Previous period"
        disabled={!previous}
        onClick={() => previous && selectPeriod(previous)}
      >
        <ChevronLeft size={14} aria-hidden="true" />
      </IconButton>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          <Button type="button" variant="ghost" color="gray" highContrast className="shell-period-label" aria-label={`Budget period: ${label}`}>
            {label}
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="center">
          <DropdownMenu.RadioGroup
            aria-label="Budget period"
            value={periodKey(currentPeriod)}
            onValueChange={(key) => {
              const period = choices.find((choice) => periodKey(choice) === key);
              if (period) selectPeriod(period);
            }}
          >
            {choices.map((period) => (
              <DropdownMenu.RadioItem key={period.id} value={periodKey(period)}>
                {periodLabel(period)}
                {period.closed_at ? ' · Closed' : ''}
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      <IconButton
        type="button"
        variant="ghost"
        color="gray"
        className="shell-period-step"
        aria-label="Next period"
        disabled={!next}
        onClick={() => next && selectPeriod(next)}
      >
        <ChevronRight size={14} aria-hidden="true" />
      </IconButton>
    </div>
  );
};

export default PeriodStepper;
