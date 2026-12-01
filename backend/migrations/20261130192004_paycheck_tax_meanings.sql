-- Migration: paycheck tax meanings
-- Created: 2026-11-30T19:20:04.935Z
--
-- A paycheck category's counts_as said only "income tax", "payroll tax" or "FSA contribution",
-- where a W-2 reports the kinds apart: federal, state and local income tax (boxes 2, 17, 19),
-- Social Security and Medicare (4, 6), and dependent care (10). So a year's stubs can be compared
-- with its W-2 box by box, counts_as gains those kinds:
--
--  - federal_income_tax, state_income_tax, local_income_tax (no tax treatment, as income_tax);
--  - social_security_tax, medicare_tax, state_disability_tax (none, as payroll_tax);
--  - health_fsa_contribution, dependent_care_fsa_contribution (pre-tax, as fsa_contribution).
--
-- The broad income_tax, payroll_tax and fsa_contribution stay, for a category of another kind or
-- one that doesn't say. paycheck_counts_as_effect and paycheck_treatment_fits_counts_as take the
-- new values (the same as PAYCHECK_COUNTS_AS_EFFECT and PAYCHECK_COUNTS_AS_TREATMENT in
-- @nuggets/shared; paycheckSchema.db.test.ts compares them), first, since the treatment CHECK
-- (paycheck_categories_treatment_fixed_check) reads one when a row's counts_as changes.
--
-- Each ledger's default categories (by default_key) take their kind, where they still count as
-- the broad value they were seeded with: one a person pointed elsewhere keeps theirs, and a
-- category a person made keeps the broad value until they choose a kind. Nothing else reads
-- these values yet (the retirement plan reads pay, deferrals, the match and premiums).

CREATE OR REPLACE FUNCTION public.paycheck_counts_as_effect(p_counts_as text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
    SELECT CASE
        WHEN p_counts_as IN ('regular_pay', 'irregular_pay', 'commission_pay') THEN 'adds_to_gross'
        WHEN p_counts_as IN ('federal_income_tax', 'state_income_tax', 'local_income_tax', 'income_tax',
                             'social_security_tax', 'medicare_tax', 'state_disability_tax', 'payroll_tax',
                             'pretax_retirement_deferral', 'roth_retirement_deferral', 'after_tax_retirement_deferral',
                             'retirement_loan_repayment', 'hsa_contribution',
                             'health_fsa_contribution', 'dependent_care_fsa_contribution', 'fsa_contribution',
                             'health_premium') THEN 'comes_off_net'
        WHEN p_counts_as IN ('employer_retirement_match', 'employer_hsa_contribution') THEN 'no_effect'
    END
$$;

CREATE OR REPLACE FUNCTION public.paycheck_treatment_fits_counts_as(p_counts_as text, p_treatment text) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
    SELECT CASE
        WHEN p_counts_as IN ('federal_income_tax', 'state_income_tax', 'local_income_tax', 'income_tax',
                             'social_security_tax', 'medicare_tax', 'state_disability_tax', 'payroll_tax') THEN p_treatment IS NULL
        WHEN p_counts_as IN ('pretax_retirement_deferral', 'hsa_contribution',
                             'health_fsa_contribution', 'dependent_care_fsa_contribution', 'fsa_contribution') THEN p_treatment IS NOT DISTINCT FROM 'pre_tax'
        WHEN p_counts_as IN ('roth_retirement_deferral', 'after_tax_retirement_deferral', 'retirement_loan_repayment') THEN p_treatment IS NOT DISTINCT FROM 'after_tax'
        ELSE true
    END
$$;

-- The list spelled as Postgres prints it once reloaded (a dump, init.sql), as the paychecks
-- migrations' are, so a restored database and a migrated one compare equal.
ALTER TABLE public.paycheck_categories
    DROP CONSTRAINT paycheck_categories_counts_as_check,
    ADD CONSTRAINT paycheck_categories_counts_as_check CHECK (((counts_as)::text = ANY (ARRAY[('regular_pay'::character varying)::text, ('irregular_pay'::character varying)::text, ('commission_pay'::character varying)::text, ('federal_income_tax'::character varying)::text, ('state_income_tax'::character varying)::text, ('local_income_tax'::character varying)::text, ('income_tax'::character varying)::text, ('social_security_tax'::character varying)::text, ('medicare_tax'::character varying)::text, ('state_disability_tax'::character varying)::text, ('payroll_tax'::character varying)::text, ('pretax_retirement_deferral'::character varying)::text, ('roth_retirement_deferral'::character varying)::text, ('after_tax_retirement_deferral'::character varying)::text, ('retirement_loan_repayment'::character varying)::text, ('employer_retirement_match'::character varying)::text, ('hsa_contribution'::character varying)::text, ('employer_hsa_contribution'::character varying)::text, ('health_fsa_contribution'::character varying)::text, ('dependent_care_fsa_contribution'::character varying)::text, ('fsa_contribution'::character varying)::text, ('health_premium'::character varying)::text])));

-- The default categories take their kind, where they still count as what they were seeded with.
-- With the table's triggers off: the rows keep their audit timestamps (as the paycheck categories
-- migration kept them), and the tree trigger, which runs only in READ COMMITTED, has nothing to
-- check (a kind fits the same effect, and fixes the same treatment, as the broad value it replaces).
ALTER TABLE public.paycheck_categories DISABLE TRIGGER update_paycheck_categories_updated_at;
ALTER TABLE public.paycheck_categories DISABLE TRIGGER trg_paycheck_categories_tree;

UPDATE public.paycheck_categories c
   SET counts_as = m.new_counts_as
  FROM (VALUES
          ('federal_income_tax', 'income_tax', 'federal_income_tax'),
          ('state_income_tax', 'income_tax', 'state_income_tax'),
          ('local_income_tax', 'income_tax', 'local_income_tax'),
          ('social_security', 'payroll_tax', 'social_security_tax'),
          ('medicare', 'payroll_tax', 'medicare_tax'),
          ('state_disability_paid_leave', 'payroll_tax', 'state_disability_tax'),
          ('health_fsa', 'fsa_contribution', 'health_fsa_contribution'),
          ('dependent_care_fsa', 'fsa_contribution', 'dependent_care_fsa_contribution')
       ) AS m(default_key, old_counts_as, new_counts_as)
 WHERE c.parent_id IS NOT NULL
   AND c.default_key = m.default_key
   AND c.counts_as = m.old_counts_as;

ALTER TABLE public.paycheck_categories ENABLE TRIGGER trg_paycheck_categories_tree;
ALTER TABLE public.paycheck_categories ENABLE TRIGGER update_paycheck_categories_updated_at;

-- === DOWN ===

-- Every category with one of the new kinds goes back to its broad value (the defaults, and any a
-- person chose since), before the list and the functions lose the kinds; with the triggers off,
-- as UP.
ALTER TABLE public.paycheck_categories DISABLE TRIGGER update_paycheck_categories_updated_at;
ALTER TABLE public.paycheck_categories DISABLE TRIGGER trg_paycheck_categories_tree;

UPDATE public.paycheck_categories
   SET counts_as = CASE
         WHEN counts_as IN ('federal_income_tax', 'state_income_tax', 'local_income_tax') THEN 'income_tax'
         WHEN counts_as IN ('social_security_tax', 'medicare_tax', 'state_disability_tax') THEN 'payroll_tax'
         ELSE 'fsa_contribution'
       END
 WHERE counts_as IN ('federal_income_tax', 'state_income_tax', 'local_income_tax',
                     'social_security_tax', 'medicare_tax', 'state_disability_tax',
                     'health_fsa_contribution', 'dependent_care_fsa_contribution');

ALTER TABLE public.paycheck_categories ENABLE TRIGGER trg_paycheck_categories_tree;
ALTER TABLE public.paycheck_categories ENABLE TRIGGER update_paycheck_categories_updated_at;

ALTER TABLE public.paycheck_categories
    DROP CONSTRAINT paycheck_categories_counts_as_check,
    ADD CONSTRAINT paycheck_categories_counts_as_check CHECK (((counts_as)::text = ANY (ARRAY[('regular_pay'::character varying)::text, ('irregular_pay'::character varying)::text, ('commission_pay'::character varying)::text, ('income_tax'::character varying)::text, ('payroll_tax'::character varying)::text, ('pretax_retirement_deferral'::character varying)::text, ('roth_retirement_deferral'::character varying)::text, ('after_tax_retirement_deferral'::character varying)::text, ('retirement_loan_repayment'::character varying)::text, ('employer_retirement_match'::character varying)::text, ('hsa_contribution'::character varying)::text, ('employer_hsa_contribution'::character varying)::text, ('fsa_contribution'::character varying)::text, ('health_premium'::character varying)::text])));

CREATE OR REPLACE FUNCTION public.paycheck_counts_as_effect(p_counts_as text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
    SELECT CASE
        WHEN p_counts_as IN ('regular_pay', 'irregular_pay', 'commission_pay') THEN 'adds_to_gross'
        WHEN p_counts_as IN ('income_tax', 'payroll_tax', 'pretax_retirement_deferral', 'roth_retirement_deferral', 'after_tax_retirement_deferral',
                             'retirement_loan_repayment', 'hsa_contribution', 'fsa_contribution', 'health_premium') THEN 'comes_off_net'
        WHEN p_counts_as IN ('employer_retirement_match', 'employer_hsa_contribution') THEN 'no_effect'
    END
$$;

CREATE OR REPLACE FUNCTION public.paycheck_treatment_fits_counts_as(p_counts_as text, p_treatment text) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
    SELECT CASE
        WHEN p_counts_as IN ('income_tax', 'payroll_tax') THEN p_treatment IS NULL
        WHEN p_counts_as IN ('pretax_retirement_deferral', 'hsa_contribution', 'fsa_contribution') THEN p_treatment IS NOT DISTINCT FROM 'pre_tax'
        WHEN p_counts_as IN ('roth_retirement_deferral', 'after_tax_retirement_deferral', 'retirement_loan_repayment') THEN p_treatment IS NOT DISTINCT FROM 'after_tax'
        ELSE true
    END
$$;
