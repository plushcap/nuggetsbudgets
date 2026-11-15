import type { BudgetPeriod } from '../../services/api';

/** A period's month by name alone ("December"), as a button or a sentence names the next one. */
export const periodMonth = (period: Pick<BudgetPeriod, 'year' | 'month_number'>): string =>
  new Date(period.year, period.month_number - 1).toLocaleDateString('en-US', { month: 'long' });
