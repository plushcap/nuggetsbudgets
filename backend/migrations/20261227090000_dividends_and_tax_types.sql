-- Migration: a transaction's tax type, and dividends
-- Created: 2026-12-27T09:00:00.000Z
--
-- What a transaction means for taxes, apart from its category and tags, which people rename. The
-- first type is a dividend. Nuggets works out which transactions are dividends when it reads them
-- (@nuggets/shared dividends.ts), so none of that is stored; what a person said is:
--
--  - transaction_tax_types: the tax type a person gave a transaction, which goes before what
--    Nuggets finds. 'none' is not for taxes. One at most; kept apart from transactions, as
--    transaction_categories is, so writing it changes no transaction. A new type is one more value.
--  - dividend_fund_names: which security a name in an account's transactions is, once a person said.
--  - securities.qualified_dividend_percent: how much of its dividends is qualified, which no bank
--    transaction says.
--  - dividend_statements: an account's 1099-DIV for a year, which replaces what was found there.
--
-- Rows a person writes, few a year: no retention job. New, empty tables and a nullable column with
-- no default: no rewrite.

CREATE TABLE public.transaction_tax_types (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    transaction_id integer NOT NULL,
    tax_type text NOT NULL,
    user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT transaction_tax_types_uuid_key UNIQUE (uuid),
    CONSTRAINT transaction_tax_types_transaction_key UNIQUE (tenant_id, transaction_id),
    CONSTRAINT transaction_tax_types_tax_type_check CHECK ((tax_type = ANY (ARRAY['dividend'::text, 'none'::text]))),
    CONSTRAINT transaction_tax_types_transaction_id_fkey FOREIGN KEY (tenant_id, transaction_id)
        REFERENCES public.transactions(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT transaction_tax_types_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT transaction_tax_types_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)
);
CREATE INDEX idx_transaction_tax_types_user_id ON public.transaction_tax_types USING btree (user_id);
COMMENT ON TABLE public.transaction_tax_types IS 'The tax type a person gave a transaction; it goes before what the app finds.';

CREATE TABLE public.dividend_fund_names (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    account_id integer NOT NULL,
    name_key text NOT NULL,
    security_id integer NOT NULL,
    user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT dividend_fund_names_uuid_key UNIQUE (uuid),
    CONSTRAINT dividend_fund_names_name_key UNIQUE (tenant_id, account_id, name_key),
    CONSTRAINT dividend_fund_names_name_check CHECK (((name_key <> ''::text) AND (length(name_key) <= 500))),
    CONSTRAINT dividend_fund_names_account_id_fkey FOREIGN KEY (tenant_id, account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT dividend_fund_names_security_id_fkey FOREIGN KEY (tenant_id, security_id)
        REFERENCES public.securities(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT dividend_fund_names_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT dividend_fund_names_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)
);
CREATE INDEX idx_dividend_fund_names_security ON public.dividend_fund_names USING btree (tenant_id, security_id);
CREATE INDEX idx_dividend_fund_names_user_id ON public.dividend_fund_names USING btree (user_id);
COMMENT ON TABLE public.dividend_fund_names IS 'Which security a name in an account''s transactions is, as a person said.';

CREATE TABLE public.dividend_statements (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    account_id integer NOT NULL,
    tax_year smallint NOT NULL,
    ordinary_dividends numeric(12,2) NOT NULL,
    qualified_dividends numeric(12,2) NOT NULL,
    capital_gain_distributions numeric(12,2) DEFAULT 0 NOT NULL,
    user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT dividend_statements_uuid_key UNIQUE (uuid),
    CONSTRAINT dividend_statements_year_key UNIQUE (tenant_id, account_id, tax_year),
    CONSTRAINT dividend_statements_year_check CHECK (((tax_year >= 1970) AND (tax_year <= 2100))),
    CONSTRAINT dividend_statements_amounts_check CHECK (((qualified_dividends >= (0)::numeric) AND (qualified_dividends <= ordinary_dividends) AND (capital_gain_distributions >= (0)::numeric))),
    CONSTRAINT dividend_statements_account_id_fkey FOREIGN KEY (tenant_id, account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT dividend_statements_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT dividend_statements_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)
);
CREATE INDEX idx_dividend_statements_user_id ON public.dividend_statements USING btree (user_id);
COMMENT ON TABLE public.dividend_statements IS 'An account''s 1099-DIV for a year: boxes 1a, 1b and 2a. It replaces the dividends found there.';

ALTER TABLE public.securities ADD COLUMN qualified_dividend_percent numeric(5,2)
    CONSTRAINT securities_qualified_dividend_percent_check CHECK (((qualified_dividend_percent >= (0)::numeric) AND (qualified_dividend_percent <= (100)::numeric)));
COMMENT ON COLUMN public.securities.qualified_dividend_percent IS 'How much of its dividends is qualified, in percent; null when nobody has said.';

ALTER TABLE public.transaction_tax_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transaction_tax_types FORCE ROW LEVEL SECURITY;
CREATE POLICY transaction_tax_types_tenant_isolation ON public.transaction_tax_types
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.transaction_tax_types TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.transaction_tax_types_id_seq TO nuggets_app;
CREATE TRIGGER update_transaction_tax_types_updated_at BEFORE UPDATE ON public.transaction_tax_types
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.dividend_fund_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dividend_fund_names FORCE ROW LEVEL SECURITY;
CREATE POLICY dividend_fund_names_tenant_isolation ON public.dividend_fund_names
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.dividend_fund_names TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.dividend_fund_names_id_seq TO nuggets_app;
CREATE TRIGGER update_dividend_fund_names_updated_at BEFORE UPDATE ON public.dividend_fund_names
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.dividend_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dividend_statements FORCE ROW LEVEL SECURITY;
CREATE POLICY dividend_statements_tenant_isolation ON public.dividend_statements
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.dividend_statements TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.dividend_statements_id_seq TO nuggets_app;
CREATE TRIGGER update_dividend_statements_updated_at BEFORE UPDATE ON public.dividend_statements
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- === DOWN ===

ALTER TABLE public.securities DROP COLUMN qualified_dividend_percent;
DROP TABLE public.dividend_statements;
DROP TABLE public.dividend_fund_names;
DROP TABLE public.transaction_tax_types;
