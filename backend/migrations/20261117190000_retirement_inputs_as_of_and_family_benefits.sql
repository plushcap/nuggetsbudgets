-- Migration: retirement inputs' dates, and Social Security's family benefits
-- Created: 2026-11-17T19:00:00.000Z
--
-- Columns a plan reads beside its existing ones, each nullable or with a constant default (no
-- rewrite; these tables hold a few rows a household):
--
--  - retirement_plan_people: the date a person's salary and typed Social Security benefit were
--    last set (the service sets each when its value changes; the member may edit it), read for the
--    Overview's "out of date" warnings; and the age a married survivor takes the survivor benefit at
--    (60 to 70, in months; NULL: their own claim age).
--  - retirement_account_settings: the date the contributions were last set, likewise.
--  - household_people: whether a child of 18 is still in high school (a child's Social Security
--    benefit runs to 19, not 18), and a former spouse whose record may pay a divorced spouse's
--    benefit: their benefit at full retirement age, birth date, the marriage's length, the
--    divorce's date and, when they have died, the day. A person's fact, the same in every plan.
--
-- The dates of values already stored are backfilled with the row's last change: when the value
-- was last set at the latest.

ALTER TABLE public.retirement_plan_people
    ADD COLUMN salary_as_of date,
    ADD COLUMN ss_benefit_as_of date,
    ADD COLUMN ss_survivor_claim_age_months integer,
    ADD CONSTRAINT retirement_plan_people_survivor_claim_age_check CHECK (ss_survivor_claim_age_months BETWEEN 720 AND 840);

COMMENT ON COLUMN public.retirement_plan_people.salary_as_of IS 'The day annual_salary was last set (by the service when it changes, or as the member gives it): the Overview warns when it is over a year old.';
COMMENT ON COLUMN public.retirement_plan_people.ss_benefit_as_of IS 'The day the typed Social Security benefit (ss_benefit_at_fra or ss_benefit_in_payment) was last set, as salary_as_of.';
COMMENT ON COLUMN public.retirement_plan_people.ss_survivor_claim_age_months IS 'The age, in months (720 to 840), a married survivor takes the survivor benefit at after their spouse''s death; NULL: at their own claim age.';

UPDATE public.retirement_plan_people SET salary_as_of = (updated_at AT TIME ZONE 'UTC')::date WHERE annual_salary > 0;
UPDATE public.retirement_plan_people SET ss_benefit_as_of = (updated_at AT TIME ZONE 'UTC')::date WHERE ss_benefit_at_fra IS NOT NULL OR ss_benefit_in_payment IS NOT NULL;

ALTER TABLE public.retirement_account_settings
    ADD COLUMN contributions_as_of date;

COMMENT ON COLUMN public.retirement_account_settings.contributions_as_of IS 'The day the contributions (the member''s, the employer''s and the match) were last set, as retirement_plan_people.salary_as_of.';

UPDATE public.retirement_account_settings SET contributions_as_of = (updated_at AT TIME ZONE 'UTC')::date
 WHERE annual_contribution > 0 OR annual_employer_contribution > 0 OR contribution_percent IS NOT NULL OR employer_match_percent IS NOT NULL;

ALTER TABLE public.household_people
    ADD COLUMN in_high_school boolean DEFAULT false NOT NULL,
    ADD COLUMN former_spouse_benefit_at_fra numeric(12,2),
    ADD COLUMN former_spouse_birth_date date,
    ADD COLUMN former_spouse_marriage_years integer,
    ADD COLUMN former_spouse_divorce_date date,
    ADD COLUMN former_spouse_death_date date,
    ADD CONSTRAINT household_people_former_spouse_check CHECK (
        (former_spouse_benefit_at_fra IS NULL) = (former_spouse_birth_date IS NULL)
        AND (former_spouse_benefit_at_fra IS NULL) = (former_spouse_marriage_years IS NULL)
        AND (former_spouse_benefit_at_fra IS NOT NULL OR (former_spouse_divorce_date IS NULL AND former_spouse_death_date IS NULL))
        AND former_spouse_benefit_at_fra >= 0
        AND former_spouse_marriage_years BETWEEN 0 AND 100
    );

COMMENT ON COLUMN public.household_people.in_high_school IS 'A child of 18 still in high school: their Social Security child''s benefit runs to 19.';
COMMENT ON COLUMN public.household_people.former_spouse_benefit_at_fra IS 'A former spouse''s Social Security benefit at full retirement age, a month in today''s dollars; NULL: no former spouse recorded (the other former_spouse_ columns are NULL too).';
COMMENT ON COLUMN public.household_people.former_spouse_birth_date IS 'The former spouse''s birth date.';
COMMENT ON COLUMN public.household_people.former_spouse_marriage_years IS 'How long the marriage lasted, in whole years (10 or more for a divorced spouse''s benefit).';
COMMENT ON COLUMN public.household_people.former_spouse_divorce_date IS 'The day the divorce was final; NULL: more than two years ago.';
COMMENT ON COLUMN public.household_people.former_spouse_death_date IS 'The day the former spouse died; NULL: alive.';

-- === DOWN ===

ALTER TABLE public.household_people
    DROP CONSTRAINT household_people_former_spouse_check,
    DROP COLUMN former_spouse_death_date,
    DROP COLUMN former_spouse_divorce_date,
    DROP COLUMN former_spouse_marriage_years,
    DROP COLUMN former_spouse_birth_date,
    DROP COLUMN former_spouse_benefit_at_fra,
    DROP COLUMN in_high_school;

ALTER TABLE public.retirement_account_settings DROP COLUMN contributions_as_of;

ALTER TABLE public.retirement_plan_people
    DROP CONSTRAINT retirement_plan_people_survivor_claim_age_check,
    DROP COLUMN ss_survivor_claim_age_months,
    DROP COLUMN ss_benefit_as_of,
    DROP COLUMN salary_as_of;
