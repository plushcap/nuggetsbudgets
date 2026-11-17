-- Migration: retirement plan inputs for an honest headline
-- Created: 2026-11-17T17:00:00.000Z
--
-- Columns a plan reads beside its existing ones, each nullable or with a constant default (no
-- rewrite; these tables hold a few rows a household):
--
--  - retirement_plan_people: a Social Security benefit already in payment (paid as typed), and the
--    plan's own healthcare for the person after work: whether it buys any, and each premium a
--    month in place of the default (NULL: the national averages, retirementHealthcare.ts).
--  - retirement_account_settings: the member's contribution as a percent of salary (in place of
--    the amount), and an employer match: a percent of the member's money, on the part up to a
--    percent of the salary.
--  - retirement_spending_items: a fate that ends when a loan is paid off (milestone_kind
--    'loan_payoff', the loan's account in milestone_account_id), and whether the item's one-off
--    months count in its actual figure.

ALTER TABLE public.retirement_plan_people
    ADD COLUMN ss_benefit_in_payment numeric(12,2),
    ADD COLUMN healthcare_included boolean DEFAULT true NOT NULL,
    ADD COLUMN healthcare_pre65_monthly numeric(12,2),
    ADD COLUMN healthcare_medicare_monthly numeric(12,2),
    ADD CONSTRAINT retirement_plan_people_ss_in_payment_check CHECK (ss_benefit_in_payment >= 0),
    ADD CONSTRAINT retirement_plan_people_healthcare_check CHECK (healthcare_pre65_monthly >= 0 AND healthcare_medicare_monthly >= 0);

COMMENT ON COLUMN public.retirement_plan_people.ss_benefit_in_payment IS 'A Social Security benefit already being paid, a month in today''s dollars: paid as typed from the plan''s start, in place of the benefit at full retirement age.';
COMMENT ON COLUMN public.retirement_plan_people.healthcare_included IS 'Whether the plan buys the person healthcare after work (a Marketplace premium before 65, then Medicare).';
COMMENT ON COLUMN public.retirement_plan_people.healthcare_pre65_monthly IS 'The Marketplace premium a month before 65, today''s dollars; NULL: the national benchmark for their age.';
COMMENT ON COLUMN public.retirement_plan_people.healthcare_medicare_monthly IS 'Medicare''s cost a month from 65 (Part B, Part D, Medigap), today''s dollars; NULL: the national figures.';

ALTER TABLE public.retirement_account_settings
    ADD COLUMN contribution_percent numeric(5,2),
    ADD COLUMN employer_match_percent numeric(6,2),
    ADD COLUMN employer_match_limit_percent numeric(5,2),
    ADD CONSTRAINT retirement_account_settings_contribution_percent_check CHECK (contribution_percent BETWEEN 0 AND 100),
    ADD CONSTRAINT retirement_account_settings_match_check CHECK (
        (employer_match_percent IS NULL) = (employer_match_limit_percent IS NULL)
        AND employer_match_percent BETWEEN 0 AND 200 AND employer_match_limit_percent BETWEEN 0 AND 100
    );

COMMENT ON COLUMN public.retirement_account_settings.contribution_percent IS 'The member''s own contribution as a percent of the owner''s salary, in place of annual_contribution (NULL: the amount).';
COMMENT ON COLUMN public.retirement_account_settings.employer_match_percent IS 'An employer match: this percent of the member''s contribution, on the part of it up to employer_match_limit_percent of the salary; on top of annual_employer_contribution.';
COMMENT ON COLUMN public.retirement_account_settings.employer_match_limit_percent IS 'The salary percent the employer matches up to (6 in "50% up to 6%").';

ALTER TABLE public.retirement_spending_items
    ADD COLUMN milestone_account_id integer,
    ADD COLUMN include_one_offs boolean DEFAULT false NOT NULL,
    DROP CONSTRAINT retirement_spending_items_milestone_kind_check,
    ADD CONSTRAINT retirement_spending_items_milestone_kind_check CHECK (((milestone_kind)::text = ANY (ARRAY[('retirement'::character varying)::text, ('person_age'::character varying)::text, ('date'::character varying)::text, ('loan_payoff'::character varying)::text]))),
    DROP CONSTRAINT retirement_spending_items_milestone_fields_check,
    ADD CONSTRAINT retirement_spending_items_milestone_fields_check CHECK (
        CASE milestone_kind
            WHEN 'retirement' THEN milestone_age_years IS NULL AND milestone_date IS NULL AND milestone_account_id IS NULL
            WHEN 'person_age' THEN milestone_person_id IS NOT NULL AND milestone_age_years IS NOT NULL AND milestone_date IS NULL AND milestone_account_id IS NULL
            WHEN 'date' THEN milestone_date IS NOT NULL AND milestone_person_id IS NULL AND milestone_age_years IS NULL AND milestone_account_id IS NULL
            WHEN 'loan_payoff' THEN milestone_account_id IS NOT NULL AND milestone_person_id IS NULL AND milestone_age_years IS NULL AND milestone_date IS NULL
            ELSE milestone_person_id IS NULL AND milestone_age_years IS NULL AND milestone_date IS NULL AND milestone_account_id IS NULL
        END
    ),
    ADD CONSTRAINT retirement_spending_items_milestone_account_id_fkey FOREIGN KEY (tenant_id, milestone_account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE CASCADE;

CREATE INDEX idx_retirement_spending_items_milestone_account_id ON public.retirement_spending_items USING btree (milestone_account_id);

COMMENT ON COLUMN public.retirement_spending_items.milestone_account_id IS 'For a loan_payoff milestone: the loan''s account; the item ends the month its balance is paid off at the pace it fell over the last 12 months. Deleting the account deletes the row (the default fate applies again).';
COMMENT ON COLUMN public.retirement_spending_items.include_one_offs IS 'Whether the item''s one-off months (over 3 times its median month and $500) count in its actual figure; they are left out by default.';

-- === DOWN ===

DROP INDEX public.idx_retirement_spending_items_milestone_account_id;
DELETE FROM public.retirement_spending_items WHERE milestone_kind = 'loan_payoff';
ALTER TABLE public.retirement_spending_items
    DROP CONSTRAINT retirement_spending_items_milestone_account_id_fkey,
    DROP CONSTRAINT retirement_spending_items_milestone_fields_check,
    DROP CONSTRAINT retirement_spending_items_milestone_kind_check,
    DROP COLUMN include_one_offs,
    DROP COLUMN milestone_account_id,
    ADD CONSTRAINT retirement_spending_items_milestone_kind_check CHECK (((milestone_kind)::text = ANY (ARRAY[('retirement'::character varying)::text, ('person_age'::character varying)::text, ('date'::character varying)::text]))),
    ADD CONSTRAINT retirement_spending_items_milestone_fields_check CHECK (
        CASE milestone_kind
            WHEN 'retirement' THEN milestone_age_years IS NULL AND milestone_date IS NULL
            WHEN 'person_age' THEN milestone_person_id IS NOT NULL AND milestone_age_years IS NOT NULL AND milestone_date IS NULL
            WHEN 'date' THEN milestone_date IS NOT NULL AND milestone_person_id IS NULL AND milestone_age_years IS NULL
            ELSE milestone_person_id IS NULL AND milestone_age_years IS NULL AND milestone_date IS NULL
        END
    );

ALTER TABLE public.retirement_account_settings
    DROP CONSTRAINT retirement_account_settings_match_check,
    DROP CONSTRAINT retirement_account_settings_contribution_percent_check,
    DROP COLUMN employer_match_limit_percent,
    DROP COLUMN employer_match_percent,
    DROP COLUMN contribution_percent;

ALTER TABLE public.retirement_plan_people
    DROP CONSTRAINT retirement_plan_people_healthcare_check,
    DROP CONSTRAINT retirement_plan_people_ss_in_payment_check,
    DROP COLUMN healthcare_medicare_monthly,
    DROP COLUMN healthcare_pre65_monthly,
    DROP COLUMN healthcare_included,
    DROP COLUMN ss_benefit_in_payment;
