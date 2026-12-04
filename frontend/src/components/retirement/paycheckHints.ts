import {
  contributionLimitOfSubtype,
  type RetirementModelAccountMeta,
  type RetirementModelAnswer,
  type RetirementPaycheckContributionYear,
  type RetirementPaycheckHint,
  type RetirementPaycheckJob,
} from '@nuggets/shared';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { centsToAmount } from '../../utils/currency';
import { projectedMoney } from './retirementText';
import { mediumDate } from '../../utils/dateUtils';

/**
 * The paycheck hints (the model answer's `paycheck_hints`) as the tabs show them: a person's pay
 * a year now (their current jobs' run rates, bonuses once) beside their salary, this year's
 * deferrals and match beside a workplace plan, and the premiums taken from their pay now on
 * Healthcare. Hints only: the plan's figures are its own.
 */

/** A person's hint, or null when they have no paychecks. */
export const paycheckHintOf = (answer: Pick<RetirementModelAnswer, 'paycheck_hints'>, personUuid: string | null): RetirementPaycheckHint | null =>
  personUuid === null ? null : (answer.paycheck_hints.find((hint) => hint.person_uuid === personUuid) ?? null);

/** This year's deferrals from a person's paychecks, as a workplace plan shows them. */
export type PaycheckDeferrals = NonNullable<RetirementPaycheckHint['deferrals']>;

/** What a person's paychecks say for a workplace plan: this year's deferrals and match, and last year's and this year's money by source. */
export type WorkplacePaychecks = Pick<RetirementPaycheckHint, 'deferrals' | 'contributions_by_year'>;

/**
 * A workplace plan's owner's paychecks, across every such plan of theirs (one limit): for a
 * 401(k), 403(b), TSP or the like (contributionLimitOfSubtype), not a 457(b), whose limit is a
 * separate one; null for another kind of account, a joint one, or an owner whose paychecks say
 * nothing of it (none this year, and no money into a plan last year or this).
 */
export function workplacePaychecks(answer: Pick<RetirementModelAnswer, 'paycheck_hints'>, meta: Pick<RetirementModelAccountMeta, 'subtype' | 'owner_person_uuid'>): WorkplacePaychecks | null {
  if (contributionLimitOfSubtype(meta.subtype) !== 'workplace' || /457/.test(meta.subtype ?? '')) return null;
  const hint = paycheckHintOf(answer, meta.owner_person_uuid);
  return hint && (hint.deferrals !== null || hint.contributions_by_year.length > 0) ? hint : null;
}

/**
 * A year of a person's money into workplace plans, by source, in words: "2025: pre-tax $24,000,
 * Roth $7,500, after-tax $38,000"; this year's says how far it runs: "2026 to Dec 4: …".
 */
export function contributionYearText(year: RetirementPaycheckContributionYear, today: string): string {
  const when = year.year === Number(today.slice(0, 4)) ? `${year.year} to ${mediumDate(year.through)}` : String(year.year);
  return `${when}: pre-tax ${projectedMoney(year.pretax_cents)}, Roth ${projectedMoney(year.roth_cents)}, after-tax ${projectedMoney(year.after_tax_cents)}`;
}

/** A year's pay from paychecks as a salary, in whole dollars (the form's figure); null when there is none. */
export const salaryFromPaychecks = (hint: Pick<RetirementPaycheckHint, 'earnings'>): number | null =>
  hint.earnings.annual_cents === null ? null : Math.round(hint.earnings.annual_cents / 100);

const SCHEDULE_TEXT: Readonly<Record<number, string>> = { 52: 'every week', 26: 'every two weeks', 24: 'twice a month', 13: 'every four weeks', 12: 'monthly' };

/** How often a job pays, in words: "every two weeks", "twice a month", "9 times a year". */
export const scheduleText = (paychecksAYear: number): string => SCHEDULE_TEXT[paychecksAYear] ?? `${paychecksAYear} times a year`;

/** Money with its cents: "$1,923.08". */
const exactMoney = (cents: number): string => ledgerMoney(centsToAmount(cents));

/**
 * One job as a year's pay counts it: "Acme Corp: $2,000.00 a payday, every two weeks"; one not
 * counted, and why: "Beta LLC: one paycheck so far, not counted yet", "Old Co: last paid
 * Mar 3, 2026, not counted".
 */
export function jobText(job: RetirementPaycheckJob): string {
  const name = job.employer.name;
  if (!job.current) return `${name}: last paid ${mediumDate(job.last_pay_date)}, not counted`;
  if (job.regular_per_payday_cents !== null && job.paychecks_a_year !== null) return `${name}: ${exactMoney(job.regular_per_payday_cents)} a payday, ${scheduleText(job.paychecks_a_year)}`;
  if (job.regular_paydays === 1) return `${name}: one paycheck so far, not counted yet`;
  return `${name}: bonuses or commissions only`;
}

/** A hint's bonuses, commissions and other earnings, as a year's pay adds them: "$3,000 of bonuses and commissions in the last 12 months, once"; null with none. */
export function irregularText(hint: Pick<RetirementPaycheckHint, 'earnings'>): string | null {
  return hint.earnings.irregular_cents > 0 ? `${projectedMoney(hint.earnings.irregular_cents)} of bonuses and commissions in the last 12 months, once` : null;
}

/**
 * How a year's pay from paychecks is worked out, as a sentence: each current job's pay a payday
 * at how often it pays, the bonuses once, and the jobs left out. Without a year's pay, why not.
 */
export function salaryBasisLine(hint: RetirementPaycheckHint): string {
  const { earnings } = hint;
  if (earnings.annual_cents === null) {
    if (earnings.unavailable === 'one_paycheck') return 'One paycheck so far: how often it pays isn’t known yet.';
    if (earnings.unavailable === 'no_regular_pay') return 'Only bonuses or commissions so far, with no regular pay to run on.';
    return `No recent paycheck: the last was on ${mediumDate(hint.last_pay_date)}.`;
  }
  const parts = [...hint.jobs.map(jobText), irregularText(hint)].filter((part): part is string => part !== null);
  return `Pay now, a year: ${parts.join('; ')}.`;
}

/** A year's pay in a few words, for Spending's list: "Acme Corp every two weeks and Beta LLC monthly, with $3,000 of bonuses and commissions once". */
export function annualSummary(hint: RetirementPaycheckHint): string {
  const counted = hint.jobs.flatMap((job) => (job.current && job.regular_annual_cents !== null && job.paychecks_a_year !== null ? [`${job.employer.name} ${scheduleText(job.paychecks_a_year)}`] : []));
  const irregular = hint.earnings.irregular_cents > 0 ? `with ${projectedMoney(hint.earnings.irregular_cents)} of bonuses and commissions once` : null;
  return [counted.join(' and '), irregular].filter((part) => part !== null && part !== '').join(', ');
}

/** This year's deferrals against the limit: "$12,000 of $32,500 (2026's limit, with the $8,000 catch-up)". */
export function deferralsText(deferrals: PaycheckDeferrals): string {
  const limit = deferrals.limit_year === deferrals.year ? `${deferrals.year}’s limit` : `the limit, from ${deferrals.limit_year}’s table`;
  const catchUp = deferrals.catch_up_cents > 0 ? `, with the ${projectedMoney(deferrals.catch_up_cents)} catch-up` : '';
  return `${projectedMoney(deferrals.total_cents)} of ${projectedMoney(deferrals.limit_cents)} (${limit}${catchUp})`;
}

/**
 * The premiums taken from a person's pay now, by the ledger's own premium categories (those that
 * count as a health premium), each in words, as Healthcare lists them under the figure: "Medical
 * $210.00", "Dental $30.00". None with one category or fewer: the figure says it all.
 */
export function premiumsByCategory(premiums: NonNullable<RetirementPaycheckHint['premiums']>): { uuid: string; text: string }[] {
  const parts = premiums.by_category.filter((category) => category.monthly_cents !== 0);
  return parts.length > 1 ? parts.map((category) => ({ uuid: category.uuid, text: `${category.name} ${exactMoney(category.monthly_cents)}` })) : [];
}
