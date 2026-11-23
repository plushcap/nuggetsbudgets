-- Migration: paycheck categories as rows; a paycheck's lines become its line items
-- Created: 2026-11-23T00:12:09.000Z
--
-- The paycheck classification stops being code: every group and category is a row of the
-- tenant's own, seeded with the default set (@nuggets/shared paycheckCategoryDefaults.ts), which
-- a tenant admin renames, extends, merges or trims. Two levels, both in paycheck_categories:
--
--  - a group: no parent, and an effect on pay (effect): adds_to_gross (its line items make up
--    gross pay), comes_off_net (they come off it to make net pay) or no_effect (what the employer
--    pays on top). No tax treatment and no counts_as (paycheck_categories_group_check);
--  - a category: under a group (parent_id), no effect of its own (paycheck_categories_category_check).
--    Its tax_treatment (only under a group that comes off net pay) and its counts_as (optional:
--    what a feature reads it as, such as the retirement plan's salary, deferrals and premiums;
--    paycheck_counts_as_effect says which effect each fits) are the category's. Some counts_as
--    values fix the treatment (paycheck_treatment_fits_counts_as: a Roth deferral is after-tax).
--    default_key names the default a row was seeded or restored as, whatever it is called since,
--    so "Restore defaults" can tell which are missing.
--  trg_paycheck_categories_tree, after a per-tenant advisory lock (the class the service takes
--  first, 0x50434154), refuses a category under a category (nothing deeper), a group with
--  categories becoming one, a category with line items or rules becoming a group, and a
--  category that doesn't fit its group's effect. While line items are filed under it, a group's
--  effect doesn't change and a category moves only to a group of the same effect: either would
--  change saved totals (constraint paycheck_categories_effect_locked).
--
-- paycheck_lines becomes paycheck_line_items, with its constraints, indexes, policy, trigger and
-- sequence renamed to match. Every line item is filed under a category (category_id NOT NULL;
-- trg_paycheck_line_items_category refuses a group), which it locks FOR SHARE with its group, so
-- the effect that decides its arithmetic can't change until it commits. Hours and a rate only
-- under a group that adds to gross pay. line_group and builtin_type go: the totals check at
-- COMMIT reads each line item's effect through its category's group (the line items that add to
-- gross pay add up to gross pay; gross pay plus those that come off net pay is net pay), under
-- the paycheck's own tenant as before. paycheck_category_rules name a category the same way.
--
-- The data is kept. Every tenant gets the defaults; then each reference moves onto the rows:
--  - a built-in type's key becomes its default category (the mapping below: the old key of each);
--  - a tenant's own type becomes a category in its old group's default group;
--  - a tenant's own detail becomes a category named "Type – Detail" in that group, with its own
--    treatment, else its type's, and the counts_as of the built-in type it was under;
--  - each counts as what the retirement hints read it as: a built-in type's meaning, and a
--    tenant's own earnings type (and its details) regular pay;
--  - a name that would then be taken twice among its siblings gets " (2)", " (3)"… after it, the
--    default keeping its own.
-- Line items and rules then point at those rows; nothing's amounts change, so every paycheck
-- still adds up. The audit timestamps of the rows moved are kept.

-- What the old tree checked, and the totals' trigger on the lines (its column list names
-- line_group): out of the way while the rows move.
DROP TRIGGER trg_paycheck_categories_tree ON public.paycheck_categories;
DROP FUNCTION public.check_paycheck_category_tree();
DROP TRIGGER trg_paycheck_lines_category_group ON public.paycheck_lines;
DROP FUNCTION public.check_paycheck_line_category();
DROP TRIGGER paycheck_lines_totals ON public.paycheck_lines;

ALTER TABLE public.paycheck_categories
    DROP CONSTRAINT paycheck_categories_line_group_check,
    DROP CONSTRAINT paycheck_categories_builtin_parent_check,
    DROP CONSTRAINT paycheck_categories_one_parent_check,
    DROP CONSTRAINT paycheck_categories_builtin_group_check,
    DROP CONSTRAINT paycheck_categories_treatment_group_check,
    DROP CONSTRAINT paycheck_categories_type_treatment_check,
    DROP CONSTRAINT paycheck_categories_treatment_fixed_check,
    ALTER COLUMN line_group DROP NOT NULL,
    ADD COLUMN effect character varying(20),
    ADD COLUMN counts_as character varying(40),
    ADD COLUMN default_key character varying(40);
DROP INDEX public.uq_paycheck_categories_sibling_name;
DROP INDEX public.idx_paycheck_categories_parent;

ALTER TABLE public.paycheck_lines
    DROP CONSTRAINT paycheck_lines_line_group_check,
    DROP CONSTRAINT paycheck_lines_builtin_type_check,
    DROP CONSTRAINT paycheck_lines_one_category_check,
    DROP CONSTRAINT paycheck_lines_builtin_group_check,
    DROP CONSTRAINT paycheck_lines_hours_check;
ALTER TABLE public.paycheck_category_rules
    DROP CONSTRAINT paycheck_category_rules_builtin_type_check,
    DROP CONSTRAINT paycheck_category_rules_one_category_check;

ALTER TABLE public.paycheck_lines RENAME TO paycheck_line_items;
ALTER SEQUENCE public.paycheck_lines_id_seq RENAME TO paycheck_line_items_id_seq;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_pkey TO paycheck_line_items_pkey;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_uuid_key TO paycheck_line_items_uuid_key;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_tenant_id_id_key TO paycheck_line_items_tenant_id_id_key;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_tenant_fk TO paycheck_line_items_tenant_fk;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_paycheck_id_fkey TO paycheck_line_items_paycheck_id_fkey;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_category_id_fkey TO paycheck_line_items_category_id_fkey;
ALTER INDEX public.idx_paycheck_lines_paycheck RENAME TO idx_paycheck_line_items_paycheck;
ALTER INDEX public.idx_paycheck_lines_category RENAME TO idx_paycheck_line_items_category;
ALTER POLICY paycheck_lines_tenant_isolation ON public.paycheck_line_items RENAME TO paycheck_line_items_tenant_isolation;
ALTER TRIGGER update_paycheck_lines_updated_at ON public.paycheck_line_items RENAME TO update_paycheck_line_items_updated_at;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_id_not_null TO paycheck_line_items_id_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_uuid_not_null TO paycheck_line_items_uuid_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_tenant_id_not_null TO paycheck_line_items_tenant_id_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_paycheck_id_not_null TO paycheck_line_items_paycheck_id_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_description_not_null TO paycheck_line_items_description_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_amount_not_null TO paycheck_line_items_amount_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_position_not_null TO paycheck_line_items_position_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_created_at_not_null TO paycheck_line_items_created_at_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_lines_updated_at_not_null TO paycheck_line_items_updated_at_not_null;

-- The default set as it is today (paycheckCategoryDefaults.ts), with the built-in type each
-- default category was (former_type) and, for a group, the line_group it was (its own key).
CREATE TEMPORARY TABLE paycheck_default_groups (
    default_key text PRIMARY KEY,
    name text NOT NULL,
    effect text NOT NULL,
    "position" integer NOT NULL
) ON COMMIT DROP;
INSERT INTO paycheck_default_groups VALUES
    ('earnings', 'Earnings', 'adds_to_gross', 0),
    ('taxes', 'Taxes', 'comes_off_net', 1),
    ('retirement', 'Retirement', 'comes_off_net', 2),
    ('health_benefits', 'Health & benefits', 'comes_off_net', 3),
    ('other_deductions', 'Other deductions', 'comes_off_net', 4),
    ('employer_paid', 'Employer-paid', 'no_effect', 5);

CREATE TEMPORARY TABLE paycheck_default_categories (
    default_key text PRIMARY KEY,
    group_key text NOT NULL,
    name text NOT NULL,
    tax_treatment text,
    counts_as text,
    "position" integer NOT NULL,
    former_type text NOT NULL UNIQUE
) ON COMMIT DROP;
INSERT INTO paycheck_default_categories VALUES
    ('regular_pay', 'earnings', 'Regular pay', NULL, 'regular_pay', 0, 'regular_pay'),
    ('overtime', 'earnings', 'Overtime', NULL, 'regular_pay', 1, 'overtime'),
    ('bonus', 'earnings', 'Bonus', NULL, 'irregular_pay', 2, 'bonus'),
    ('commission', 'earnings', 'Commission', NULL, 'commission_pay', 3, 'commission'),
    ('paid_time_off', 'earnings', 'Paid time off', NULL, 'regular_pay', 4, 'paid_time_off'),
    ('other_earnings', 'earnings', 'Other earnings', NULL, 'irregular_pay', 5, 'other_earnings'),
    ('federal_income_tax', 'taxes', 'Federal income tax', NULL, 'income_tax', 0, 'federal_income_tax'),
    ('social_security', 'taxes', 'Social Security', NULL, 'payroll_tax', 1, 'social_security'),
    ('medicare', 'taxes', 'Medicare', NULL, 'payroll_tax', 2, 'medicare'),
    ('state_income_tax', 'taxes', 'State income tax', NULL, 'income_tax', 3, 'state_income_tax'),
    ('local_income_tax', 'taxes', 'Local income tax', NULL, 'income_tax', 4, 'local_income_tax'),
    ('state_disability_paid_leave', 'taxes', 'State disability or paid leave', NULL, 'payroll_tax', 5, 'state_disability_paid_leave'),
    ('pretax_retirement_deferral', 'retirement', 'Traditional 401(k)/403(b)', 'pre_tax', 'pretax_retirement_deferral', 0, 'traditional_401k'),
    ('roth_retirement_deferral', 'retirement', 'Roth 401(k)/403(b)', 'after_tax', 'roth_retirement_deferral', 1, 'roth_401k'),
    ('after_tax_retirement_deferral', 'retirement', 'After-tax 401(k)', 'after_tax', 'after_tax_retirement_deferral', 2, 'after_tax_401k'),
    ('retirement_loan_repayment', 'retirement', '401(k) loan repayment', 'after_tax', 'retirement_loan_repayment', 3, 'retirement_loan_repayment'),
    ('hsa', 'health_benefits', 'HSA', 'pre_tax', 'hsa_contribution', 0, 'hsa'),
    ('health_fsa', 'health_benefits', 'Health FSA', 'pre_tax', 'fsa_contribution', 1, 'health_fsa'),
    ('dependent_care_fsa', 'health_benefits', 'Dependent care FSA', 'pre_tax', 'fsa_contribution', 2, 'dependent_care_fsa'),
    ('medical', 'health_benefits', 'Medical', 'pre_tax', 'health_premium', 3, 'medical'),
    ('dental', 'health_benefits', 'Dental', 'pre_tax', 'health_premium', 4, 'dental'),
    ('vision', 'health_benefits', 'Vision', 'pre_tax', 'health_premium', 5, 'vision'),
    ('life_insurance', 'health_benefits', 'Life insurance', 'after_tax', NULL, 6, 'life_insurance'),
    ('disability_insurance', 'health_benefits', 'Disability insurance', 'after_tax', NULL, 7, 'disability_insurance'),
    ('union_dues', 'other_deductions', 'Union dues', 'after_tax', NULL, 0, 'union_dues'),
    ('charity', 'other_deductions', 'Charity', 'after_tax', NULL, 1, 'charity'),
    ('garnishment', 'other_deductions', 'Garnishment', 'after_tax', NULL, 2, 'garnishment'),
    ('other_deduction', 'other_deductions', 'Other deduction', 'after_tax', NULL, 3, 'other_deduction'),
    ('employer_retirement_match', 'employer_paid', '401(k) match', NULL, 'employer_retirement_match', 0, 'employer_401k_match'),
    ('employer_hsa', 'employer_paid', 'Employer HSA', NULL, 'employer_hsa_contribution', 1, 'employer_hsa'),
    ('employer_health_cost', 'employer_paid', 'Employer health cost', NULL, NULL, 2, 'employer_health_cost');

-- The rows moved keep their audit timestamps.
ALTER TABLE public.paycheck_categories DISABLE TRIGGER update_paycheck_categories_updated_at;
ALTER TABLE public.paycheck_line_items DISABLE TRIGGER update_paycheck_line_items_updated_at;
ALTER TABLE public.paycheck_category_rules DISABLE TRIGGER update_paycheck_category_rules_updated_at;

-- Every tenant's defaults: the groups, then their categories.
INSERT INTO public.paycheck_categories (tenant_id, name, effect, default_key, "position")
SELECT t.id, g.name, g.effect, g.default_key, g."position"
  FROM public.tenants t
 CROSS JOIN paycheck_default_groups g;

INSERT INTO public.paycheck_categories (tenant_id, parent_id, name, tax_treatment, counts_as, default_key, "position")
SELECT g.tenant_id, g.id, d.name, d.tax_treatment, d.counts_as, d.default_key, d."position"
  FROM paycheck_default_categories d
  JOIN public.paycheck_categories g ON g.default_key = d.group_key AND g.parent_id IS NULL;

-- A tenant's own types and details (the rows with a line_group) become categories of their old
-- group's default group, after its defaults: the details under built-in types first, in the
-- built-in types' order, then each type followed by its details.
WITH own AS (
    SELECT c.id, c.tenant_id, c.line_group,
           CASE WHEN p.id IS NOT NULL THEN left(p.name || ' – ' || c.name, 100)
                WHEN b.name IS NOT NULL THEN left(b.name || ' – ' || c.name, 100)
                ELSE c.name END AS name,
           CASE WHEN p.id IS NOT NULL THEN coalesce(c.tax_treatment, p.tax_treatment)
                WHEN b.name IS NOT NULL THEN coalesce(c.tax_treatment, b.tax_treatment)
                ELSE c.tax_treatment END AS tax_treatment,
           -- What the hints read it as before: its built-in type's meaning, and a tenant's own
           -- earnings (a type, or a detail of one) were regular pay.
           coalesce(b.counts_as, CASE WHEN c.line_group = 'earnings' THEN 'regular_pay' END) AS counts_as,
           row_number() OVER (
               PARTITION BY c.tenant_id, c.line_group
               ORDER BY (c.builtin_parent IS NULL), b."position", coalesce(p."position", c."position"), coalesce(p.name, c.name), coalesce(p.id, c.id),
                        (c.parent_id IS NOT NULL OR c.builtin_parent IS NOT NULL), c."position", c.name, c.id
           ) AS n
      FROM public.paycheck_categories c
      LEFT JOIN public.paycheck_categories p ON p.tenant_id = c.tenant_id AND p.id = c.parent_id
      LEFT JOIN paycheck_default_categories b ON b.former_type = c.builtin_parent
     WHERE c.line_group IS NOT NULL
)
UPDATE public.paycheck_categories c
   SET parent_id = g.id,
       name = own.name,
       tax_treatment = own.tax_treatment,
       counts_as = own.counts_as,
       "position" = (SELECT count(*) FROM paycheck_default_categories d WHERE d.group_key = own.line_group)::integer + own.n::integer - 1
  FROM own
  JOIN public.paycheck_categories g ON g.tenant_id = own.tenant_id AND g.default_key = own.line_group AND g.parent_id IS NULL
 WHERE c.id = own.id;

-- A name taken twice among its siblings: the default keeps it, and each other takes the first of
-- " (2)", " (3)"… that no sibling has (a ledger may already have named one "Medical – Federal (2)").
DO $$
DECLARE
    dup record;
    k integer;
    candidate text;
BEGIN
    FOR dup IN
        SELECT id, tenant_id, parent_id, name::text AS name
          FROM (SELECT id, tenant_id, parent_id, name,
                       row_number() OVER (PARTITION BY tenant_id, parent_id, lower(btrim(name::text)) ORDER BY (default_key IS NULL), "position", id) AS n
                  FROM public.paycheck_categories) ranked
         WHERE n > 1
         ORDER BY tenant_id, parent_id NULLS FIRST, lower(btrim(name::text)), n
    LOOP
        k := 2;
        LOOP
            candidate := left(dup.name, 100 - length(' (' || k || ')')) || ' (' || k || ')';
            EXIT WHEN NOT EXISTS (
                SELECT 1 FROM public.paycheck_categories s
                 WHERE s.tenant_id = dup.tenant_id AND s.parent_id IS NOT DISTINCT FROM dup.parent_id
                   AND s.id <> dup.id AND lower(btrim(s.name::text)) = lower(btrim(candidate)));
            k := k + 1;
        END LOOP;
        UPDATE public.paycheck_categories SET name = candidate WHERE id = dup.id;
    END LOOP;
END
$$;

-- Line items and rules filed under a built-in type's key: under its default category now.
UPDATE public.paycheck_line_items l
   SET category_id = c.id
  FROM paycheck_default_categories d
  JOIN public.paycheck_categories c ON c.default_key = d.default_key AND c.parent_id IS NOT NULL
 WHERE l.builtin_type = d.former_type AND c.tenant_id = l.tenant_id;
UPDATE public.paycheck_category_rules r
   SET category_id = c.id
  FROM paycheck_default_categories d
  JOIN public.paycheck_categories c ON c.default_key = d.default_key AND c.parent_id IS NOT NULL
 WHERE r.builtin_type = d.former_type AND c.tenant_id = r.tenant_id;

ALTER TABLE public.paycheck_categories ENABLE TRIGGER update_paycheck_categories_updated_at;
ALTER TABLE public.paycheck_line_items ENABLE TRIGGER update_paycheck_line_items_updated_at;
ALTER TABLE public.paycheck_category_rules ENABLE TRIGGER update_paycheck_category_rules_updated_at;
DROP TABLE paycheck_default_groups, paycheck_default_categories;

ALTER TABLE public.paycheck_line_items
    DROP COLUMN line_group,
    DROP COLUMN builtin_type,
    ALTER COLUMN category_id SET NOT NULL;
ALTER TABLE public.paycheck_category_rules
    DROP COLUMN builtin_type,
    ALTER COLUMN category_id SET NOT NULL;
ALTER TABLE public.paycheck_categories
    DROP COLUMN line_group,
    DROP COLUMN builtin_parent;
DROP FUNCTION public.paycheck_builtin_group(text);
DROP FUNCTION public.paycheck_builtin_treatment_fixed(text);

-- What each counts_as fits: the effect its group needs, and the treatment some of them are.
-- The same as PAYCHECK_COUNTS_AS_EFFECT and PAYCHECK_COUNTS_AS_TREATMENT in @nuggets/shared
-- (paycheckSchema.db.test.ts compares them).

CREATE FUNCTION public.paycheck_counts_as_effect(p_counts_as text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
    SELECT CASE
        WHEN p_counts_as IN ('regular_pay', 'irregular_pay', 'commission_pay') THEN 'adds_to_gross'
        WHEN p_counts_as IN ('income_tax', 'payroll_tax', 'pretax_retirement_deferral', 'roth_retirement_deferral', 'after_tax_retirement_deferral',
                             'retirement_loan_repayment', 'hsa_contribution', 'fsa_contribution', 'health_premium') THEN 'comes_off_net'
        WHEN p_counts_as IN ('employer_retirement_match', 'employer_hsa_contribution') THEN 'no_effect'
    END
$$;

COMMENT ON FUNCTION public.paycheck_counts_as_effect(text) IS 'The effect a paycheck category''s group needs for its counts_as (PAYCHECK_COUNTS_AS_EFFECT in @nuggets/shared); NULL for a value that is none.';

CREATE FUNCTION public.paycheck_treatment_fits_counts_as(p_counts_as text, p_treatment text) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
    SELECT CASE
        WHEN p_counts_as IN ('income_tax', 'payroll_tax') THEN p_treatment IS NULL
        WHEN p_counts_as IN ('pretax_retirement_deferral', 'hsa_contribution', 'fsa_contribution') THEN p_treatment IS NOT DISTINCT FROM 'pre_tax'
        WHEN p_counts_as IN ('roth_retirement_deferral', 'after_tax_retirement_deferral', 'retirement_loan_repayment') THEN p_treatment IS NOT DISTINCT FROM 'after_tax'
        ELSE true
    END
$$;

COMMENT ON FUNCTION public.paycheck_treatment_fits_counts_as(text, text) IS 'Whether a paycheck category''s tax treatment is the one its counts_as fixes, where it fixes one (PAYCHECK_COUNTS_AS_TREATMENT in @nuggets/shared: a tax has none, a Roth deferral is after-tax); true for the others.';

ALTER TABLE public.paycheck_categories
    -- The lists spelled as Postgres prints them once reloaded (a dump, init.sql), as the paychecks
    -- migration's are, so a restored database and a migrated one compare equal.
    ADD CONSTRAINT paycheck_categories_effect_check CHECK (((effect)::text = ANY (ARRAY[('adds_to_gross'::character varying)::text, ('comes_off_net'::character varying)::text, ('no_effect'::character varying)::text]))),
    ADD CONSTRAINT paycheck_categories_counts_as_check CHECK (((counts_as)::text = ANY (ARRAY[('regular_pay'::character varying)::text, ('irregular_pay'::character varying)::text, ('commission_pay'::character varying)::text, ('income_tax'::character varying)::text, ('payroll_tax'::character varying)::text, ('pretax_retirement_deferral'::character varying)::text, ('roth_retirement_deferral'::character varying)::text, ('after_tax_retirement_deferral'::character varying)::text, ('retirement_loan_repayment'::character varying)::text, ('employer_retirement_match'::character varying)::text, ('hsa_contribution'::character varying)::text, ('employer_hsa_contribution'::character varying)::text, ('fsa_contribution'::character varying)::text, ('health_premium'::character varying)::text]))),
    ADD CONSTRAINT paycheck_categories_group_check CHECK (parent_id IS NOT NULL OR (effect IS NOT NULL AND tax_treatment IS NULL AND counts_as IS NULL)),
    ADD CONSTRAINT paycheck_categories_category_check CHECK (parent_id IS NULL OR effect IS NULL),
    ADD CONSTRAINT paycheck_categories_treatment_fixed_check CHECK (public.paycheck_treatment_fits_counts_as((counts_as)::text, (tax_treatment)::text));

-- A name is unique among its siblings: the groups, or the categories of one group. A default's
-- key once in a tenant. The first also serves the parent's foreign key and the children lookups.
CREATE UNIQUE INDEX uq_paycheck_categories_sibling_name ON public.paycheck_categories USING btree (tenant_id, parent_id, name_key) NULLS NOT DISTINCT;
CREATE UNIQUE INDEX uq_paycheck_categories_default_key ON public.paycheck_categories USING btree (tenant_id, default_key) WHERE (default_key IS NOT NULL);

COMMENT ON TABLE public.paycheck_categories IS 'A tenant''s paycheck classification, two levels: groups (no parent, an effect on pay) and their categories (what a line item is filed under, with its tax treatment and what it counts as). Seeded with the default set (paycheckCategoryDefaults.ts in @nuggets/shared); the tenant''s own rows from then on.';
COMMENT ON COLUMN public.paycheck_categories.parent_id IS 'A category''s group; NULL for a group. Nothing goes deeper (trg_paycheck_categories_tree).';
COMMENT ON COLUMN public.paycheck_categories.effect IS 'A group''s effect on pay, which decides its line items'' arithmetic: adds_to_gross, comes_off_net or no_effect. NULL for a category. Doesn''t change while line items are filed under it (trg_paycheck_categories_tree).';
COMMENT ON COLUMN public.paycheck_categories.tax_treatment IS 'A category''s pre_tax or after_tax, only under a group whose effect is comes_off_net; NULL where it has none. Fixed by some counts_as values (paycheck_treatment_fits_counts_as).';
COMMENT ON COLUMN public.paycheck_categories.counts_as IS 'What a category''s line items mean to the features that read paychecks (PAYCHECK_COUNTS_AS in @nuggets/shared), fitting its group''s effect (paycheck_counts_as_effect); NULL: nothing beyond its group''s totals.';
COMMENT ON COLUMN public.paycheck_categories.default_key IS 'The default (paycheckCategoryDefaults.ts) a row was seeded or restored as, kept when it is renamed or moved; NULL for one the tenant made. Restoring the defaults adds those whose key is missing.';

CREATE FUNCTION public.check_paycheck_category_tree() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    parent record;
    old_effect text;
BEGIN
    -- One change of the tree at a time in a tenant, as check_category_two_levels: a change another
    -- transaction holds this lock for has committed or rolled back before the reads below, each a
    -- statement of its own, see the rows (READ COMMITTED). The paycheck category service takes it
    -- first (0x50434154), before its own checks. Under REPEATABLE READ or SERIALIZABLE the reads
    -- would see the snapshot taken before the lock, so a change is refused there.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'A paycheck category changes only in a READ COMMITTED transaction'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_categories_tree', TABLE = 'paycheck_categories';
    END IF;
    PERFORM pg_advisory_xact_lock(1346584916, NEW.tenant_id);

    IF NEW.parent_id IS NULL THEN
        -- A group. A category that becomes one leaves nothing filed under a group.
        IF TG_OP = 'UPDATE' AND OLD.parent_id IS NOT NULL
           AND (EXISTS (SELECT 1 FROM public.paycheck_line_items l WHERE l.tenant_id = NEW.tenant_id AND l.category_id = NEW.id)
                OR EXISTS (SELECT 1 FROM public.paycheck_category_rules r WHERE r.tenant_id = NEW.tenant_id AND r.category_id = NEW.id)) THEN
            RAISE EXCEPTION 'A paycheck category with line items or rules can''t become a group'
                USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_categories_tree', TABLE = 'paycheck_categories';
        END IF;
        IF TG_OP = 'UPDATE' AND OLD.parent_id IS NULL AND NEW.effect IS DISTINCT FROM OLD.effect THEN
            -- Its line items' arithmetic is its effect's: the totals saved with them would change.
            IF EXISTS (SELECT 1
                         FROM public.paycheck_categories c
                         JOIN public.paycheck_line_items l ON l.tenant_id = c.tenant_id AND l.category_id = c.id
                        WHERE c.tenant_id = NEW.tenant_id AND c.parent_id = NEW.id) THEN
                RAISE EXCEPTION 'A paycheck group''s effect doesn''t change while line items are filed under it'
                    USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_categories_effect_locked', TABLE = 'paycheck_categories';
            END IF;
            IF EXISTS (SELECT 1 FROM public.paycheck_categories c
                        WHERE c.tenant_id = NEW.tenant_id AND c.parent_id = NEW.id
                          AND ((c.counts_as IS NOT NULL AND public.paycheck_counts_as_effect(c.counts_as) IS DISTINCT FROM NEW.effect)
                               OR (c.tax_treatment IS NOT NULL AND NEW.effect IS DISTINCT FROM 'comes_off_net'))) THEN
                RAISE EXCEPTION 'A paycheck group''s categories fit its effect'
                    USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_categories_fit', TABLE = 'paycheck_categories';
            END IF;
        END IF;
        RETURN NULL;
    END IF;

    -- A category. The foreign key has found its parent: it must be a group.
    SELECT p.parent_id, p.effect INTO parent
      FROM public.paycheck_categories p
     WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.parent_id;
    IF parent.parent_id IS NOT NULL THEN
        RAISE EXCEPTION 'A paycheck category''s parent is a group'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_categories_tree', TABLE = 'paycheck_categories';
    END IF;
    -- And it has no categories of its own: a group with categories doesn't become one.
    IF EXISTS (SELECT 1 FROM public.paycheck_categories c WHERE c.tenant_id = NEW.tenant_id AND c.parent_id = NEW.id) THEN
        RAISE EXCEPTION 'A paycheck group with categories can''t become a category'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_categories_tree', TABLE = 'paycheck_categories';
    END IF;
    -- What it counts as needs its group's effect, and a treatment a group that comes off net pay.
    IF (NEW.counts_as IS NOT NULL AND public.paycheck_counts_as_effect(NEW.counts_as) IS DISTINCT FROM parent.effect)
       OR (NEW.tax_treatment IS NOT NULL AND parent.effect IS DISTINCT FROM 'comes_off_net') THEN
        RAISE EXCEPTION 'A paycheck category fits its group''s effect'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_categories_fit', TABLE = 'paycheck_categories';
    END IF;
    -- Moved with line items filed under it: only to a group of the same effect.
    IF TG_OP = 'UPDATE' AND OLD.parent_id IS DISTINCT FROM NEW.parent_id THEN
        SELECT p.effect INTO old_effect FROM public.paycheck_categories p WHERE p.tenant_id = OLD.tenant_id AND p.id = OLD.parent_id;
        IF old_effect IS DISTINCT FROM parent.effect
           AND EXISTS (SELECT 1 FROM public.paycheck_line_items l WHERE l.tenant_id = NEW.tenant_id AND l.category_id = NEW.id) THEN
            RAISE EXCEPTION 'A paycheck category with line items moves only to a group of the same effect'
                USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_categories_effect_locked', TABLE = 'paycheck_categories';
        END IF;
    END IF;
    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.check_paycheck_category_tree() IS 'Row trigger on paycheck_categories: two levels (a category''s parent is a group, a group with categories doesn''t become one, a category with line items or rules doesn''t become a group); a category fits its group''s effect (counts_as and treatment); with line items filed, a group''s effect doesn''t change and a category moves only to a group of the same effect. Serialized per tenant by an advisory lock.';

CREATE TRIGGER trg_paycheck_categories_tree AFTER INSERT OR UPDATE OF parent_id, effect, counts_as, tax_treatment ON public.paycheck_categories
    FOR EACH ROW EXECUTE FUNCTION public.check_paycheck_category_tree();

-- Line items --------------------------------------------------------------------------

COMMENT ON TABLE public.paycheck_line_items IS 'A paycheck''s line items, each filed under one of the tenant''s paycheck categories (never a group): its group''s effect decides its arithmetic.';
COMMENT ON COLUMN public.paycheck_line_items.description IS 'The line item''s text as printed on the stub (the employer''s payroll wrote it).';
COMMENT ON COLUMN public.paycheck_line_items.amount IS 'Pre-signed: pay positive, taxes and deductions negative, employer-paid positive.';
COMMENT ON COLUMN public.paycheck_line_items.hours IS 'The hours a line item of pay states (its group adds to gross pay), when the stub shows them.';
COMMENT ON COLUMN public.paycheck_line_items.rate IS 'The rate a line item of pay states (its group adds to gross pay), when the stub shows it: a price, shown and never summed, and not checked against the amount (stubs round).';
COMMENT ON TABLE public.paychecks IS 'A paystub: a household person''s pay from an employer on a pay date, its line items in paycheck_line_items. Never part of the budget: the budget sees the deposit (paycheck_deposits).';
COMMENT ON COLUMN public.paychecks.gross_pay IS 'As printed on the stub: the line items whose group adds to gross pay add up to it (checked at COMMIT).';
COMMENT ON COLUMN public.paychecks.net_pay IS 'As printed on the stub: gross pay plus the line items whose group comes off net pay (checked at COMMIT).';
COMMENT ON TABLE public.paycheck_category_rules IS 'Per employer, the paycheck category a line item description is filed under: made the first time one is classified, changed only on purpose.';
COMMENT ON COLUMN public.paycheck_category_rules.match_text IS 'A line item description as printed (the employer''s payroll wrote it), as rules compare it: lower case, spaces collapsed, trimmed, its first 200 characters (paycheckMatchText).';

CREATE FUNCTION public.check_paycheck_line_item_category() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    category_parent integer;
    group_effect text;
BEGIN
    -- Its category, then that's group, locked FOR SHARE to the end of the transaction: the group's
    -- effect, which decides this line item's arithmetic, doesn't change, nor does the category move
    -- to a group of another, before this commits (check_paycheck_category_tree refuses either once
    -- it has). No such category: the foreign key refuses it.
    SELECT c.parent_id INTO category_parent
      FROM public.paycheck_categories c
     WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.category_id
       FOR SHARE;
    IF NOT FOUND THEN
        RETURN NEW;
    END IF;
    IF category_parent IS NULL THEN
        RAISE EXCEPTION 'A paycheck line item is filed under a category, not a group'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_line_items_category', TABLE = 'paycheck_line_items';
    END IF;
    SELECT g.effect INTO group_effect
      FROM public.paycheck_categories g
     WHERE g.tenant_id = NEW.tenant_id AND g.id = category_parent
       FOR SHARE;
    IF (NEW.hours IS NOT NULL OR NEW.rate IS NOT NULL) AND group_effect IS DISTINCT FROM 'adds_to_gross' THEN
        RAISE EXCEPTION 'Hours and a rate go only on a paycheck line item whose group adds to gross pay'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_line_items_hours', TABLE = 'paycheck_line_items';
    END IF;
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.check_paycheck_line_item_category() IS 'Row trigger on paycheck_line_items: filed under a category, not a group, locked FOR SHARE with its group; hours and a rate only under a group that adds to gross pay.';

CREATE TRIGGER trg_paycheck_line_items_category BEFORE INSERT OR UPDATE OF category_id, hours, rate ON public.paycheck_line_items
    FOR EACH ROW EXECUTE FUNCTION public.check_paycheck_line_item_category();

CREATE FUNCTION public.check_paycheck_rule_category() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    category_parent integer;
BEGIN
    -- Locked FOR SHARE, so it doesn't become a group before this commits (check_paycheck_category_tree
    -- refuses that once a rule names it). No such category: the foreign key refuses it.
    SELECT c.parent_id INTO category_parent
      FROM public.paycheck_categories c
     WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.category_id
       FOR SHARE;
    IF FOUND AND category_parent IS NULL THEN
        RAISE EXCEPTION 'A paycheck category rule files a description under a category, not a group'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_category_rules_category', TABLE = 'paycheck_category_rules';
    END IF;
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.check_paycheck_rule_category() IS 'Row trigger on paycheck_category_rules: a rule files a description under a category, not a group.';

CREATE TRIGGER trg_paycheck_category_rules_category BEFORE INSERT OR UPDATE OF category_id ON public.paycheck_category_rules
    FOR EACH ROW EXECUTE FUNCTION public.check_paycheck_rule_category();

-- The totals, at COMMIT, by each line item's effect --------------------------------------

CREATE OR REPLACE FUNCTION public.assert_paycheck_totals(p_paycheck_id integer, p_tenant_id integer) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
    paycheck record;
    gross_items numeric;
    net_items numeric;
BEGIN
    IF p_paycheck_id IS NULL THEN
        RETURN;
    END IF;
    -- The rows below are read under RLS: under another tenant than the row's (one set before
    -- COMMIT), the paycheck would look deleted and pass. current_tenant_id() raises with none set,
    -- and that refusal is deliberate: a script that deletes or changes paycheck rows of several
    -- tenants (as the migration role, which RLS doesn't stop) sets app.current_tenant_id to each
    -- tenant in turn, and commits each tenant's changes under its own.
    IF p_tenant_id IS DISTINCT FROM public.current_tenant_id() THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            CONSTRAINT = 'paychecks_totals',
            TABLE = 'paychecks',
            MESSAGE = format('paycheck %s of tenant %s is checked under tenant %s', p_paycheck_id, p_tenant_id, public.current_tenant_id());
    END IF;
    SELECT p.uuid, p.gross_pay, p.net_pay INTO paycheck FROM public.paychecks p WHERE p.tenant_id = p_tenant_id AND p.id = p_paycheck_id;
    IF NOT FOUND THEN
        RETURN; -- deleted with its line items
    END IF;
    -- Each line item's effect is its category's group's.
    SELECT COALESCE(sum(l.amount) FILTER (WHERE g.effect = 'adds_to_gross'), 0),
           COALESCE(sum(l.amount) FILTER (WHERE g.effect = 'comes_off_net'), 0)
      INTO gross_items, net_items
      FROM public.paycheck_line_items l
      JOIN public.paycheck_categories c ON c.tenant_id = l.tenant_id AND c.id = l.category_id
      JOIN public.paycheck_categories g ON g.tenant_id = c.tenant_id AND g.id = c.parent_id
     WHERE l.tenant_id = p_tenant_id AND l.paycheck_id = p_paycheck_id;
    IF gross_items <> paycheck.gross_pay THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            CONSTRAINT = 'paychecks_totals',
            TABLE = 'paychecks',
            MESSAGE = format('the line items that add to gross pay of paycheck %s add up to %s, not its gross pay %s', paycheck.uuid, gross_items, paycheck.gross_pay);
    END IF;
    IF paycheck.gross_pay + net_items <> paycheck.net_pay THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            CONSTRAINT = 'paychecks_totals',
            TABLE = 'paychecks',
            MESSAGE = format('the gross pay and the line items that come off it of paycheck %s make net pay %s, not its %s', paycheck.uuid, paycheck.gross_pay + net_items, paycheck.net_pay);
    END IF;
END;
$$;

COMMENT ON FUNCTION public.assert_paycheck_totals(integer, integer) IS 'Raises (check_violation, paychecks_totals) unless the paycheck''s line items whose group adds to gross pay add up to its gross pay and gross pay plus those whose group comes off net pay is its net pay, or when its tenant (the row''s tenant_id) isn''t the current one. Nothing for a paycheck that is gone.';
COMMENT ON FUNCTION public.check_paycheck_totals() IS 'Constraint trigger on paychecks and paycheck_line_items, deferred to COMMIT: the paychecks a row''s change touches still add up, checked under the row''s own tenant (assert_paycheck_totals).';

CREATE CONSTRAINT TRIGGER paycheck_line_items_totals AFTER INSERT OR UPDATE OF paycheck_id, category_id, amount OR DELETE ON public.paycheck_line_items
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_paycheck_totals();

-- === DOWN ===

-- Back to the built-in types in code and a tenant's own types and details. Data may be lost:
--  - a category still a default where it was seeded (its default_key names a built-in type, in
--    a group that maps to that type's group) files its line items and rules under the built-in
--    type again, and its row goes, with its name, treatment and counts_as if they were changed;
--  - every other category becomes a type of its own, in the group its group maps to: a default
--    group by its key, else by its effect (adds_to_gross: earnings; no_effect: employer_paid;
--    comes_off_net: other_deductions), and a default group whose effect was changed by its
--    effect too. A type in retirement, health_benefits or other_deductions without a treatment
--    is given after_tax (the check there needs one); elsewhere its treatment is dropped. Its
--    counts_as is lost. A name taken twice among the types of a group gets " (2)", " (3)"…;
--  - the groups go, with their names and order, and every default_key.
-- No amount changes, and each line item's group keeps its effect, so every paycheck still adds up.

DROP TRIGGER trg_paycheck_categories_tree ON public.paycheck_categories;
DROP FUNCTION public.check_paycheck_category_tree();
DROP TRIGGER trg_paycheck_line_items_category ON public.paycheck_line_items;
DROP FUNCTION public.check_paycheck_line_item_category();
DROP TRIGGER trg_paycheck_category_rules_category ON public.paycheck_category_rules;
DROP FUNCTION public.check_paycheck_rule_category();
DROP TRIGGER paycheck_line_items_totals ON public.paycheck_line_items;

ALTER TABLE public.paycheck_categories
    DROP CONSTRAINT paycheck_categories_effect_check,
    DROP CONSTRAINT paycheck_categories_counts_as_check,
    DROP CONSTRAINT paycheck_categories_group_check,
    DROP CONSTRAINT paycheck_categories_category_check,
    DROP CONSTRAINT paycheck_categories_treatment_fixed_check,
    ADD COLUMN line_group character varying(20),
    ADD COLUMN builtin_parent character varying(40);
DROP INDEX public.uq_paycheck_categories_sibling_name;
DROP INDEX public.uq_paycheck_categories_default_key;
DROP FUNCTION public.paycheck_counts_as_effect(text);
DROP FUNCTION public.paycheck_treatment_fits_counts_as(text, text);

ALTER TABLE public.paycheck_line_items
    ADD COLUMN line_group character varying(20),
    ADD COLUMN builtin_type character varying(40),
    ALTER COLUMN category_id DROP NOT NULL;
ALTER TABLE public.paycheck_category_rules
    ADD COLUMN builtin_type character varying(40),
    ALTER COLUMN category_id DROP NOT NULL;

-- Each default category's built-in type, and that type's group.
CREATE TEMPORARY TABLE paycheck_former_types (default_key text PRIMARY KEY, former_type text NOT NULL UNIQUE, former_group text NOT NULL) ON COMMIT DROP;
INSERT INTO paycheck_former_types VALUES
    ('regular_pay', 'regular_pay', 'earnings'),
    ('overtime', 'overtime', 'earnings'),
    ('bonus', 'bonus', 'earnings'),
    ('commission', 'commission', 'earnings'),
    ('paid_time_off', 'paid_time_off', 'earnings'),
    ('other_earnings', 'other_earnings', 'earnings'),
    ('federal_income_tax', 'federal_income_tax', 'taxes'),
    ('social_security', 'social_security', 'taxes'),
    ('medicare', 'medicare', 'taxes'),
    ('state_income_tax', 'state_income_tax', 'taxes'),
    ('local_income_tax', 'local_income_tax', 'taxes'),
    ('state_disability_paid_leave', 'state_disability_paid_leave', 'taxes'),
    ('pretax_retirement_deferral', 'traditional_401k', 'retirement'),
    ('roth_retirement_deferral', 'roth_401k', 'retirement'),
    ('after_tax_retirement_deferral', 'after_tax_401k', 'retirement'),
    ('retirement_loan_repayment', 'retirement_loan_repayment', 'retirement'),
    ('hsa', 'hsa', 'health_benefits'),
    ('health_fsa', 'health_fsa', 'health_benefits'),
    ('dependent_care_fsa', 'dependent_care_fsa', 'health_benefits'),
    ('medical', 'medical', 'health_benefits'),
    ('dental', 'dental', 'health_benefits'),
    ('vision', 'vision', 'health_benefits'),
    ('life_insurance', 'life_insurance', 'health_benefits'),
    ('disability_insurance', 'disability_insurance', 'health_benefits'),
    ('union_dues', 'union_dues', 'other_deductions'),
    ('charity', 'charity', 'other_deductions'),
    ('garnishment', 'garnishment', 'other_deductions'),
    ('other_deduction', 'other_deduction', 'other_deductions'),
    ('employer_retirement_match', 'employer_401k_match', 'employer_paid'),
    ('employer_hsa', 'employer_hsa', 'employer_paid'),
    ('employer_health_cost', 'employer_health_cost', 'employer_paid');

ALTER TABLE public.paycheck_categories DISABLE TRIGGER update_paycheck_categories_updated_at;
ALTER TABLE public.paycheck_line_items DISABLE TRIGGER update_paycheck_line_items_updated_at;
ALTER TABLE public.paycheck_category_rules DISABLE TRIGGER update_paycheck_category_rules_updated_at;

-- Each group's line_group, by its effect first (so a line item's arithmetic stays), then its key.
UPDATE public.paycheck_categories
   SET line_group = CASE
           WHEN effect = 'adds_to_gross' THEN 'earnings'
           WHEN effect = 'no_effect' THEN 'employer_paid'
           WHEN default_key IN ('taxes', 'retirement', 'health_benefits', 'other_deductions') THEN default_key
           ELSE 'other_deductions'
       END
 WHERE parent_id IS NULL;
UPDATE public.paycheck_categories c
   SET line_group = g.line_group
  FROM public.paycheck_categories g
 WHERE g.tenant_id = c.tenant_id AND g.id = c.parent_id;

-- The defaults still in place: their line items and rules back under the built-in types.
CREATE TEMPORARY TABLE paycheck_defaults_in_place ON COMMIT DROP AS
SELECT c.id, c.tenant_id, f.former_type, f.former_group
  FROM public.paycheck_categories c
  JOIN paycheck_former_types f ON f.default_key = c.default_key
 WHERE c.parent_id IS NOT NULL AND c.line_group = f.former_group;
UPDATE public.paycheck_line_items l
   SET builtin_type = d.former_type, category_id = NULL
  FROM paycheck_defaults_in_place d
 WHERE d.tenant_id = l.tenant_id AND d.id = l.category_id;
UPDATE public.paycheck_category_rules r
   SET builtin_type = d.former_type, category_id = NULL
  FROM paycheck_defaults_in_place d
 WHERE d.tenant_id = r.tenant_id AND d.id = r.category_id;
DELETE FROM public.paycheck_categories c USING paycheck_defaults_in_place d WHERE d.tenant_id = c.tenant_id AND d.id = c.id;

-- Every other category: a type of its group's line_group.
UPDATE public.paycheck_categories
   SET parent_id = NULL,
       tax_treatment = CASE WHEN line_group IN ('retirement', 'health_benefits', 'other_deductions') THEN coalesce(tax_treatment, 'after_tax') END
 WHERE parent_id IS NOT NULL;
DELETE FROM public.paycheck_categories WHERE effect IS NOT NULL;
-- A name now taken twice in its group: the first keeps it, and each other takes the first of
-- " (2)", " (3)"… that no other type of the group has.
DO $$
DECLARE
    dup record;
    k integer;
    candidate text;
BEGIN
    FOR dup IN
        SELECT id, tenant_id, line_group, parent_id, builtin_parent, name::text AS name
          FROM (SELECT id, tenant_id, line_group, parent_id, builtin_parent, name,
                       row_number() OVER (PARTITION BY tenant_id, line_group, parent_id, builtin_parent, lower(btrim(name::text)) ORDER BY "position", id) AS n
                  FROM public.paycheck_categories) ranked
         WHERE n > 1
         ORDER BY tenant_id, line_group, lower(btrim(name::text)), n
    LOOP
        k := 2;
        LOOP
            candidate := left(dup.name, 100 - length(' (' || k || ')')) || ' (' || k || ')';
            EXIT WHEN NOT EXISTS (
                SELECT 1 FROM public.paycheck_categories s
                 WHERE s.tenant_id = dup.tenant_id AND s.line_group IS NOT DISTINCT FROM dup.line_group
                   AND s.parent_id IS NOT DISTINCT FROM dup.parent_id AND s.builtin_parent IS NOT DISTINCT FROM dup.builtin_parent
                   AND s.id <> dup.id AND lower(btrim(s.name::text)) = lower(btrim(candidate)));
            k := k + 1;
        END LOOP;
        UPDATE public.paycheck_categories SET name = candidate WHERE id = dup.id;
    END LOOP;
END
$$;

-- A line item's group is its category's, or its built-in type's.
UPDATE public.paycheck_line_items l
   SET line_group = c.line_group
  FROM public.paycheck_categories c
 WHERE c.tenant_id = l.tenant_id AND c.id = l.category_id;
UPDATE public.paycheck_line_items l
   SET line_group = f.former_group
  FROM paycheck_former_types f
 WHERE f.former_type = l.builtin_type;

ALTER TABLE public.paycheck_categories ENABLE TRIGGER update_paycheck_categories_updated_at;
ALTER TABLE public.paycheck_line_items ENABLE TRIGGER update_paycheck_line_items_updated_at;
ALTER TABLE public.paycheck_category_rules ENABLE TRIGGER update_paycheck_category_rules_updated_at;
DROP TABLE paycheck_former_types, paycheck_defaults_in_place;

ALTER TABLE public.paycheck_categories
    DROP COLUMN effect,
    DROP COLUMN counts_as,
    DROP COLUMN default_key,
    ALTER COLUMN line_group SET NOT NULL;
ALTER TABLE public.paycheck_line_items ALTER COLUMN line_group SET NOT NULL;

-- The paychecks migration's schema again: the built-in types' functions, the checks and indexes, the names, the triggers.

CREATE FUNCTION public.paycheck_builtin_group(p_key text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
    SELECT CASE
        WHEN p_key IN ('regular_pay', 'overtime', 'bonus', 'commission', 'paid_time_off', 'other_earnings') THEN 'earnings'
        WHEN p_key IN ('federal_income_tax', 'social_security', 'medicare', 'state_income_tax', 'local_income_tax', 'state_disability_paid_leave') THEN 'taxes'
        WHEN p_key IN ('traditional_401k', 'roth_401k', 'after_tax_401k', 'retirement_loan_repayment') THEN 'retirement'
        WHEN p_key IN ('hsa', 'health_fsa', 'dependent_care_fsa', 'medical', 'dental', 'vision', 'life_insurance', 'disability_insurance') THEN 'health_benefits'
        WHEN p_key IN ('union_dues', 'charity', 'garnishment', 'other_deduction') THEN 'other_deductions'
        WHEN p_key IN ('employer_401k_match', 'employer_hsa', 'employer_health_cost') THEN 'employer_paid'
    END
$$;

COMMENT ON FUNCTION public.paycheck_builtin_group(text) IS 'The group of a built-in paycheck type (PAYCHECK_BUILTIN_TYPES in @nuggets/shared), by its key; NULL for a key that is none.';

CREATE FUNCTION public.paycheck_builtin_treatment_fixed(p_key text) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
    SELECT p_key IN ('traditional_401k', 'roth_401k', 'after_tax_401k', 'retirement_loan_repayment', 'hsa', 'health_fsa', 'dependent_care_fsa')
$$;

COMMENT ON FUNCTION public.paycheck_builtin_treatment_fixed(text) IS 'Whether a built-in paycheck type''s tax treatment is its meaning (a Roth deferral is after-tax), so a detail under it can''t set another.';

ALTER TABLE public.paycheck_categories
    ADD CONSTRAINT paycheck_categories_line_group_check CHECK (((line_group)::text = ANY (ARRAY[('earnings'::character varying)::text, ('taxes'::character varying)::text, ('retirement'::character varying)::text, ('health_benefits'::character varying)::text, ('other_deductions'::character varying)::text, ('employer_paid'::character varying)::text]))),
    ADD CONSTRAINT paycheck_categories_builtin_parent_check CHECK (((builtin_parent)::text = ANY (ARRAY[('regular_pay'::character varying)::text, ('overtime'::character varying)::text, ('bonus'::character varying)::text, ('commission'::character varying)::text, ('paid_time_off'::character varying)::text, ('other_earnings'::character varying)::text, ('federal_income_tax'::character varying)::text, ('social_security'::character varying)::text, ('medicare'::character varying)::text, ('state_income_tax'::character varying)::text, ('local_income_tax'::character varying)::text, ('state_disability_paid_leave'::character varying)::text, ('traditional_401k'::character varying)::text, ('roth_401k'::character varying)::text, ('after_tax_401k'::character varying)::text, ('retirement_loan_repayment'::character varying)::text, ('hsa'::character varying)::text, ('health_fsa'::character varying)::text, ('dependent_care_fsa'::character varying)::text, ('medical'::character varying)::text, ('dental'::character varying)::text, ('vision'::character varying)::text, ('life_insurance'::character varying)::text, ('disability_insurance'::character varying)::text, ('union_dues'::character varying)::text, ('charity'::character varying)::text, ('garnishment'::character varying)::text, ('other_deduction'::character varying)::text, ('employer_401k_match'::character varying)::text, ('employer_hsa'::character varying)::text, ('employer_health_cost'::character varying)::text]))),
    ADD CONSTRAINT paycheck_categories_one_parent_check CHECK (parent_id IS NULL OR builtin_parent IS NULL),
    ADD CONSTRAINT paycheck_categories_builtin_group_check CHECK (builtin_parent IS NULL OR (line_group)::text = public.paycheck_builtin_group((builtin_parent)::text)),
    ADD CONSTRAINT paycheck_categories_treatment_group_check CHECK (tax_treatment IS NULL OR (line_group)::text IN ('retirement', 'health_benefits', 'other_deductions')),
    ADD CONSTRAINT paycheck_categories_type_treatment_check CHECK (parent_id IS NOT NULL OR builtin_parent IS NOT NULL OR tax_treatment IS NOT NULL OR (line_group)::text NOT IN ('retirement', 'health_benefits', 'other_deductions')),
    ADD CONSTRAINT paycheck_categories_treatment_fixed_check CHECK (builtin_parent IS NULL OR tax_treatment IS NULL OR NOT public.paycheck_builtin_treatment_fixed((builtin_parent)::text));
CREATE UNIQUE INDEX uq_paycheck_categories_sibling_name ON public.paycheck_categories USING btree (tenant_id, line_group, parent_id, builtin_parent, name_key) NULLS NOT DISTINCT;
CREATE INDEX idx_paycheck_categories_parent ON public.paycheck_categories USING btree (tenant_id, parent_id);

ALTER TABLE public.paycheck_line_items
    ADD CONSTRAINT paycheck_lines_line_group_check CHECK (((line_group)::text = ANY (ARRAY[('earnings'::character varying)::text, ('taxes'::character varying)::text, ('retirement'::character varying)::text, ('health_benefits'::character varying)::text, ('other_deductions'::character varying)::text, ('employer_paid'::character varying)::text]))),
    ADD CONSTRAINT paycheck_lines_builtin_type_check CHECK (((builtin_type)::text = ANY (ARRAY[('regular_pay'::character varying)::text, ('overtime'::character varying)::text, ('bonus'::character varying)::text, ('commission'::character varying)::text, ('paid_time_off'::character varying)::text, ('other_earnings'::character varying)::text, ('federal_income_tax'::character varying)::text, ('social_security'::character varying)::text, ('medicare'::character varying)::text, ('state_income_tax'::character varying)::text, ('local_income_tax'::character varying)::text, ('state_disability_paid_leave'::character varying)::text, ('traditional_401k'::character varying)::text, ('roth_401k'::character varying)::text, ('after_tax_401k'::character varying)::text, ('retirement_loan_repayment'::character varying)::text, ('hsa'::character varying)::text, ('health_fsa'::character varying)::text, ('dependent_care_fsa'::character varying)::text, ('medical'::character varying)::text, ('dental'::character varying)::text, ('vision'::character varying)::text, ('life_insurance'::character varying)::text, ('disability_insurance'::character varying)::text, ('union_dues'::character varying)::text, ('charity'::character varying)::text, ('garnishment'::character varying)::text, ('other_deduction'::character varying)::text, ('employer_401k_match'::character varying)::text, ('employer_hsa'::character varying)::text, ('employer_health_cost'::character varying)::text]))),
    ADD CONSTRAINT paycheck_lines_one_category_check CHECK ((builtin_type IS NULL) <> (category_id IS NULL)),
    ADD CONSTRAINT paycheck_lines_builtin_group_check CHECK (builtin_type IS NULL OR (line_group)::text = public.paycheck_builtin_group((builtin_type)::text)),
    ADD CONSTRAINT paycheck_lines_hours_check CHECK ((hours IS NULL AND rate IS NULL) OR (line_group)::text = 'earnings');
ALTER TABLE public.paycheck_category_rules
    ADD CONSTRAINT paycheck_category_rules_builtin_type_check CHECK (((builtin_type)::text = ANY (ARRAY[('regular_pay'::character varying)::text, ('overtime'::character varying)::text, ('bonus'::character varying)::text, ('commission'::character varying)::text, ('paid_time_off'::character varying)::text, ('other_earnings'::character varying)::text, ('federal_income_tax'::character varying)::text, ('social_security'::character varying)::text, ('medicare'::character varying)::text, ('state_income_tax'::character varying)::text, ('local_income_tax'::character varying)::text, ('state_disability_paid_leave'::character varying)::text, ('traditional_401k'::character varying)::text, ('roth_401k'::character varying)::text, ('after_tax_401k'::character varying)::text, ('retirement_loan_repayment'::character varying)::text, ('hsa'::character varying)::text, ('health_fsa'::character varying)::text, ('dependent_care_fsa'::character varying)::text, ('medical'::character varying)::text, ('dental'::character varying)::text, ('vision'::character varying)::text, ('life_insurance'::character varying)::text, ('disability_insurance'::character varying)::text, ('union_dues'::character varying)::text, ('charity'::character varying)::text, ('garnishment'::character varying)::text, ('other_deduction'::character varying)::text, ('employer_401k_match'::character varying)::text, ('employer_hsa'::character varying)::text, ('employer_health_cost'::character varying)::text]))),
    ADD CONSTRAINT paycheck_category_rules_one_category_check CHECK ((builtin_type IS NULL) <> (category_id IS NULL));

ALTER TRIGGER update_paycheck_line_items_updated_at ON public.paycheck_line_items RENAME TO update_paycheck_lines_updated_at;
ALTER POLICY paycheck_line_items_tenant_isolation ON public.paycheck_line_items RENAME TO paycheck_lines_tenant_isolation;
ALTER INDEX public.idx_paycheck_line_items_category RENAME TO idx_paycheck_lines_category;
ALTER INDEX public.idx_paycheck_line_items_paycheck RENAME TO idx_paycheck_lines_paycheck;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_category_id_fkey TO paycheck_lines_category_id_fkey;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_paycheck_id_fkey TO paycheck_lines_paycheck_id_fkey;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_tenant_fk TO paycheck_lines_tenant_fk;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_tenant_id_id_key TO paycheck_lines_tenant_id_id_key;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_uuid_key TO paycheck_lines_uuid_key;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_pkey TO paycheck_lines_pkey;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_id_not_null TO paycheck_lines_id_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_uuid_not_null TO paycheck_lines_uuid_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_tenant_id_not_null TO paycheck_lines_tenant_id_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_paycheck_id_not_null TO paycheck_lines_paycheck_id_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_description_not_null TO paycheck_lines_description_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_amount_not_null TO paycheck_lines_amount_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_position_not_null TO paycheck_lines_position_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_created_at_not_null TO paycheck_lines_created_at_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_updated_at_not_null TO paycheck_lines_updated_at_not_null;
ALTER TABLE public.paycheck_line_items RENAME CONSTRAINT paycheck_line_items_line_group_not_null TO paycheck_lines_line_group_not_null;
ALTER SEQUENCE public.paycheck_line_items_id_seq RENAME TO paycheck_lines_id_seq;
ALTER TABLE public.paycheck_line_items RENAME TO paycheck_lines;

COMMENT ON TABLE public.paycheck_categories IS 'A tenant''s own paycheck types (no parent) and details (under a built-in type''s key or one of its types). The built-in types are code (PAYCHECK_BUILTIN_TYPES), never rows.';
COMMENT ON COLUMN public.paycheck_categories.line_group IS 'The first level of the tree, which decides its lines'' arithmetic; never changes (trg_paycheck_categories_tree).';
COMMENT ON COLUMN public.paycheck_categories.parent_id IS 'A detail''s type, one of the tenant''s; NULL for a type, or a detail under a built-in type.';
COMMENT ON COLUMN public.paycheck_categories.builtin_parent IS 'A detail''s type, a built-in one by its key; NULL for a type, or a detail under one of the tenant''s types.';
COMMENT ON COLUMN public.paycheck_categories.name_key IS 'The name as uniqueness compares it: lower case, without surrounding spaces.';
COMMENT ON COLUMN public.paycheck_categories.tax_treatment IS 'pre_tax or after_tax, in the retirement, health_benefits and other_deductions groups: a type''s own (required), or a detail''s (NULL: its type''s).';
COMMENT ON TABLE public.paycheck_lines IS 'A paycheck''s lines, each under one category: a built-in type''s key (builtin_type) or one of the tenant''s categories (category_id).';
COMMENT ON COLUMN public.paycheck_lines.line_group IS 'The category''s group, stored so the totals check is SQL: a built-in key''s (paycheck_builtin_group) or the row''s (trg_paycheck_lines_category_group).';
COMMENT ON COLUMN public.paycheck_lines.description IS 'The line''s text as printed on the stub (the employer''s payroll wrote it).';
COMMENT ON COLUMN public.paycheck_lines.amount IS 'Pre-signed: earnings positive, taxes and deductions negative, employer-paid positive.';
COMMENT ON COLUMN public.paycheck_lines.ytd_amount IS 'The year-to-date amount, when the stub shows it, signed as the amount.';
COMMENT ON COLUMN public.paycheck_lines.hours IS 'An earnings line''s hours, when the stub shows them.';
COMMENT ON COLUMN public.paycheck_lines.rate IS 'An earnings line''s rate, when the stub shows it: a price, shown and never summed, and not checked against the amount (stubs round).';
COMMENT ON TABLE public.paychecks IS 'A paystub: a household person''s pay from an employer on a pay date, its lines in paycheck_lines. Never part of the budget: the budget sees the deposit (paycheck_deposits).';
COMMENT ON COLUMN public.paychecks.gross_pay IS 'As printed on the stub: its earnings lines add up to it (checked at COMMIT).';
COMMENT ON COLUMN public.paychecks.net_pay IS 'As printed on the stub: gross pay plus its tax and deduction lines (checked at COMMIT).';
COMMENT ON TABLE public.paycheck_category_rules IS 'Per employer, the paycheck category a line description is filed under: made the first time one is classified, changed only on purpose.';
COMMENT ON COLUMN public.paycheck_category_rules.match_text IS 'A line description as printed (the employer''s payroll wrote it), as rules compare it: lower case, spaces collapsed, trimmed, its first 200 characters (paycheckMatchText).';

CREATE FUNCTION public.check_paycheck_category_tree() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    parent record;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.line_group IS DISTINCT FROM OLD.line_group THEN
        RAISE EXCEPTION 'A paycheck category never changes group'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_categories_tree', TABLE = 'paycheck_categories';
    END IF;
    -- A type: nothing above it to check, and its details are checked as they get it.
    IF NEW.parent_id IS NULL AND NEW.builtin_parent IS NULL THEN
        RETURN NULL;
    END IF;
    -- One change of the tree at a time in a tenant, as check_category_two_levels: a move another
    -- transaction holds this lock for has committed or rolled back before the reads below, each a
    -- statement of its own, see the rows (READ COMMITTED). The paycheck category service takes it
    -- first (0x50434154), before its own checks. Under REPEATABLE READ or SERIALIZABLE the reads
    -- would see the snapshot taken before the lock, so a detail is refused there.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'A paycheck category gets a parent only in a READ COMMITTED transaction'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_categories_tree', TABLE = 'paycheck_categories';
    END IF;
    PERFORM pg_advisory_xact_lock(1346584916, NEW.tenant_id);

    IF NEW.parent_id IS NOT NULL THEN
        -- The foreign key has found the parent: it must be a type, of this row's group.
        SELECT c.parent_id, c.builtin_parent, c.line_group INTO parent
          FROM public.paycheck_categories c
         WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.parent_id;
        IF parent.parent_id IS NOT NULL OR parent.builtin_parent IS NOT NULL THEN
            RAISE EXCEPTION 'A paycheck category detail''s parent must be a type'
                USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_categories_tree', TABLE = 'paycheck_categories';
        END IF;
        IF parent.line_group IS DISTINCT FROM NEW.line_group THEN
            RAISE EXCEPTION 'A paycheck category detail is in its type''s group'
                USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_categories_tree', TABLE = 'paycheck_categories';
        END IF;
    END IF;
    -- And a detail has no details of its own.
    IF EXISTS (SELECT 1 FROM public.paycheck_categories c WHERE c.tenant_id = NEW.tenant_id AND c.parent_id = NEW.id) THEN
        RAISE EXCEPTION 'A paycheck category type with details can''t become a detail'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_categories_tree', TABLE = 'paycheck_categories';
    END IF;
    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.check_paycheck_category_tree() IS 'Row trigger on paycheck_categories: a row never changes group; a detail''s parent is a type of its group, and a detail has no details (three levels: group, type, detail). Serialized per tenant by an advisory lock.';

CREATE TRIGGER trg_paycheck_categories_tree AFTER INSERT OR UPDATE OF parent_id, builtin_parent, line_group ON public.paycheck_categories
    FOR EACH ROW EXECUTE FUNCTION public.check_paycheck_category_tree();

CREATE FUNCTION public.check_paycheck_line_category() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    category_group text;
BEGIN
    -- A category never changes group (trg_paycheck_categories_tree), so a line checked as it is
    -- written stays in its category's. No such category: the foreign key refuses it.
    SELECT c.line_group INTO category_group
      FROM public.paycheck_categories c
     WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.category_id;
    IF FOUND AND category_group IS DISTINCT FROM NEW.line_group THEN
        RAISE EXCEPTION 'A paycheck line is in its category''s group'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'paycheck_lines_category_group', TABLE = 'paycheck_lines';
    END IF;
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.check_paycheck_line_category() IS 'Row trigger on paycheck_lines: a line under one of the tenant''s categories is in that category''s group.';

CREATE TRIGGER trg_paycheck_lines_category_group BEFORE INSERT OR UPDATE OF category_id, line_group ON public.paycheck_lines
    FOR EACH ROW WHEN (NEW.category_id IS NOT NULL) EXECUTE FUNCTION public.check_paycheck_line_category();

CREATE OR REPLACE FUNCTION public.assert_paycheck_totals(p_paycheck_id integer, p_tenant_id integer) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
    paycheck record;
    earnings numeric;
    deductions numeric;
BEGIN
    IF p_paycheck_id IS NULL THEN
        RETURN;
    END IF;
    -- The rows below are read under RLS: under another tenant than the row's (one set before
    -- COMMIT), the paycheck would look deleted and pass. current_tenant_id() raises with none set,
    -- and that refusal is deliberate: a script that deletes or changes paycheck rows of several
    -- tenants (as the migration role, which RLS doesn't stop) sets app.current_tenant_id to each
    -- tenant in turn, and commits each tenant's changes under its own.
    IF p_tenant_id IS DISTINCT FROM public.current_tenant_id() THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            CONSTRAINT = 'paychecks_totals',
            TABLE = 'paychecks',
            MESSAGE = format('paycheck %s of tenant %s is checked under tenant %s', p_paycheck_id, p_tenant_id, public.current_tenant_id());
    END IF;
    SELECT p.uuid, p.gross_pay, p.net_pay INTO paycheck FROM public.paychecks p WHERE p.tenant_id = p_tenant_id AND p.id = p_paycheck_id;
    IF NOT FOUND THEN
        RETURN; -- deleted with its lines
    END IF;
    SELECT COALESCE(sum(l.amount) FILTER (WHERE l.line_group = 'earnings'), 0),
           COALESCE(sum(l.amount) FILTER (WHERE l.line_group IN ('taxes', 'retirement', 'health_benefits', 'other_deductions')), 0)
      INTO earnings, deductions
      FROM public.paycheck_lines l
     WHERE l.tenant_id = p_tenant_id AND l.paycheck_id = p_paycheck_id;
    IF earnings <> paycheck.gross_pay THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            CONSTRAINT = 'paychecks_totals',
            TABLE = 'paychecks',
            MESSAGE = format('the earnings lines of paycheck %s add up to %s, not its gross pay %s', paycheck.uuid, earnings, paycheck.gross_pay);
    END IF;
    IF paycheck.gross_pay + deductions <> paycheck.net_pay THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            CONSTRAINT = 'paychecks_totals',
            TABLE = 'paychecks',
            MESSAGE = format('the gross pay and deductions of paycheck %s make net pay %s, not its %s', paycheck.uuid, paycheck.gross_pay + deductions, paycheck.net_pay);
    END IF;
END;
$$;

COMMENT ON FUNCTION public.assert_paycheck_totals(integer, integer) IS 'Raises (check_violation, paychecks_totals) unless the paycheck''s earnings lines add up to its gross pay and gross pay plus its tax and deduction lines is its net pay, or when its tenant (the row''s tenant_id) isn''t the current one. Nothing for a paycheck that is gone.';

COMMENT ON FUNCTION public.check_paycheck_totals() IS 'Constraint trigger on paychecks and paycheck_lines, deferred to COMMIT: the paychecks a row''s change touches still add up, checked under the row''s own tenant (assert_paycheck_totals).';

CREATE CONSTRAINT TRIGGER paycheck_lines_totals AFTER INSERT OR UPDATE OF paycheck_id, line_group, amount OR DELETE ON public.paycheck_lines
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_paycheck_totals();
