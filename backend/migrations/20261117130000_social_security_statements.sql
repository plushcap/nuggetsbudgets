-- Migration: social security statements
-- Created: 2026-11-17T13:00:00.000Z
--
-- social_security_statements: the latest SSA Statement a household person uploaded (adults only:
-- self, spouse or partner; the service refuses others), one per person, a new upload replacing it.
-- What the statement says, parsed on the server: its date, the birth date on it (compared with the
-- person's, never used in its place), SSA's estimates (whole dollars a month, as given) and the
-- earnings record by year. Not the name on it, and not the file. A retirement plan computes the
-- person's benefit at full retirement age from the earnings (socialSecurityEarnings.ts in
-- @nuggets/shared) in place of a typed figure.
--
-- A new, empty table. One row per person at most, so it doesn't grow with use: no retention job.
-- The person's delete takes their statement with it.

CREATE TABLE public.social_security_statements (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    person_id integer NOT NULL,
    statement_date date NOT NULL,
    birth_date date,
    full_retirement_age_months integer,
    full_retirement_estimate numeric(12,2),
    estimates jsonb DEFAULT '{}'::jsonb NOT NULL,
    earnings jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT social_security_statements_uuid_key UNIQUE (uuid),
    CONSTRAINT social_security_statements_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT social_security_statements_person_key UNIQUE (tenant_id, person_id),
    CONSTRAINT social_security_statements_fra_age_check CHECK (full_retirement_age_months BETWEEN 720 AND 840),
    CONSTRAINT social_security_statements_fra_estimate_check CHECK (full_retirement_estimate >= 0),
    CONSTRAINT social_security_statements_estimates_check CHECK (jsonb_typeof(estimates) = 'object'),
    CONSTRAINT social_security_statements_earnings_check CHECK (jsonb_typeof(earnings) = 'array'),
    CONSTRAINT social_security_statements_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT social_security_statements_person_id_fkey FOREIGN KEY (tenant_id, person_id)
        REFERENCES public.household_people(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT social_security_statements_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT social_security_statements_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_social_security_statements_created_by_user_id ON public.social_security_statements USING btree (created_by_user_id);
CREATE INDEX idx_social_security_statements_updated_by_user_id ON public.social_security_statements USING btree (updated_by_user_id);

COMMENT ON TABLE public.social_security_statements IS 'The latest SSA Statement of a household person (one per person): its date, estimates and earnings record, parsed on upload. Not the name on it, nor the file.';
COMMENT ON COLUMN public.social_security_statements.statement_date IS 'The statement file''s creation date.';
COMMENT ON COLUMN public.social_security_statements.birth_date IS 'The date of birth on the statement, to compare with the person''s; never used in its place.';
COMMENT ON COLUMN public.social_security_statements.full_retirement_age_months IS 'The full retirement age the statement gives, in months.';
COMMENT ON COLUMN public.social_security_statements.full_retirement_estimate IS 'SSA''s estimate a month at full retirement age, whole dollars as given; NULL when the statement has none.';
COMMENT ON COLUMN public.social_security_statements.estimates IS 'SSA''s other estimates, whole dollars a month as given (socialSecurityStatementEstimatesSchema in @nuggets/shared): by claim age, early, delayed, disability, survivors and the death benefit.';
COMMENT ON COLUMN public.social_security_statements.earnings IS 'The earnings record by year, [{"year": 2020, "fica": "52000.00", "medicare": "52000.00"}], null where a year isn''t posted yet.';

ALTER TABLE public.social_security_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_security_statements FORCE ROW LEVEL SECURITY;
CREATE POLICY social_security_statements_tenant_isolation ON public.social_security_statements
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.social_security_statements TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.social_security_statements_id_seq TO nuggets_app;
CREATE TRIGGER update_social_security_statements_updated_at BEFORE UPDATE ON public.social_security_statements
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- === DOWN ===

DROP TABLE public.social_security_statements;
