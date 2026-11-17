-- Migration: retirement scenario rows keep no person they don't override
-- Created: 2026-11-17T13:57:09.000Z
--
-- A scenario's spending row, or its change of a base cash flow, overrides only the fields it lists
-- in overridden_fields; its other columns are never read (the base row's are). They held the
-- values the row was last written with, so a person named there (a milestone, a cash flow's start,
-- end or owner) stayed referenced after the base moved off them, and deleting the person was
-- refused as "in use" with no page showing where. A write now stores neutral values in the
-- person-naming groups a scenario row doesn't override (neutralizeScenarioRow in @nuggets/shared):
-- this does the same to the rows already written.
--
--  - retirement_spending_items, a scenario's row not overriding its fate: continues, with no
--    percent or milestone;
--  - retirement_cash_flows, a scenario's change of a base flow: a start it doesn't override is
--    now, an end never, an owner none.
--
-- Data only, a few rows a household; nothing reads the cleared values.

UPDATE public.retirement_spending_items r
   SET fate = 'continues', change_percent = NULL, milestone_kind = NULL, milestone_person_id = NULL,
       milestone_age_years = NULL, milestone_date = NULL
  FROM public.retirement_plans p
 WHERE p.tenant_id = r.tenant_id AND p.id = r.plan_id AND p.parent_plan_id IS NOT NULL
   AND NOT ('fate' = ANY (r.overridden_fields))
   AND (r.fate <> 'continues' OR r.milestone_kind IS NOT NULL OR r.change_percent IS NOT NULL);

UPDATE public.retirement_cash_flows
   SET start_kind = 'now', start_person_id = NULL, start_age_years = NULL, start_date = NULL
 WHERE overrides_cash_flow_id IS NOT NULL AND NOT ('start_kind' = ANY (overridden_fields))
   AND (start_kind <> 'now' OR start_person_id IS NOT NULL OR start_age_years IS NOT NULL OR start_date IS NOT NULL);

UPDATE public.retirement_cash_flows
   SET end_kind = 'never', end_person_id = NULL, end_age_years = NULL, end_date = NULL
 WHERE overrides_cash_flow_id IS NOT NULL AND NOT ('end_kind' = ANY (overridden_fields))
   AND (end_kind <> 'never' OR end_person_id IS NOT NULL OR end_age_years IS NOT NULL OR end_date IS NOT NULL);

UPDATE public.retirement_cash_flows
   SET owner_person_id = NULL
 WHERE overrides_cash_flow_id IS NOT NULL AND NOT ('owner_person_id' = ANY (overridden_fields))
   AND owner_person_id IS NOT NULL;

-- === DOWN ===

-- Nothing to undo: the cleared columns are never read (a scenario row's fields it doesn't
-- override are the base row's), and the values they held aren't kept anywhere.
SELECT 1;
