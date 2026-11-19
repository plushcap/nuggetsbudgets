-- Migration: how long a plan covers a child's or dependent's healthcare
-- Created: 2026-11-18T21:00:00.000Z
--
-- retirement_plan_people.healthcare_cover_until_age: the age, in years (0 to 30), a child or
-- dependent in the plan is covered until: the plan buys them a Marketplace premium from the month
-- the household's employer cover ends to the month before they reach it. NULL is 26, the age the
-- ACA lets a child stay on a parent's plan to. Read only for a child or dependent; a scenario can
-- override it like the person's other fields. Nullable with no default: no rewrite.
--
-- healthcare_included now covers a child or dependent too: its comment says so.

ALTER TABLE public.retirement_plan_people
    ADD COLUMN healthcare_cover_until_age integer,
    ADD CONSTRAINT retirement_plan_people_cover_until_age_check CHECK (healthcare_cover_until_age BETWEEN 0 AND 30);

COMMENT ON COLUMN public.retirement_plan_people.healthcare_cover_until_age IS 'The age, in years (0 to 30), the plan covers a child or dependent until (a Marketplace premium from the end of the household''s employer cover); NULL: 26.';

COMMENT ON COLUMN public.retirement_plan_people.healthcare_included IS 'Whether the plan buys the person healthcare: an adult after work (a Marketplace premium before 65, then Medicare); a child or dependent a Marketplace premium once no adult works, to healthcare_cover_until_age.';

-- === DOWN ===

COMMENT ON COLUMN public.retirement_plan_people.healthcare_included IS 'Whether the plan buys the person healthcare after work (a Marketplace premium before 65, then Medicare).';

ALTER TABLE public.retirement_plan_people
    DROP CONSTRAINT retirement_plan_people_cover_until_age_check,
    DROP COLUMN healthcare_cover_until_age;
