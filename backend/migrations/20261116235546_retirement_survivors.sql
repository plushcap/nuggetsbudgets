-- Migration: retirement survivors
-- Created: 2026-11-16T23:55:46.053Z
--
-- What a retirement plan needs to model a death in the household:
--
--  - retirement_plan_people.death_age_years: the age a person dies at, a scenario's lever for
--    an early death; NULL is their planning age (the projection has them die at the end of the
--    year they reach it).
--  - retirement_cash_flows.survivor_percent: the share of a pension or annuity that goes on after
--    its owner's death (a joint-and-survivor option); NULL is none for one with an owner.
--
-- Two nullable columns, no default: no rewrite. The survivor spending share is a key of the
-- plan's settings document (survivor_spending_percent), not a column.

ALTER TABLE public.retirement_plan_people
    ADD COLUMN death_age_years integer,
    ADD CONSTRAINT retirement_plan_people_death_age_check CHECK (death_age_years BETWEEN 0 AND 120);

COMMENT ON COLUMN public.retirement_plan_people.death_age_years IS 'The age they die at, in years (the end of the year they reach it); NULL is their planning age.';

ALTER TABLE public.retirement_cash_flows
    ADD COLUMN survivor_percent numeric(5,2),
    ADD CONSTRAINT retirement_cash_flows_survivor_percent_check CHECK (survivor_percent BETWEEN 0 AND 100);

COMMENT ON COLUMN public.retirement_cash_flows.survivor_percent IS 'For a pension or annuity: the share, in percent, paid on after its owner''s death; NULL is none.';

-- === DOWN ===

ALTER TABLE public.retirement_cash_flows DROP COLUMN survivor_percent;
ALTER TABLE public.retirement_plan_people DROP COLUMN death_age_years;
