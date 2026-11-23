import {
  CONTRIBUTION_DESCRIPTION,
  CONTRIBUTION_SOURCE_WORDS,
  NOT_BASIS_DESCRIPTION,
  NOT_CONTRIBUTION_DESCRIPTION,
  splitCents,
  transactionType,
  type BasisSource,
  type EmployerContributionTreatment,
} from '@nuggets/shared';
import { numericToCents } from '../../utils/money.js';

/**
 * A workplace plan's deposit by its sources. A payroll deposit is the member's deferral and the
 * employer's money together, and the feed doesn't say which is which: the base plan's settings
 * for the account say what each pays in a year, so the deposit is split first in proportion to
 * those, then the member's part by their contribution split and the employer's by its treatment
 * (pre-tax money is source `employer`; an employer's Roth money is Roth basis, source `roth`).
 * Without settings that say both, the whole deposit is split by the member's split, as before
 * anything was known, and the entries ask a member to confirm.
 */

/** What the member and the employer pay into the account in a year, in cents, and where the employer's goes. */
export interface PlanContributions {
  memberCents: number;
  employerCents: number;
  employerTreatment: EmployerContributionTreatment;
}

/** The plan settings row's fields this reads (retirement_account_settings, as stored). */
export interface ContributionSettings {
  annual_contribution: string;
  contribution_percent: string | null;
  annual_employer_contribution: string;
  employer_match_percent: string | null;
  employer_match_limit_percent: string | null;
  employer_contribution_treatment: string;
}

/**
 * The yearly amounts the settings say, as the plan reads them: the member's percent of the
 * owner's salary (else the amount), the employer's amount plus the match (its percent of the
 * member's money, on the part up to its limit's percent of the salary). Null when a percent or a
 * match needs a salary the plan doesn't have.
 */
export function expectedYearly(settings: ContributionSettings, salaryCents: number | null): PlanContributions | null {
  let member: number;
  if (settings.contribution_percent !== null) {
    if (salaryCents === null) return null;
    member = Math.round((salaryCents * Number(settings.contribution_percent)) / 100);
  } else {
    member = numericToCents(settings.annual_contribution);
  }
  let employer = numericToCents(settings.annual_employer_contribution);
  if (settings.employer_match_percent !== null && settings.employer_match_limit_percent !== null && Number(settings.employer_match_percent) > 0) {
    if (salaryCents === null) return null;
    const matched = Math.min(member, Math.round((salaryCents * Number(settings.employer_match_limit_percent)) / 100));
    employer += Math.round((matched * Number(settings.employer_match_percent)) / 100);
  }
  return { memberCents: member, employerCents: employer, employerTreatment: settings.employer_contribution_treatment === 'roth' ? 'roth' : 'traditional' };
}

/** `cents` split by the fractions, the remainder on the largest part (splitCents); zero parts left out. */
export function splitBySource(cents: number, parts: readonly [BasisSource, number][]): [BasisSource, number][] {
  const shares = splitCents(cents, parts.map(([, fraction]) => ['traditional', fraction] as const));
  return parts.map(([source], i): [BasisSource, number] => [source, shares[i] ?? 0]).filter(([, share]) => share !== 0);
}

/**
 * A deposit of `cents` by source: the employer's share of what the year pays in (its treatment's
 * source), the rest the member's by `memberSplit`; the same source's pieces added together. With no
 * plan amounts to read, the whole by `memberSplit`, to confirm.
 */
export function depositParts(cents: number, memberSplit: readonly [BasisSource, number][], plan: PlanContributions | null): { parts: [BasisSource, number][]; confirm: boolean } {
  if (!plan || plan.memberCents + plan.employerCents <= 0) return { parts: splitBySource(cents, memberSplit), confirm: true };
  const employerCents = Math.round((cents * plan.employerCents) / (plan.memberCents + plan.employerCents));
  const pieces: [BasisSource, number][] = [...splitBySource(cents - employerCents, memberSplit)];
  if (employerCents !== 0) pieces.push([plan.employerTreatment === 'roth' ? 'roth' : 'employer', employerCents]);
  const merged = new Map<BasisSource, number>();
  for (const [source, share] of pieces) merged.set(source, (merged.get(source) ?? 0) + share);
  return { parts: [...merged.entries()].filter(([, share]) => share !== 0), confirm: false };
}

/** A deposit as the tagger reads it, to tell a contribution. */
export interface DepositText {
  type: string;
  counterpart_account_id: number | null;
  description: string | null;
  import_description: string | null;
}

/**
 * Whether a deposit says it is an ordinary contribution, which the plan's split (or the source
 * it names) may tag: an allowlist. Not a side of a transfer (a rollover from another plan, money
 * moved in); a description that says contribution (CONTRIBUTION_DESCRIPTION: contribution,
 * payroll, deferral, match, the employer's) or names a source (Roth, pre-tax, after-tax); and none
 * that says anything else besides (a rollover, a transfer, an exchange, a conversion, a
 * recharacterization, a loan, earnings, an adjustment, a reversal, a forfeiture, a redeposit, a
 * matching gift, a market move, investment income, a fee). Anything else is left for a member (or
 * a rule) to say. A savings move is a transfer here: money moved in, which a member tags.
 */
export function ordinaryContribution(tx: DepositText): boolean {
  if (tx.counterpart_account_id !== null || tx.type === transactionType.enum.transfer || tx.type === transactionType.enum['savings move']) return false;
  const texts = [tx.description, tx.import_description].filter((text): text is string => !!text);
  const says = (text: string) => CONTRIBUTION_DESCRIPTION.test(text) || CONTRIBUTION_SOURCE_WORDS.some(([, words]) => words.test(text));
  if (!texts.some(says)) return false;
  return texts.every((text) => !NOT_BASIS_DESCRIPTION.test(text) && !NOT_CONTRIBUTION_DESCRIPTION.test(text));
}

/**
 * The one source a contribution's description names, or null (none, or two of the member's):
 * Roth, after-tax, pre-tax, or the employer's money (a match, profit sharing, safe harbor, a
 * nonelective contribution, a true-up), which goes in as the plan says the employer's does
 * (source `employer`, or `roth` for an employer's Roth money). The employer's words win over Roth
 * ("Roth Employer Match": the employer's money).
 */
/** Whether a description names the employer's money (a match, profit sharing, safe harbor, a nonelective contribution, a true-up). */
export const namesEmployer = (texts: readonly (string | null)[]): boolean =>
  texts.some((text) => !!text && CONTRIBUTION_SOURCE_WORDS.some(([source, words]) => source === 'employer_money' && words.test(text)));

export function namedSource(texts: readonly (string | null)[], employerTreatment: EmployerContributionTreatment): BasisSource | null {
  const named = new Set<BasisSource | 'employer_money'>();
  for (const text of texts) {
    if (!text) continue;
    for (const [source, words] of CONTRIBUTION_SOURCE_WORDS) if (words.test(text)) named.add(source);
  }
  if (named.has('employer_money')) return employerTreatment === 'roth' ? 'roth' : 'employer';
  if (named.size !== 1) return null;
  return [...named][0] as BasisSource;
}
