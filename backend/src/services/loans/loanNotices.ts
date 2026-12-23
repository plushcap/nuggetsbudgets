import { loanMilestone } from '@nuggets/shared';
import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { addDays, daysBetween } from '../../utils/calendarDate.js';
import { numericToCents } from '../../utils/money.js';
import { type LoanRow, readLoans } from './loanRows.js';

/** How long a milestone is news: one reached before it (a loan added half paid) isn't told. */
const NEWS_DAYS = 7;

/** What a `loan` notification rule judges: one active loan. */
export interface LoanSubject {
  loan: LoanRow['loan'];
  /** The delivery's subject: each milestone once, and anything else at most once a month. */
  key: string;
  facts: Record<string, string | number | boolean | null>;
}

/** The highest milestone the loan reached in the last week, in percent; 0 for none. */
function newMilestone({ loan }: LoanRow, owedBefore: number | undefined): number {
  if (loan.original_amount === null || loan.owed === null || owedBefore === undefined) return 0;
  const original = numericToCents(loan.original_amount);
  const reached = loanMilestone(original, numericToCents(loan.owed));
  return reached > loanMilestone(original, owedBefore) ? reached : 0;
}

/** Every active loan (or the one `uuid` names) with the facts a rule compares. */
export async function loadLoanSubjects(today: string, uuid?: string): Promise<LoanSubject[]> {
  const rows = await readLoans(today, { activeOnly: true, ...(uuid !== undefined && { uuid }) });
  if (rows.length === 0) return [];
  const { rows: before } = await sql<{ account_id: number; owed: string }>`
    SELECT id AS account_id, GREATEST(-calculate_account_balance_as_of(id, ${addDays(today, -NEWS_DAYS)}::date), 0) AS owed
      FROM accounts WHERE id = ANY(${rows.map((row) => row.account_id)}::int[])
  `.execute(getDb());
  const owedBefore = new Map(before.map((account) => [account.account_id, numericToCents(account.owed)]));

  return rows.map((row): LoanSubject => {
    const { loan } = row;
    const milestone = newMilestone(row, owedBefore.get(row.account_id));
    return {
      loan,
      key: milestone > 0 ? `loan:${loan.uuid}:${milestone}` : `loan:${loan.uuid}:${today.slice(0, 7)}`,
      facts: {
        name: loan.name,
        owed: loan.owed,
        percent_paid: loan.paid_percent,
        new_milestone: milestone,
        paid_off: loan.paid_off,
        months_left: loan.paid_off ? 0 : (loan.outlook?.months ?? null),
        payment_covers_interest: loan.outlook?.covers_interest ?? true,
        days_since_balance_update: loan.account.balance_as_of === null ? null : daysBetween(loan.account.balance_as_of, today),
      },
    };
  });
}
