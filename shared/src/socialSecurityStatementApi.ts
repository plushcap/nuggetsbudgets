import { z } from 'zod';
import { ADULT_RELATIONSHIPS, type HouseholdRelationship } from './retirementModel.js';

/**
 * A household person's SSA Statement: POST/GET/DELETE /api/household-people/:uuid/social-security-statement.
 * The server parses the Statement data XML (my Social Security → "Download Statement data") and
 * keeps what the plan needs: the statement's date, the birth date on it, SSA's estimates and the
 * earnings record. Never the name on it, nor the file.
 */

/** Who may have a statement: the adults a plan pays Social Security to. Children's benefits aren't modelled. */
export const SS_STATEMENT_RELATIONSHIPS: readonly HouseholdRelationship[] = ADULT_RELATIONSHIPS;
export const takesSocialSecurityStatement = (relationship: HouseholdRelationship): boolean => SS_STATEMENT_RELATIONSHIPS.includes(relationship);

/** The largest statement file taken, in bytes (a real one is about 10 KB). */
export const SS_STATEMENT_MAX_BYTES = 1024 * 1024;

/** A statement older than this, in days, is worth replacing: SSA posts a year's earnings each year. */
export const SS_STATEMENT_STALE_DAYS = 365;

/** The JSON body form of an upload (the MCP tool's): the file's text. A browser sends the file itself (multipart, field `file`). */
export const socialSecurityStatementUploadSchema = z.object({
  xml: z
    .string({ error: 'xml must be the Statement data file’s text' })
    .min(1, 'xml must be the Statement data file’s text')
    .max(SS_STATEMENT_MAX_BYTES, 'The statement file is too large: a Statement data file is about 10 KB.'),
});
export type SocialSecurityStatementUpload = z.infer<typeof socialSecurityStatementUploadSchema>;

const wholeCents = z.number().int().nonnegative();
const storedEstimate = z.object({ age_months: z.number().int(), monthly_cents: wholeCents });

/** The stored `estimates` document: SSA's figures in cents (whole dollars, as given). */
export const socialSecurityStatementEstimatesSchema = z.object({
  by_age: z.array(storedEstimate),
  early: storedEstimate.nullable(),
  delayed: storedEstimate.nullable(),
  disability_cents: wholeCents.nullable(),
  death_benefit_cents: wholeCents.nullable(),
  survivors: z.object({
    child_cents: wholeCents.nullable(),
    family_cents: wholeCents.nullable(),
    retired_spouse_cents: wholeCents.nullable(),
    spouse_with_child_cents: wholeCents.nullable(),
  }),
});
export type SocialSecurityStatementEstimates = z.infer<typeof socialSecurityStatementEstimatesSchema>;

/** The stored `earnings` document: a year's Social Security (FICA) and Medicare earnings, decimal text; null where it isn't posted. */
export const socialSecurityStatementEarningsSchema = z.array(
  z.object({ year: z.number().int(), fica: z.string().nullable(), medicare: z.string().nullable() }),
);
export type SocialSecurityStatementEarnings = z.infer<typeof socialSecurityStatementEarningsSchema>;

/** An estimate as answered: the age in months and the amount a month, in dollars. */
export interface SocialSecurityEstimateAnswer {
  age_months: number;
  monthly: string;
}

/** The statement as GET answers it (`statement: null` when the person has none). Amounts are dollars, a month. */
export interface SocialSecurityStatementAnswer {
  uuid: string;
  person_uuid: string;
  statement_date: string;
  /** Whole days since the statement's date, by the household's today. */
  age_days: number;
  /** Older than {@link SS_STATEMENT_STALE_DAYS}: worth a new one. */
  stale: boolean;
  /** The date of birth on the statement; null when it had none. */
  birth_date: string | null;
  /** Whether it is the person's (null when the statement had none). The plan uses the person's either way. */
  birth_date_matches: boolean | null;
  full_retirement_age_months: number | null;
  /** SSA's estimate at full retirement age: it assumes work continues at the latest year's earnings until then. */
  full_retirement_estimate: string | null;
  estimates: {
    by_age: SocialSecurityEstimateAnswer[];
    early: SocialSecurityEstimateAnswer | null;
    delayed: SocialSecurityEstimateAnswer | null;
    disability: string | null;
    death_benefit: string | null;
    survivors: { child: string | null; family: string | null; retired_spouse: string | null; spouse_with_child: string | null };
  };
  earnings: { year: number; fica: string | null; medicare: string | null }[];
  /** Our computation from the earnings record (socialSecurityEarnings.ts). */
  computed: {
    /** Credits from the posted years. */
    credits: number;
    /** At least 40 credits. */
    insured: boolean;
    /** The statement's own assumption, worked out by the statute's formula with the figures in effect on the statement's date: to compare with SSA's. */
    statement_assumption_benefit: string;
    /** (ours − SSA's) ÷ SSA's, in percent; null without an SSA estimate. */
    difference_percent: number | null;
    /** More than 2% apart. */
    differs: boolean;
  };
  created_at: string;
  updated_at: string;
}

export interface SocialSecurityStatementGetAnswer {
  statement: SocialSecurityStatementAnswer | null;
}
