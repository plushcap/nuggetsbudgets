import React from 'react';
import { useForm, Controller, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { budgetItemStatus, budgetPeriodCreateSchema } from '@nuggets/shared';
import { logger } from '../utils/logger';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { CreateBudgetPeriodFormData, createDefaultBudgetPeriodForm } from '../types/forms';
import {
  useBudgetItemsQuery,
  useBudgetPeriodsQuery,
  useCreateManagedBudgetPeriodMutation,
  useImportSettingsQuery,
} from '../hooks/queries';
import { Button, Link, Select } from '@radix-ui/themes';
import FormSelectRoot from '../components/forms/FormSelectRoot';
import { fieldErrorProps } from '../components/forms/FieldError';
import SettingsPageHeader from '../components/SettingsPageHeader';
import { eyebrowText } from '../components/Eyebrow';
import FormCard from '../components/FormCard';
import FormSection, { FormField } from '../components/FormSection';
import FormActions from '../components/FormActions';
import KeyValueList from '../components/KeyValueList';
import Notice from '../components/Notice';
import PageLoader from '../components/PageLoader';
import { apiErrorMessage } from '../utils/errors';
import { formatCalendarDate } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import PageContainer, { PageStack } from '../components/PageContainer';

const PERIODS_PATH = '/settings/budget-periods';
const BANK_CONNECTION_PATH = '/settings/import-settings';

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

const monthName = (month: number): string => MONTHS[month - 1] ?? '';

/** A month as one number, to compare and to look up. */
const monthKey = (year: number, month: number): number => year * 12 + (month - 1);

/** The years the form offers: this one and five either side. */
const yearOptions = (thisYear: number): number[] => Array.from({ length: 11 }, (_, i) => thisYear - 5 + i);

/**
 * The month the form starts on: this month, or the first one after it that has no period yet
 * (the next one to create), within the years the form offers.
 */
const firstFreeMonth = (from: CreateBudgetPeriodFormData, taken: ReadonlySet<number>, lastYear: number): CreateBudgetPeriodFormData => {
  for (let key = monthKey(from.year, from.month); key <= monthKey(lastYear, 12); key += 1) {
    if (!taken.has(key)) return { year: Math.floor(key / 12), month: (key % 12) + 1 };
  }
  return from;
};

/** The month's first and last day, as the period gets them: "Dec 1 – Dec 31, 2026". */
const monthDates = (year: number, month: number): string => {
  const pad = (n: number) => String(n).padStart(2, '0');
  // Day 0 of the next month is this month's last day.
  const lastDay = new Date(year, month, 0).getDate();
  const first = formatCalendarDate(`${year}-${pad(month)}-01`, 'en-US', { month: 'short', day: 'numeric' });
  const last = formatCalendarDate(`${year}-${pad(month)}-${pad(lastDay)}`, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return `${first} – ${last}`;
};

const header = (
  <SettingsPageHeader
    eyebrow={eyebrowText('Settings', 'Budget periods')}
    title="Create budget period"
    subtitle="Normally automatic. Use this to backfill a month."
    backPath={PERIODS_PATH}
  />
);

interface PeriodFormProps {
  /** The months that already have a period, as `monthKey`s. */
  taken: ReadonlySet<number>;
}

const PeriodForm: React.FC<PeriodFormProps> = ({ taken }) => {
  const navigate = useNavigate();
  const createPeriodMutation = useCreateManagedBudgetPeriodMutation();
  const loading = createPeriodMutation.isPending;
  const { data: budgetItems } = useBudgetItemsQuery();
  const { data: importSettings } = useImportSettingsQuery({ meta: { suppressErrorToast: true } });

  const years = yearOptions(createDefaultBudgetPeriodForm().year);
  const { handleSubmit, control, setFocus } = useForm<CreateBudgetPeriodFormData>({
    // Read once: the periods have loaded by the time this form is drawn.
    defaultValues: firstFreeMonth(createDefaultBudgetPeriodForm(), taken, years[years.length - 1] ?? createDefaultBudgetPeriodForm().year),
    resolver: zodResolver(budgetPeriodCreateSchema) as never,
  });

  const [selectedYear, selectedMonth] = useWatch({ control, name: ['year', 'month'] });
  const chosen = `${monthName(selectedMonth)} ${selectedYear}`;
  // Said as soon as the month is chosen: it is a fact about the ledger, not a typing mistake.
  const monthProblem = taken.has(monthKey(selectedYear, selectedMonth)) ? `${chosen} already has a budget period.` : null;

  const onSubmit = async (data: CreateBudgetPeriodFormData) => {
    if (taken.has(monthKey(data.year, data.month))) {
      setFocus('month');
      return;
    }
    try {
      const result = await createPeriodMutation.mutateAsync([data.year, data.month]);

      toast.success(
        `Budget period created successfully! ${result.budget_items_created} budget items created, ${result.transactions_associated} transactions associated.`
      );

      navigate(PERIODS_PATH);
    } catch (error) {
      logger.error({ err: error }, 'Failed to create budget period');
      toast.error(apiErrorMessage(error, 'Failed to create budget period'));
    }
  };

  // A period gets a line for every budget item that isn't archived (create_budget_period_with_items).
  const itemCount = budgetItems?.filter((item) => item.status !== budgetItemStatus.enum.archived).length;
  const importUser = importSettings?.settings.import_user_id?.value;
  const bankConnection = (
    <Link asChild underline="always">
      <RouterLink to={BANK_CONNECTION_PATH}>Bank connection</RouterLink>
    </Link>
  );

  return (
    <PageStack>
      <FormCard onSubmit={handleSubmit(onSubmit)}>
        <FormSection>
          <FormField label="Month" htmlFor="month" error={monthProblem}>
            <Controller
              control={control}
              name="month"
              render={({ field }) => (
                <FormSelectRoot
                  value={field.value?.toString()}
                  onValueChange={(value) => field.onChange(parseInt(value))}
                  size="3"
                >
                  <Select.Trigger id="month" ref={field.ref} {...fieldErrorProps('month', monthProblem)} />
                  <Select.Content>
                    {MONTHS.map((name, index) => {
                      const exists = taken.has(monthKey(selectedYear, index + 1));
                      return (
                        <Select.Item key={name} value={String(index + 1)} disabled={exists}>
                          {exists ? `${name} (already created)` : name}
                        </Select.Item>
                      );
                    })}
                  </Select.Content>
                </FormSelectRoot>
              )}
            />
          </FormField>
          <FormField label="Year" htmlFor="year">
            <Controller
              control={control}
              name="year"
              render={({ field }) => (
                <FormSelectRoot
                  value={field.value?.toString()}
                  onValueChange={(value) => field.onChange(parseInt(value))}
                  size="3"
                >
                  <Select.Trigger id="year" />
                  <Select.Content>
                    {years.map((year) => (
                      <Select.Item key={year} value={year.toString()}>
                        {year}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </FormSelectRoot>
              )}
            />
          </FormField>
        </FormSection>
        <FormActions>
          <Button size="3" type="submit" loading={loading}>
            Create {chosen}
          </Button>
        </FormActions>
      </FormCard>

      <KeyValueList
        title="What happens"
        labels="whole"
        items={[
          { label: 'Dates', value: monthDates(selectedYear, selectedMonth) },
          {
            label: 'Budget items',
            value:
              itemCount === undefined
                ? 'A line for each one, at its default amount'
                : `${itemCount} ${itemCount === 1 ? 'budget item' : 'budget items'}, each at its default amount`,
          },
          { label: 'Rolls over', value: 'Envelope balances from earlier months' },
          { label: 'Takes in', value: 'Transactions dated in the month that have no period yet' },
        ]}
      />

      {importSettings && !importUser ? (
        <Notice tone="warn" title="Periods are not being created automatically">
          The bank import creates a month’s period when it brings in the month’s first transaction, but only for a ledger that
          has an import user. This one has none: an organization admin can choose one in {bankConnection}.
        </Notice>
      ) : (
        <Notice tone="neutral" title="Normally automatic">
          The bank import creates a month’s period when it brings in the month’s first transaction, as long as the ledger has
          an import user. It is chosen in {bankConnection}.
        </Notice>
      )}
    </PageStack>
  );
};

const AddBudgetPeriodPage: React.FC = () => {
  const { data: budgetPeriods = EMPTY_LIST, isLoading } = useBudgetPeriodsQuery({ meta: { suppressErrorToast: true } });

  if (isLoading) {
    return (
      <PageContainer width="form">
        {header}
        <PageLoader label="Loading budget periods" />
      </PageContainer>
    );
  }

  // If the periods didn't load, the form still works: the server refuses a month that has one.
  const taken = new Set(budgetPeriods.map((period) => monthKey(period.year, period.month_number)));

  return (
    <PageContainer width="form">
      {header}
      <PeriodForm taken={taken} />
    </PageContainer>
  );
};

export default AddBudgetPeriodPage;
