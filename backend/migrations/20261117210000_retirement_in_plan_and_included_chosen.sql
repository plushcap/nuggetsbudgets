-- Migration: a plan person kept but out of the plan, and an account's inclusion as a choice
-- Created: 2026-11-17T21:00:00.000Z
--
-- Two columns with constant defaults (no rewrite; these tables hold a few rows a household):
--
--  - retirement_plan_people.in_plan: whether the plan models the person. Taking someone out of
--    the plan used to delete their row, and with it their salary, benefit and ages; now it sets
--    this false and keeps them, so putting them back restores them. A scenario overrides it like
--    any other field. Every existing row is a person in the plan: true.
--  - retirement_account_settings.included_chosen: whether the row's `included` is the plan's own
--    choice. Any write of an account's settings stores a row, so a row saved only for its
--    contributions repeated the account's default inclusion, and became a "choice" once the
--    default changed (the account hidden or shown): it then outranked other accounts at the
--    40-account limit, or kept the old value. Now a row whose `included` isn't chosen follows the
--    account's default, as no row would.
--
-- The backfill of included_chosen for the rows already stored: a base plan's row is a choice where
-- its `included` differs from the default the database can work out (not closed, not hidden, and
-- a tax treatment set other than 'none'). Where the account has no tax treatment set, the default
-- rests on the account's type (the app's suggested treatment), which SQL doesn't work out: those
-- rows are marked chosen, so they keep reading their stored value, as they do today. A scenario's
-- row says its choice in overridden_fields, so it stays false.

ALTER TABLE public.retirement_plan_people
    ADD COLUMN in_plan boolean DEFAULT true NOT NULL;

COMMENT ON COLUMN public.retirement_plan_people.in_plan IS 'Whether the plan models the person; false keeps their figures out of the plan, for putting them back. A scenario overrides it as any field (overridden_fields).';

ALTER TABLE public.retirement_account_settings
    ADD COLUMN included_chosen boolean DEFAULT false NOT NULL;

COMMENT ON COLUMN public.retirement_account_settings.included_chosen IS 'Whether included is the plan''s own choice (sent unlike the account''s default); false: the row follows the account''s default inclusion, as no row would.';

UPDATE public.retirement_account_settings s
   SET included_chosen = true
  FROM public.accounts a, public.retirement_plans p
 WHERE a.id = s.account_id
   AND p.id = s.plan_id
   AND p.parent_plan_id IS NULL
   AND (a.tax_treatment IS NULL
        OR s.included IS DISTINCT FROM (NOT a.close_account AND NOT a.hide_account AND a.tax_treatment <> 'none'));

-- === DOWN ===

ALTER TABLE public.retirement_account_settings DROP COLUMN included_chosen;

ALTER TABLE public.retirement_plan_people DROP COLUMN in_plan;
