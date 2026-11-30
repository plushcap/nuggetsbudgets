-- Migration: w2 records
-- Created: 2026-11-30T20:04:01.308Z
--
-- W-2s: the employer's official statement of a household person's pay and withholding for a
-- tax year, kept as its boxes (fixed fields, never paycheck categories). @nuggets/shared w2s.ts
-- holds the vocabulary (W2_LINE_BOXES, W2_BOX12_CODES) and the request and answer shapes.
--
--  - employers.ein: the employer identification number as printed (box b, "12-3456789"), so an
--    agent can match a W-2 to an employer record by tax ID when the payroll company's name
--    differs. Not unique: two records may name one employer.
--  - w2s: a person's W-2 from an employer for a tax year, unique by (person, employer, tax year,
--    sequence): an employer issues a second W-2 for a year (more than four box 12 codes, or a
--    second EIN) as sequence 2. Each box is a column, as printed (never negative). A W-2c
--    replaces the W-2's figures (corrected), never a second record. What is never stored: box a
--    (the employee's Social Security number) and the employee's name and address (the person is
--    the employee); the employer's name and address are the employer record. Box 9 isn't kept.
--  - w2_lines: what repeats on a W-2, one row per printed entry: a box 12 code and its amount, a
--    box 14 label (the employer's own text) and its amount, or a line of boxes 15-20 (a state,
--    its wages and tax, a locality, its wages and tax). CHECKs tie each row's columns to its box.
--  - attachments.w2_id: a W-2's documents. Deleted with the W-2 (their files by the service).
--
-- Financial records, which grow with the household's years, not with use: no retention job. New,
-- empty tables, and a nullable column with no default on employers and on attachments: no rewrite.

-- Employers: the EIN as printed ------------------------------------------------------------

ALTER TABLE public.employers
    ADD COLUMN ein character varying(10),
    ADD CONSTRAINT employers_ein_check CHECK (((ein)::text ~ '^[0-9]{2}-[0-9]{7}$'::text));

COMMENT ON COLUMN public.employers.ein IS 'The employer identification number as its W-2s print it (box b, 12-3456789), to match a W-2 to this record when the payroll company''s name differs. Not unique.';

-- W-2s ------------------------------------------------------------------------------------

CREATE TABLE public.w2s (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    person_id integer NOT NULL,
    employer_id integer NOT NULL,
    tax_year smallint NOT NULL,
    sequence smallint DEFAULT 1 NOT NULL,
    employer_ein character varying(10),
    corrected boolean DEFAULT false NOT NULL,
    wages numeric(12,2) DEFAULT 0 NOT NULL,
    federal_income_tax numeric(12,2) DEFAULT 0 NOT NULL,
    social_security_wages numeric(12,2) DEFAULT 0 NOT NULL,
    social_security_tax numeric(12,2) DEFAULT 0 NOT NULL,
    medicare_wages numeric(12,2) DEFAULT 0 NOT NULL,
    medicare_tax numeric(12,2) DEFAULT 0 NOT NULL,
    social_security_tips numeric(12,2) DEFAULT 0 NOT NULL,
    allocated_tips numeric(12,2) DEFAULT 0 NOT NULL,
    dependent_care_benefits numeric(12,2) DEFAULT 0 NOT NULL,
    nonqualified_plans numeric(12,2) DEFAULT 0 NOT NULL,
    statutory_employee boolean DEFAULT false NOT NULL,
    retirement_plan boolean DEFAULT false NOT NULL,
    third_party_sick_pay boolean DEFAULT false NOT NULL,
    notes text,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT w2s_uuid_key UNIQUE (uuid),
    CONSTRAINT w2s_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT w2s_identity_key UNIQUE (tenant_id, person_id, employer_id, tax_year, sequence),
    CONSTRAINT w2s_tax_year_check CHECK (tax_year BETWEEN 1970 AND 2100),
    CONSTRAINT w2s_sequence_check CHECK (sequence BETWEEN 1 AND 99),
    CONSTRAINT w2s_employer_ein_check CHECK (((employer_ein)::text ~ '^[0-9]{2}-[0-9]{7}$'::text)),
    CONSTRAINT w2s_wages_check CHECK (wages >= 0),
    CONSTRAINT w2s_federal_income_tax_check CHECK (federal_income_tax >= 0),
    CONSTRAINT w2s_social_security_wages_check CHECK (social_security_wages >= 0),
    CONSTRAINT w2s_social_security_tax_check CHECK (social_security_tax >= 0),
    CONSTRAINT w2s_medicare_wages_check CHECK (medicare_wages >= 0),
    CONSTRAINT w2s_medicare_tax_check CHECK (medicare_tax >= 0),
    CONSTRAINT w2s_social_security_tips_check CHECK (social_security_tips >= 0),
    CONSTRAINT w2s_allocated_tips_check CHECK (allocated_tips >= 0),
    CONSTRAINT w2s_dependent_care_benefits_check CHECK (dependent_care_benefits >= 0),
    CONSTRAINT w2s_nonqualified_plans_check CHECK (nonqualified_plans >= 0),
    CONSTRAINT w2s_notes_check CHECK (length(notes) <= 1000),
    CONSTRAINT w2s_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT w2s_person_id_fkey FOREIGN KEY (tenant_id, person_id)
        REFERENCES public.household_people(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT w2s_employer_id_fkey FOREIGN KEY (tenant_id, employer_id)
        REFERENCES public.employers(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT w2s_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT w2s_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

-- The list, newest year first; the person's key is w2s_identity_key's prefix.
CREATE INDEX idx_w2s_tax_year ON public.w2s USING btree (tenant_id, tax_year DESC, id DESC);
CREATE INDEX idx_w2s_employer ON public.w2s USING btree (tenant_id, employer_id, tax_year);
CREATE INDEX idx_w2s_created_by_user_id ON public.w2s USING btree (created_by_user_id);
CREATE INDEX idx_w2s_updated_by_user_id ON public.w2s USING btree (updated_by_user_id);

COMMENT ON TABLE public.w2s IS 'A household person''s W-2 from an employer for a tax year: its boxes as printed, its repeating entries in w2_lines. Never stores box a (the employee''s Social Security number) or the employee''s name and address: the person is the employee, the employer record names the employer.';
COMMENT ON COLUMN public.w2s.tax_year IS 'The year the W-2 reports.';
COMMENT ON COLUMN public.w2s.sequence IS '1 for the employer''s W-2 of the year; 2 for a second (one with more than four box 12 codes, or under a second EIN), and so on. With the person, employer and tax year, what identifies a W-2.';
COMMENT ON COLUMN public.w2s.employer_ein IS 'Box b: the employer identification number, as printed (12-3456789).';
COMMENT ON COLUMN public.w2s.corrected IS 'The figures are a W-2c''s corrected amounts. A W-2c replaces the W-2''s figures; it is never a second record.';
COMMENT ON COLUMN public.w2s.wages IS 'Box 1: wages, tips, other compensation.';
COMMENT ON COLUMN public.w2s.federal_income_tax IS 'Box 2: federal income tax withheld.';
COMMENT ON COLUMN public.w2s.social_security_wages IS 'Box 3: Social Security wages.';
COMMENT ON COLUMN public.w2s.social_security_tax IS 'Box 4: Social Security tax withheld.';
COMMENT ON COLUMN public.w2s.medicare_wages IS 'Box 5: Medicare wages and tips.';
COMMENT ON COLUMN public.w2s.medicare_tax IS 'Box 6: Medicare tax withheld.';
COMMENT ON COLUMN public.w2s.social_security_tips IS 'Box 7: Social Security tips.';
COMMENT ON COLUMN public.w2s.allocated_tips IS 'Box 8: allocated tips.';
COMMENT ON COLUMN public.w2s.dependent_care_benefits IS 'Box 10: dependent care benefits.';
COMMENT ON COLUMN public.w2s.nonqualified_plans IS 'Box 11: nonqualified plans.';
COMMENT ON COLUMN public.w2s.statutory_employee IS 'Box 13: Statutory employee is checked.';
COMMENT ON COLUMN public.w2s.retirement_plan IS 'Box 13: Retirement plan is checked.';
COMMENT ON COLUMN public.w2s.third_party_sick_pay IS 'Box 13: Third-party sick pay is checked.';

ALTER TABLE public.w2s ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.w2s FORCE ROW LEVEL SECURITY;
CREATE POLICY w2s_tenant_isolation ON public.w2s
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.w2s TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.w2s_id_seq TO nuggets_app;
CREATE TRIGGER update_w2s_updated_at BEFORE UPDATE ON public.w2s
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- What repeats on a W-2 -------------------------------------------------------------------

CREATE TABLE public.w2_lines (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    w2_id integer NOT NULL,
    "position" smallint NOT NULL,
    box character varying(20) NOT NULL,
    code character varying(2),
    label character varying(100),
    amount numeric(12,2),
    state character(2),
    employer_state_id character varying(30),
    state_wages numeric(12,2),
    state_income_tax numeric(12,2),
    local_wages numeric(12,2),
    local_income_tax numeric(12,2),
    locality character varying(60),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT w2_lines_uuid_key UNIQUE (uuid),
    CONSTRAINT w2_lines_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT w2_lines_position_key UNIQUE (tenant_id, w2_id, "position"),
    CONSTRAINT w2_lines_position_check CHECK ("position" >= 0),
    CONSTRAINT w2_lines_box_check CHECK (((box)::text = ANY ((ARRAY['box_12'::character varying, 'box_14'::character varying, 'state_local'::character varying])::text[]))),
    CONSTRAINT w2_lines_code_check CHECK (((code)::text = ANY ((ARRAY['A'::character varying, 'B'::character varying, 'C'::character varying, 'D'::character varying, 'E'::character varying, 'F'::character varying, 'G'::character varying, 'H'::character varying, 'J'::character varying, 'K'::character varying, 'L'::character varying, 'M'::character varying, 'N'::character varying, 'P'::character varying, 'Q'::character varying, 'R'::character varying, 'S'::character varying, 'T'::character varying, 'V'::character varying, 'W'::character varying, 'Y'::character varying, 'Z'::character varying, 'AA'::character varying, 'BB'::character varying, 'CC'::character varying, 'DD'::character varying, 'EE'::character varying, 'FF'::character varying, 'GG'::character varying, 'HH'::character varying, 'II'::character varying])::text[]))),
    CONSTRAINT w2_lines_label_check CHECK (length(btrim((label)::text)) > 0),
    CONSTRAINT w2_lines_amount_check CHECK (amount >= 0),
    CONSTRAINT w2_lines_state_check CHECK ((state)::text ~ '^[A-Z]{2}$'::text),
    CONSTRAINT w2_lines_employer_state_id_check CHECK (length(btrim((employer_state_id)::text)) > 0),
    CONSTRAINT w2_lines_state_wages_check CHECK (state_wages >= 0),
    CONSTRAINT w2_lines_state_income_tax_check CHECK (state_income_tax >= 0),
    CONSTRAINT w2_lines_local_wages_check CHECK (local_wages >= 0),
    CONSTRAINT w2_lines_local_income_tax_check CHECK (local_income_tax >= 0),
    CONSTRAINT w2_lines_locality_check CHECK (length(btrim((locality)::text)) > 0),
    -- Each box's columns, and no other's.
    CONSTRAINT w2_lines_box_12_fields_check CHECK (((box)::text <> 'box_12'::text) OR (code IS NOT NULL AND amount IS NOT NULL AND label IS NULL
        AND state IS NULL AND employer_state_id IS NULL AND state_wages IS NULL AND state_income_tax IS NULL
        AND local_wages IS NULL AND local_income_tax IS NULL AND locality IS NULL)),
    CONSTRAINT w2_lines_box_14_fields_check CHECK (((box)::text <> 'box_14'::text) OR (label IS NOT NULL AND amount IS NOT NULL AND code IS NULL
        AND state IS NULL AND employer_state_id IS NULL AND state_wages IS NULL AND state_income_tax IS NULL
        AND local_wages IS NULL AND local_income_tax IS NULL AND locality IS NULL)),
    CONSTRAINT w2_lines_state_local_fields_check CHECK (((box)::text <> 'state_local'::text) OR ((state IS NOT NULL OR locality IS NOT NULL)
        AND code IS NULL AND label IS NULL AND amount IS NULL)),
    CONSTRAINT w2_lines_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT w2_lines_w2_id_fkey FOREIGN KEY (tenant_id, w2_id)
        REFERENCES public.w2s(tenant_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE public.w2_lines IS 'What repeats on a W-2, one row per printed entry, in its order (position): a box 12 code and amount, a box 14 label and amount, or one line of boxes 15-20. The CHECKs tie each row''s columns to its box.';
COMMENT ON COLUMN public.w2_lines.box IS 'box_12 (code and amount), box_14 (label and amount) or state_local (one printed line of boxes 15-20: a state or a locality, or both).';
COMMENT ON COLUMN public.w2_lines.code IS 'Box 12: the IRS code (W2_BOX12_CODES in @nuggets/shared: D is elective deferrals to a 401(k), DD the cost of employer-sponsored health coverage, ...).';
COMMENT ON COLUMN public.w2_lines.label IS 'Box 14: the employer''s own label, as printed (the employer''s payroll wrote it).';
COMMENT ON COLUMN public.w2_lines.amount IS 'Box 12 or box 14: the amount, as printed (never negative).';
COMMENT ON COLUMN public.w2_lines.state IS 'Box 15: the state''s two-letter code.';
COMMENT ON COLUMN public.w2_lines.employer_state_id IS 'Box 15: the employer''s state ID number, as printed.';
COMMENT ON COLUMN public.w2_lines.state_wages IS 'Box 16: state wages, tips, etc.';
COMMENT ON COLUMN public.w2_lines.state_income_tax IS 'Box 17: state income tax.';
COMMENT ON COLUMN public.w2_lines.local_wages IS 'Box 18: local wages, tips, etc.';
COMMENT ON COLUMN public.w2_lines.local_income_tax IS 'Box 19: local income tax.';
COMMENT ON COLUMN public.w2_lines.locality IS 'Box 20: the locality''s name, as printed.';

ALTER TABLE public.w2_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.w2_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY w2_lines_tenant_isolation ON public.w2_lines
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.w2_lines TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.w2_lines_id_seq TO nuggets_app;
CREATE TRIGGER update_w2_lines_updated_at BEFORE UPDATE ON public.w2_lines
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Attachments: a W-2's documents ----------------------------------------------------------

ALTER TABLE public.attachments
    ADD COLUMN w2_id integer,
    ADD CONSTRAINT attachments_w2_id_fkey FOREIGN KEY (tenant_id, w2_id)
        REFERENCES public.w2s(tenant_id, id) ON DELETE CASCADE,
    DROP CONSTRAINT attachments_has_relationship,
    ADD CONSTRAINT attachments_has_relationship CHECK (((budget_item_id IS NOT NULL) OR (transaction_id IS NOT NULL) OR (merchant_id IS NOT NULL) OR (holding_event_id IS NOT NULL) OR (paycheck_id IS NOT NULL) OR (goal_id IS NOT NULL) OR (w2_id IS NOT NULL)));

CREATE INDEX idx_attachments_w2_id ON public.attachments USING btree (w2_id);

COMMENT ON COLUMN public.attachments.w2_id IS 'The W-2 a document (the form, or its W-2c) is attached to; deleted with it.';

-- === DOWN ===

-- The W-2s go, with their lines and the attachments that were a W-2's only (their files stay on
-- disk, as a cascade leaves them), and the employers' EINs.
DELETE FROM public.attachments
 WHERE w2_id IS NOT NULL
   AND budget_item_id IS NULL AND transaction_id IS NULL AND merchant_id IS NULL AND holding_event_id IS NULL
   AND paycheck_id IS NULL AND goal_id IS NULL;
DROP INDEX public.idx_attachments_w2_id;
ALTER TABLE public.attachments
    DROP CONSTRAINT attachments_has_relationship,
    DROP CONSTRAINT attachments_w2_id_fkey,
    DROP COLUMN w2_id,
    ADD CONSTRAINT attachments_has_relationship CHECK (((budget_item_id IS NOT NULL) OR (transaction_id IS NOT NULL) OR (merchant_id IS NOT NULL) OR (holding_event_id IS NOT NULL) OR (paycheck_id IS NOT NULL) OR (goal_id IS NOT NULL)));

DROP TABLE public.w2_lines;
DROP TABLE public.w2s;

ALTER TABLE public.employers
    DROP CONSTRAINT employers_ein_check,
    DROP COLUMN ein;
