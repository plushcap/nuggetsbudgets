-- Migration: pay years
-- Created: 2026-11-30T21:51:35.577Z
--
-- Pay years: a household person's pay for one tax year, made complete from their W-2s where
-- paychecks are missing, compared with their paystubs box by box (services/payYears), and
-- closable. A row exists once a year has been closed: closing it saves the year's summary as it
-- stood (statement: the comparison, the pay and the checks, money in cents, payYearStatementSchema
-- in @nuggets/shared); reopening it (a ledger admin) clears closed_at, closed_by_user_id and the
-- statement, and keeps the row. While a year is closed, its paychecks (by pay date) and its W-2s
-- (by tax year) are read-only: the services refuse a write (409 PAY_YEAR_CLOSED) under a
-- per-person, per-year advisory lock that closing takes exclusive.
--
-- A new, empty table: no rewrite. A person's closed pay years keep them from being deleted
-- (ON DELETE RESTRICT, and the person delete refuses first); a reopened year's row goes with them.

CREATE TABLE public.pay_years (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    person_id integer NOT NULL,
    tax_year smallint NOT NULL,
    closed_at timestamp with time zone,
    closed_by_user_id integer,
    statement jsonb,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT pay_years_uuid_key UNIQUE (uuid),
    CONSTRAINT pay_years_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT pay_years_person_year_key UNIQUE (tenant_id, person_id, tax_year),
    CONSTRAINT pay_years_tax_year_check CHECK (tax_year BETWEEN 1970 AND 2100),
    -- A closed year has its statement; an open one has neither a statement nor a closer.
    CONSTRAINT pay_years_statement_check CHECK ((closed_at IS NULL) = (statement IS NULL)),
    CONSTRAINT pay_years_statement_object_check CHECK (jsonb_typeof(statement) = 'object'),
    CONSTRAINT pay_years_closed_by_check CHECK (closed_at IS NOT NULL OR closed_by_user_id IS NULL),
    CONSTRAINT pay_years_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT pay_years_person_id_fkey FOREIGN KEY (tenant_id, person_id)
        REFERENCES public.household_people(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT pay_years_closed_by_user_id_fkey FOREIGN KEY (closed_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT pay_years_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT pay_years_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_pay_years_closed_by_user_id ON public.pay_years USING btree (closed_by_user_id);
CREATE INDEX idx_pay_years_created_by_user_id ON public.pay_years USING btree (created_by_user_id);
CREATE INDEX idx_pay_years_updated_by_user_id ON public.pay_years USING btree (updated_by_user_id);

COMMENT ON TABLE public.pay_years IS 'A household person''s pay year (a tax year), once it has been closed: while closed_at is set, its paychecks (by pay date) and W-2s (by tax year) are read-only. Reopening clears closed_at, closed_by_user_id and statement, and keeps the row.';
COMMENT ON COLUMN public.pay_years.tax_year IS 'The calendar year: a paycheck''s is its pay date''s, a W-2''s its tax year.';
COMMENT ON COLUMN public.pay_years.closed_at IS 'When the year was closed; NULL while it is open (never closed, or reopened).';
COMMENT ON COLUMN public.pay_years.statement IS 'The year''s summary as it stood at the close (payYearStatementSchema in @nuggets/shared: each employer''s comparison of its W-2s with its stubs, the pay and the checks, money in cents); NULL while open.';

ALTER TABLE public.pay_years ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_years FORCE ROW LEVEL SECURITY;
CREATE POLICY pay_years_tenant_isolation ON public.pay_years
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pay_years TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.pay_years_id_seq TO nuggets_app;
CREATE TRIGGER update_pay_years_updated_at BEFORE UPDATE ON public.pay_years
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- === DOWN ===

-- The years' closes go with it: their paychecks and W-2s can be written again.
DROP TABLE public.pay_years;
