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
-- its `included` differs from the account's default inclusion (defaultAccountIncluded in
-- @nuggets/shared: not closed, not hidden, and a tax treatment other than 'none', the account's
-- own or, where it has none set, the one suggested from its type). The suggestion is worked out
-- here as suggestedTaxTreatment (shared/src/retirementDefaults.ts) does as of this migration: a
-- liability is 'none'; else the subtype, trimmed and compared without case, as ACCOUNT_SUBTYPES
-- lists it; else the account type (checking, savings and cash: 'cash'; investment: 'taxable');
-- else 'none'. A scenario's row says its choice in overridden_fields, so it stays false.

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
   AND s.included IS DISTINCT FROM (
         NOT a.close_account
     AND NOT a.hide_account
     AND COALESCE(
           a.tax_treatment::text,
           CASE
             WHEN a.type::text = 'Liability'
               OR lower(COALESCE(a.account_type::text, '')) IN ('credit_card', 'loan', 'mortgage', 'line_of_credit') THEN 'none'
             ELSE COALESCE(
               CASE lower(btrim(COALESCE(a.subtype::text, ''), E' \t\n\r\f\v'))
                 WHEN '401k' THEN 'traditional'
                 WHEN 'roth 401k' THEN 'roth'
                 WHEN '403b' THEN 'traditional'
                 WHEN '457b' THEN 'traditional'
                 WHEN 'ira' THEN 'traditional'
                 WHEN 'roth ira' THEN 'roth'
                 WHEN 'sep ira' THEN 'traditional'
                 WHEN 'simple ira' THEN 'traditional'
                 WHEN 'hsa' THEN 'hsa'
                 WHEN '529' THEN '529'
                 WHEN 'stocks' THEN 'taxable'
                 WHEN 'pension' THEN 'pension'
                 WHEN 'annuity' THEN 'pension'
                 WHEN 'cash' THEN 'cash'
               END,
               CASE lower(COALESCE(a.account_type::text, ''))
                 WHEN 'checking' THEN 'cash'
                 WHEN 'savings' THEN 'cash'
                 WHEN 'cash' THEN 'cash'
                 WHEN 'investment' THEN 'taxable'
                 ELSE 'none'
               END)
           END) <> 'none');

-- === DOWN ===

ALTER TABLE public.retirement_account_settings DROP COLUMN included_chosen;

ALTER TABLE public.retirement_plan_people DROP COLUMN in_plan;
