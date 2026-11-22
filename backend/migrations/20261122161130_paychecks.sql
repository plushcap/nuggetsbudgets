-- Migration: paychecks
-- Created: 2026-11-22T16:11:30.000Z
--
-- Paychecks: each paystub's gross-to-net detail, kept apart from the accounts and the budget,
-- which see only the deposit of take-home pay. A paycheck is a household person's, from an
-- employer, on a pay date; its lines say what made up gross pay and what came off it, each under
-- one category (@nuggets/shared paychecks.ts holds the vocabulary and the arithmetic):
--
--  - employers: who pays. Archived rather than deleted once a paycheck names one.
--  - paycheck_categories: the tenant's own paycheck types and details. The built-in types
--    (PAYCHECK_BUILTIN_TYPES) live in code, never in rows: a line, a rule or a detail names one by
--    its key (builtin_type, builtin_parent). Three levels: the group (line_group, fixed), the type
--    (built-in, or a row with no parent), and a detail (a row under a built-in key or under a type
--    row). trg_paycheck_categories_tree refuses anything deeper, a detail under a type of another
--    group, and a change of group, after a per-tenant advisory lock (the class the service takes
--    first, 0x50434154), as trg_categories_two_levels does for the budget's categories.
--    Pre-tax or after-tax belongs to the category: a type of a group with treatments has one; a
--    detail inherits its type's unless it sets one, and can't under a built-in type whose
--    treatment is fixed (paycheck_builtin_treatment_fixed).
--  - paychecks: unique by (person, employer, pay date, sequence), so re-running an import finds
--    the paycheck it made. gross_pay and net_pay are as printed on the stub.
--  - paycheck_lines: pre-signed, as everywhere in the app: earnings positive, taxes and deductions
--    negative, employer-paid positive. A line stores its group, which is its category's
--    (paycheck_builtin_group for a built-in key; trg_paycheck_lines_category_group for a row), so
--    the totals can be checked in SQL. Hours and rate only on an earnings line.
--  - The totals, checked at COMMIT (the constraint triggers paychecks_totals and
--    paycheck_lines_totals, as a split transaction's are): the earnings lines add up to gross pay,
--    and gross pay plus the lines of the four deduction groups is net pay; employer-paid lines
--    never count. Write a paycheck and its lines in one transaction. The check runs under the
--    tenant set at COMMIT and refuses a row of another: set to another tenant before COMMIT, RLS
--    would hide the paycheck and its lines and the check would pass as if they were gone.
--  - paycheck_deposits: the tenant's transactions a paycheck was deposited as (several for a split
--    direct deposit). A reference only: no transfer, and nothing in the budget changes. Deleted
--    with the paycheck or the transaction.
--  - paycheck_category_rules: per employer, the category a line description (as printed,
--    compared lower case with its spaces collapsed, its first 200 characters) is filed under.
--  - attachments.paycheck_id: a paystub's documents.
--
-- Financial records, which grow with the household's pay, not with use: no retention job. New,
-- empty tables, and one nullable column on attachments with no default: no rewrite.

-- The built-in types, as the database checks them: each key's group, and whether its treatment is
-- its meaning (a detail can't change it). The same list as PAYCHECK_BUILTIN_TYPES in
-- @nuggets/shared (paycheckSchema.db.test.ts compares them).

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

-- Employers ----------------------------------------------------------------------------

CREATE TABLE public.employers (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    name character varying(100) NOT NULL,
    name_key text GENERATED ALWAYS AS (lower(btrim((name)::text))) STORED,
    notes text,
    archived_at timestamp with time zone,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT employers_uuid_key UNIQUE (uuid),
    CONSTRAINT employers_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT employers_tenant_id_name_key_key UNIQUE (tenant_id, name_key),
    CONSTRAINT employers_name_check CHECK (length(btrim((name)::text)) > 0),
    CONSTRAINT employers_notes_check CHECK (length(notes) <= 1000),
    CONSTRAINT employers_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT employers_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT employers_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_employers_created_by_user_id ON public.employers USING btree (created_by_user_id);
CREATE INDEX idx_employers_updated_by_user_id ON public.employers USING btree (updated_by_user_id);

COMMENT ON TABLE public.employers IS 'Who pays a household person''s paychecks. Archived (archived_at) rather than deleted once a paycheck names one.';
COMMENT ON COLUMN public.employers.name_key IS 'The name as uniqueness compares it: lower case, without surrounding spaces.';
COMMENT ON COLUMN public.employers.archived_at IS 'When it was archived: left out of the pickers, its paychecks kept; NULL while in use.';

ALTER TABLE public.employers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employers FORCE ROW LEVEL SECURITY;
CREATE POLICY employers_tenant_isolation ON public.employers
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.employers TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.employers_id_seq TO nuggets_app;
CREATE TRIGGER update_employers_updated_at BEFORE UPDATE ON public.employers
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Categories ---------------------------------------------------------------------------

CREATE TABLE public.paycheck_categories (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    line_group character varying(20) NOT NULL,
    parent_id integer,
    builtin_parent character varying(40),
    name character varying(100) NOT NULL,
    name_key text GENERATED ALWAYS AS (lower(btrim((name)::text))) STORED,
    tax_treatment character varying(10),
    "position" integer DEFAULT 0 NOT NULL,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT paycheck_categories_uuid_key UNIQUE (uuid),
    CONSTRAINT paycheck_categories_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT paycheck_categories_line_group_check CHECK (((line_group)::text = ANY (ARRAY[('earnings'::character varying)::text, ('taxes'::character varying)::text, ('retirement'::character varying)::text, ('health_benefits'::character varying)::text, ('other_deductions'::character varying)::text, ('employer_paid'::character varying)::text]))),
    CONSTRAINT paycheck_categories_builtin_parent_check CHECK (((builtin_parent)::text = ANY (ARRAY[('regular_pay'::character varying)::text, ('overtime'::character varying)::text, ('bonus'::character varying)::text, ('commission'::character varying)::text, ('paid_time_off'::character varying)::text, ('other_earnings'::character varying)::text, ('federal_income_tax'::character varying)::text, ('social_security'::character varying)::text, ('medicare'::character varying)::text, ('state_income_tax'::character varying)::text, ('local_income_tax'::character varying)::text, ('state_disability_paid_leave'::character varying)::text, ('traditional_401k'::character varying)::text, ('roth_401k'::character varying)::text, ('after_tax_401k'::character varying)::text, ('retirement_loan_repayment'::character varying)::text, ('hsa'::character varying)::text, ('health_fsa'::character varying)::text, ('dependent_care_fsa'::character varying)::text, ('medical'::character varying)::text, ('dental'::character varying)::text, ('vision'::character varying)::text, ('life_insurance'::character varying)::text, ('disability_insurance'::character varying)::text, ('union_dues'::character varying)::text, ('charity'::character varying)::text, ('garnishment'::character varying)::text, ('other_deduction'::character varying)::text, ('employer_401k_match'::character varying)::text, ('employer_hsa'::character varying)::text, ('employer_health_cost'::character varying)::text]))),
    CONSTRAINT paycheck_categories_tax_treatment_check CHECK (((tax_treatment)::text = ANY (ARRAY[('pre_tax'::character varying)::text, ('after_tax'::character varying)::text]))),
    CONSTRAINT paycheck_categories_one_parent_check CHECK (parent_id IS NULL OR builtin_parent IS NULL),
    CONSTRAINT paycheck_categories_not_own_parent_check CHECK (parent_id IS NULL OR parent_id <> id),
    CONSTRAINT paycheck_categories_builtin_group_check CHECK (builtin_parent IS NULL OR (line_group)::text = public.paycheck_builtin_group((builtin_parent)::text)),
    CONSTRAINT paycheck_categories_treatment_group_check CHECK (tax_treatment IS NULL OR (line_group)::text IN ('retirement', 'health_benefits', 'other_deductions')),
    CONSTRAINT paycheck_categories_type_treatment_check CHECK (parent_id IS NOT NULL OR builtin_parent IS NOT NULL OR tax_treatment IS NOT NULL OR (line_group)::text NOT IN ('retirement', 'health_benefits', 'other_deductions')),
    CONSTRAINT paycheck_categories_treatment_fixed_check CHECK (builtin_parent IS NULL OR tax_treatment IS NULL OR NOT public.paycheck_builtin_treatment_fixed((builtin_parent)::text)),
    CONSTRAINT paycheck_categories_name_check CHECK (length(btrim((name)::text)) > 0),
    CONSTRAINT paycheck_categories_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT paycheck_categories_parent_id_fkey FOREIGN KEY (tenant_id, parent_id) REFERENCES public.paycheck_categories(tenant_id, id),
    CONSTRAINT paycheck_categories_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT paycheck_categories_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

-- A name is unique among its siblings: the types of a group, or the details of one type.
CREATE UNIQUE INDEX uq_paycheck_categories_sibling_name ON public.paycheck_categories USING btree (tenant_id, line_group, parent_id, builtin_parent, name_key) NULLS NOT DISTINCT;
CREATE INDEX idx_paycheck_categories_parent ON public.paycheck_categories USING btree (tenant_id, parent_id);
CREATE INDEX idx_paycheck_categories_created_by_user_id ON public.paycheck_categories USING btree (created_by_user_id);
CREATE INDEX idx_paycheck_categories_updated_by_user_id ON public.paycheck_categories USING btree (updated_by_user_id);

COMMENT ON TABLE public.paycheck_categories IS 'A tenant''s own paycheck types (no parent) and details (under a built-in type''s key or one of its types). The built-in types are code (PAYCHECK_BUILTIN_TYPES), never rows.';
COMMENT ON COLUMN public.paycheck_categories.line_group IS 'The first level of the tree, which decides its lines'' arithmetic; never changes (trg_paycheck_categories_tree).';
COMMENT ON COLUMN public.paycheck_categories.parent_id IS 'A detail''s type, one of the tenant''s; NULL for a type, or a detail under a built-in type.';
COMMENT ON COLUMN public.paycheck_categories.builtin_parent IS 'A detail''s type, a built-in one by its key; NULL for a type, or a detail under one of the tenant''s types.';
COMMENT ON COLUMN public.paycheck_categories.name_key IS 'The name as uniqueness compares it: lower case, without surrounding spaces.';
COMMENT ON COLUMN public.paycheck_categories.tax_treatment IS 'pre_tax or after_tax, in the retirement, health_benefits and other_deductions groups: a type''s own (required), or a detail''s (NULL: its type''s).';

ALTER TABLE public.paycheck_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.paycheck_categories FORCE ROW LEVEL SECURITY;
CREATE POLICY paycheck_categories_tenant_isolation ON public.paycheck_categories
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.paycheck_categories TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.paycheck_categories_id_seq TO nuggets_app;
CREATE TRIGGER update_paycheck_categories_updated_at BEFORE UPDATE ON public.paycheck_categories
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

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

-- Paychecks ----------------------------------------------------------------------------

CREATE TABLE public.paychecks (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    person_id integer NOT NULL,
    employer_id integer NOT NULL,
    pay_date date NOT NULL,
    period_start date,
    period_end date,
    sequence smallint DEFAULT 1 NOT NULL,
    gross_pay numeric(12,2) NOT NULL,
    net_pay numeric(12,2) NOT NULL,
    notes text,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT paychecks_uuid_key UNIQUE (uuid),
    CONSTRAINT paychecks_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT paychecks_identity_key UNIQUE (tenant_id, person_id, employer_id, pay_date, sequence),
    CONSTRAINT paychecks_sequence_check CHECK (sequence BETWEEN 1 AND 99),
    CONSTRAINT paychecks_period_check CHECK (period_start <= period_end),
    CONSTRAINT paychecks_notes_check CHECK (length(notes) <= 1000),
    CONSTRAINT paychecks_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT paychecks_person_id_fkey FOREIGN KEY (tenant_id, person_id)
        REFERENCES public.household_people(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT paychecks_employer_id_fkey FOREIGN KEY (tenant_id, employer_id)
        REFERENCES public.employers(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT paychecks_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT paychecks_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

-- The list, newest first; the person's key is paychecks_identity_key's prefix.
CREATE INDEX idx_paychecks_pay_date ON public.paychecks USING btree (tenant_id, pay_date DESC, id DESC);
CREATE INDEX idx_paychecks_employer ON public.paychecks USING btree (tenant_id, employer_id, pay_date);
CREATE INDEX idx_paychecks_created_by_user_id ON public.paychecks USING btree (created_by_user_id);
CREATE INDEX idx_paychecks_updated_by_user_id ON public.paychecks USING btree (updated_by_user_id);

COMMENT ON TABLE public.paychecks IS 'A paystub: a household person''s pay from an employer on a pay date, its lines in paycheck_lines. Never part of the budget: the budget sees the deposit (paycheck_deposits).';
COMMENT ON COLUMN public.paychecks.sequence IS '1 for the day''s first check from the employer; 2 for a second (a bonus check), and so on. With the person, employer and pay date, what identifies a paycheck.';
COMMENT ON COLUMN public.paychecks.gross_pay IS 'As printed on the stub: its earnings lines add up to it (checked at COMMIT).';
COMMENT ON COLUMN public.paychecks.net_pay IS 'As printed on the stub: gross pay plus its tax and deduction lines (checked at COMMIT).';

ALTER TABLE public.paychecks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.paychecks FORCE ROW LEVEL SECURITY;
CREATE POLICY paychecks_tenant_isolation ON public.paychecks
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.paychecks TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.paychecks_id_seq TO nuggets_app;
CREATE TRIGGER update_paychecks_updated_at BEFORE UPDATE ON public.paychecks
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.paycheck_lines (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    paycheck_id integer NOT NULL,
    line_group character varying(20) NOT NULL,
    builtin_type character varying(40),
    category_id integer,
    description character varying(200) DEFAULT ''::character varying NOT NULL,
    amount numeric(12,2) NOT NULL,
    ytd_amount numeric(12,2),
    hours numeric(9,2),
    rate numeric(12,4),
    "position" integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT paycheck_lines_uuid_key UNIQUE (uuid),
    CONSTRAINT paycheck_lines_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT paycheck_lines_line_group_check CHECK (((line_group)::text = ANY (ARRAY[('earnings'::character varying)::text, ('taxes'::character varying)::text, ('retirement'::character varying)::text, ('health_benefits'::character varying)::text, ('other_deductions'::character varying)::text, ('employer_paid'::character varying)::text]))),
    CONSTRAINT paycheck_lines_builtin_type_check CHECK (((builtin_type)::text = ANY (ARRAY[('regular_pay'::character varying)::text, ('overtime'::character varying)::text, ('bonus'::character varying)::text, ('commission'::character varying)::text, ('paid_time_off'::character varying)::text, ('other_earnings'::character varying)::text, ('federal_income_tax'::character varying)::text, ('social_security'::character varying)::text, ('medicare'::character varying)::text, ('state_income_tax'::character varying)::text, ('local_income_tax'::character varying)::text, ('state_disability_paid_leave'::character varying)::text, ('traditional_401k'::character varying)::text, ('roth_401k'::character varying)::text, ('after_tax_401k'::character varying)::text, ('retirement_loan_repayment'::character varying)::text, ('hsa'::character varying)::text, ('health_fsa'::character varying)::text, ('dependent_care_fsa'::character varying)::text, ('medical'::character varying)::text, ('dental'::character varying)::text, ('vision'::character varying)::text, ('life_insurance'::character varying)::text, ('disability_insurance'::character varying)::text, ('union_dues'::character varying)::text, ('charity'::character varying)::text, ('garnishment'::character varying)::text, ('other_deduction'::character varying)::text, ('employer_401k_match'::character varying)::text, ('employer_hsa'::character varying)::text, ('employer_health_cost'::character varying)::text]))),
    CONSTRAINT paycheck_lines_one_category_check CHECK ((builtin_type IS NULL) <> (category_id IS NULL)),
    CONSTRAINT paycheck_lines_builtin_group_check CHECK (builtin_type IS NULL OR (line_group)::text = public.paycheck_builtin_group((builtin_type)::text)),
    CONSTRAINT paycheck_lines_hours_check CHECK ((hours IS NULL AND rate IS NULL) OR (line_group)::text = 'earnings'),
    CONSTRAINT paycheck_lines_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT paycheck_lines_paycheck_id_fkey FOREIGN KEY (tenant_id, paycheck_id)
        REFERENCES public.paychecks(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT paycheck_lines_category_id_fkey FOREIGN KEY (tenant_id, category_id)
        REFERENCES public.paycheck_categories(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_paycheck_lines_paycheck ON public.paycheck_lines USING btree (tenant_id, paycheck_id, "position");
CREATE INDEX idx_paycheck_lines_category ON public.paycheck_lines USING btree (tenant_id, category_id);

COMMENT ON TABLE public.paycheck_lines IS 'A paycheck''s lines, each under one category: a built-in type''s key (builtin_type) or one of the tenant''s categories (category_id).';
COMMENT ON COLUMN public.paycheck_lines.line_group IS 'The category''s group, stored so the totals check is SQL: a built-in key''s (paycheck_builtin_group) or the row''s (trg_paycheck_lines_category_group).';
COMMENT ON COLUMN public.paycheck_lines.description IS 'The line''s text as printed on the stub (the employer''s payroll wrote it).';
COMMENT ON COLUMN public.paycheck_lines.amount IS 'Pre-signed: earnings positive, taxes and deductions negative, employer-paid positive.';
COMMENT ON COLUMN public.paycheck_lines.ytd_amount IS 'The year-to-date amount, when the stub shows it, signed as the amount.';
COMMENT ON COLUMN public.paycheck_lines.hours IS 'An earnings line''s hours, when the stub shows them.';
COMMENT ON COLUMN public.paycheck_lines.rate IS 'An earnings line''s rate, when the stub shows it: a price, shown and never summed, and not checked against the amount (stubs round).';

ALTER TABLE public.paycheck_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.paycheck_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY paycheck_lines_tenant_isolation ON public.paycheck_lines
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.paycheck_lines TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.paycheck_lines_id_seq TO nuggets_app;
CREATE TRIGGER update_paycheck_lines_updated_at BEFORE UPDATE ON public.paycheck_lines
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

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

-- The totals, at COMMIT ---------------------------------------------------------------

CREATE FUNCTION public.assert_paycheck_totals(p_paycheck_id integer, p_tenant_id integer) RETURNS void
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

CREATE FUNCTION public.check_paycheck_totals() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    IF TG_TABLE_NAME = 'paychecks' THEN
        PERFORM public.assert_paycheck_totals(NEW.id, NEW.tenant_id);
    ELSIF TG_OP = 'INSERT' THEN
        PERFORM public.assert_paycheck_totals(NEW.paycheck_id, NEW.tenant_id);
    ELSIF TG_OP = 'DELETE' THEN
        PERFORM public.assert_paycheck_totals(OLD.paycheck_id, OLD.tenant_id);
    ELSE
        PERFORM public.assert_paycheck_totals(NEW.paycheck_id, NEW.tenant_id);
        IF OLD.paycheck_id IS DISTINCT FROM NEW.paycheck_id THEN
            PERFORM public.assert_paycheck_totals(OLD.paycheck_id, OLD.tenant_id);
        END IF;
    END IF;
    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.check_paycheck_totals() IS 'Constraint trigger on paychecks and paycheck_lines, deferred to COMMIT: the paychecks a row''s change touches still add up, checked under the row''s own tenant (assert_paycheck_totals).';

CREATE CONSTRAINT TRIGGER paychecks_totals AFTER INSERT OR UPDATE OF gross_pay, net_pay ON public.paychecks
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_paycheck_totals();
CREATE CONSTRAINT TRIGGER paycheck_lines_totals AFTER INSERT OR UPDATE OF paycheck_id, line_group, amount OR DELETE ON public.paycheck_lines
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_paycheck_totals();

-- Deposits and rules -------------------------------------------------------------------

CREATE TABLE public.paycheck_deposits (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    paycheck_id integer NOT NULL,
    transaction_id integer NOT NULL,
    created_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT paycheck_deposits_uuid_key UNIQUE (uuid),
    CONSTRAINT paycheck_deposits_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT paycheck_deposits_paycheck_transaction_key UNIQUE (tenant_id, paycheck_id, transaction_id),
    CONSTRAINT paycheck_deposits_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT paycheck_deposits_paycheck_id_fkey FOREIGN KEY (tenant_id, paycheck_id)
        REFERENCES public.paychecks(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT paycheck_deposits_transaction_id_fkey FOREIGN KEY (tenant_id, transaction_id)
        REFERENCES public.transactions(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT paycheck_deposits_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_paycheck_deposits_transaction ON public.paycheck_deposits USING btree (tenant_id, transaction_id);
CREATE INDEX idx_paycheck_deposits_created_by_user_id ON public.paycheck_deposits USING btree (created_by_user_id);

COMMENT ON TABLE public.paycheck_deposits IS 'The tenant''s transactions a paycheck was deposited as (several for a split direct deposit), linked by a member or an agent. A reference only: no transfer, nothing in the budget. Deleted with either side.';

ALTER TABLE public.paycheck_deposits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.paycheck_deposits FORCE ROW LEVEL SECURITY;
CREATE POLICY paycheck_deposits_tenant_isolation ON public.paycheck_deposits
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.paycheck_deposits TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.paycheck_deposits_id_seq TO nuggets_app;

CREATE TABLE public.paycheck_category_rules (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    employer_id integer NOT NULL,
    match_text character varying(200) NOT NULL,
    builtin_type character varying(40),
    category_id integer,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT paycheck_category_rules_uuid_key UNIQUE (uuid),
    CONSTRAINT paycheck_category_rules_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT paycheck_category_rules_match_key UNIQUE (tenant_id, employer_id, match_text),
    CONSTRAINT paycheck_category_rules_builtin_type_check CHECK (((builtin_type)::text = ANY (ARRAY[('regular_pay'::character varying)::text, ('overtime'::character varying)::text, ('bonus'::character varying)::text, ('commission'::character varying)::text, ('paid_time_off'::character varying)::text, ('other_earnings'::character varying)::text, ('federal_income_tax'::character varying)::text, ('social_security'::character varying)::text, ('medicare'::character varying)::text, ('state_income_tax'::character varying)::text, ('local_income_tax'::character varying)::text, ('state_disability_paid_leave'::character varying)::text, ('traditional_401k'::character varying)::text, ('roth_401k'::character varying)::text, ('after_tax_401k'::character varying)::text, ('retirement_loan_repayment'::character varying)::text, ('hsa'::character varying)::text, ('health_fsa'::character varying)::text, ('dependent_care_fsa'::character varying)::text, ('medical'::character varying)::text, ('dental'::character varying)::text, ('vision'::character varying)::text, ('life_insurance'::character varying)::text, ('disability_insurance'::character varying)::text, ('union_dues'::character varying)::text, ('charity'::character varying)::text, ('garnishment'::character varying)::text, ('other_deduction'::character varying)::text, ('employer_401k_match'::character varying)::text, ('employer_hsa'::character varying)::text, ('employer_health_cost'::character varying)::text]))),
    CONSTRAINT paycheck_category_rules_one_category_check CHECK ((builtin_type IS NULL) <> (category_id IS NULL)),
    CONSTRAINT paycheck_category_rules_match_text_check CHECK (length(btrim((match_text)::text)) > 0),
    CONSTRAINT paycheck_category_rules_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT paycheck_category_rules_employer_id_fkey FOREIGN KEY (tenant_id, employer_id)
        REFERENCES public.employers(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT paycheck_category_rules_category_id_fkey FOREIGN KEY (tenant_id, category_id)
        REFERENCES public.paycheck_categories(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT paycheck_category_rules_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT paycheck_category_rules_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_paycheck_category_rules_category ON public.paycheck_category_rules USING btree (tenant_id, category_id);
CREATE INDEX idx_paycheck_category_rules_created_by_user_id ON public.paycheck_category_rules USING btree (created_by_user_id);
CREATE INDEX idx_paycheck_category_rules_updated_by_user_id ON public.paycheck_category_rules USING btree (updated_by_user_id);

COMMENT ON TABLE public.paycheck_category_rules IS 'Per employer, the paycheck category a line description is filed under: made the first time one is classified, changed only on purpose.';
COMMENT ON COLUMN public.paycheck_category_rules.match_text IS 'A line description as printed (the employer''s payroll wrote it), as rules compare it: lower case, spaces collapsed, trimmed, its first 200 characters (paycheckMatchText).';

ALTER TABLE public.paycheck_category_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.paycheck_category_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY paycheck_category_rules_tenant_isolation ON public.paycheck_category_rules
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.paycheck_category_rules TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.paycheck_category_rules_id_seq TO nuggets_app;
CREATE TRIGGER update_paycheck_category_rules_updated_at BEFORE UPDATE ON public.paycheck_category_rules
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Attachments: a paystub's documents ----------------------------------------------------

ALTER TABLE public.attachments
    ADD COLUMN paycheck_id integer,
    ADD CONSTRAINT attachments_paycheck_id_fkey FOREIGN KEY (tenant_id, paycheck_id)
        REFERENCES public.paychecks(tenant_id, id) ON DELETE CASCADE,
    DROP CONSTRAINT attachments_has_relationship,
    ADD CONSTRAINT attachments_has_relationship CHECK (((budget_item_id IS NOT NULL) OR (transaction_id IS NOT NULL) OR (merchant_id IS NOT NULL) OR (holding_event_id IS NOT NULL) OR (paycheck_id IS NOT NULL)));

CREATE INDEX idx_attachments_paycheck_id ON public.attachments USING btree (paycheck_id);

COMMENT ON COLUMN public.attachments.paycheck_id IS 'The paycheck a document (its paystub) is attached to; deleted with it.';

-- === DOWN ===

-- The paychecks go, with their lines, deposit links, categories, rules and employers, and the
-- attachments that were a paycheck's only (their files stay on disk, as a cascade leaves them).
DELETE FROM public.attachments
 WHERE paycheck_id IS NOT NULL
   AND budget_item_id IS NULL AND transaction_id IS NULL AND merchant_id IS NULL AND holding_event_id IS NULL;
DROP INDEX public.idx_attachments_paycheck_id;
ALTER TABLE public.attachments
    DROP CONSTRAINT attachments_has_relationship,
    DROP CONSTRAINT attachments_paycheck_id_fkey,
    DROP COLUMN paycheck_id,
    ADD CONSTRAINT attachments_has_relationship CHECK (((budget_item_id IS NOT NULL) OR (transaction_id IS NOT NULL) OR (merchant_id IS NOT NULL) OR (holding_event_id IS NOT NULL)));

DROP TABLE public.paycheck_category_rules;
DROP TABLE public.paycheck_deposits;
DROP TABLE public.paycheck_lines;
DROP TABLE public.paychecks;
DROP TABLE public.paycheck_categories;
DROP TABLE public.employers;
DROP FUNCTION public.check_paycheck_totals();
DROP FUNCTION public.assert_paycheck_totals(integer, integer);
DROP FUNCTION public.check_paycheck_line_category();
DROP FUNCTION public.check_paycheck_category_tree();
DROP FUNCTION public.paycheck_builtin_treatment_fixed(text);
DROP FUNCTION public.paycheck_builtin_group(text);
