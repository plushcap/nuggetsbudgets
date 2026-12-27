-- Migration: what an investment account's transactions are, and three more tax types
-- Created: 2026-12-27T16:00:00.000Z
--
-- A transaction in an investment account has an activity type: a contribution, a fee, an exchange.
-- The kinds are fixed (@nuggets/shared investmentActivity.ts), as the reports read them. Nuggets
-- works out most rows' kind from the bank's wording when it reads them, so that isn't stored; what
-- a person or an imported file said is:
--
--  - investment_activity_types: the household's names. With is_built_in, its name for the kind
--    itself; without, a type of its own that counts as the kind. Neither is seeded.
--  - transaction_activities: the kind (and own type) a person gave a transaction.
--  - activity_wordings: the kind of every row of an account with the same wording and direction.
--  - investment_activity_details: a row's source (pre-tax, Roth, …), investment, shares and the
--    amount the reports count. A bank row that adds several contributions up has one for each. One
--    with no transaction moved no money (an opening balance, a split): its date and kind are here.
--
-- They are kept apart from transactions, so writing them changes no transaction, a closed month's
-- included. Financial records a person or an import writes: no retention job. New, empty tables,
-- and a wider CHECK on a small one.

CREATE TABLE public.investment_activity_types (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    kind text NOT NULL,
    name text NOT NULL,
    is_built_in boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT investment_activity_types_uuid_key UNIQUE (uuid),
    CONSTRAINT investment_activity_types_tenant_id_key UNIQUE (tenant_id, id),
    CONSTRAINT investment_activity_types_kind_check CHECK ((kind = ANY (ARRAY['contribution'::text, 'rollover'::text, 'shares_received'::text, 'withdrawal'::text, 'dividend'::text, 'interest'::text, 'capital_gain_distribution'::text, 'realized_gain'::text, 'fee'::text, 'advisory_fee'::text, 'trading_fee'::text, 'plan_fee'::text, 'regulatory_fee'::text, 'tax_withheld'::text, 'transfer'::text, 'roth_conversion'::text, 'exchange'::text, 'purchase'::text, 'sale'::text, 'dividend_reinvestment'::text, 'return_of_capital'::text, 'stock_split'::text, 'merger_spinoff'::text, 'opening_balance'::text, 'balance_adjustment'::text]))),
    CONSTRAINT investment_activity_types_name_check CHECK (((name <> ''::text) AND (length(name) <= 60))),
    CONSTRAINT investment_activity_types_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)
);
CREATE UNIQUE INDEX idx_investment_activity_types_name ON public.investment_activity_types USING btree (tenant_id, lower(name));
CREATE UNIQUE INDEX idx_investment_activity_types_built_in ON public.investment_activity_types USING btree (tenant_id, kind) WHERE is_built_in;
COMMENT ON TABLE public.investment_activity_types IS 'A household''s names for the built-in activity kinds, and its own types under them.';

CREATE TABLE public.transaction_activities (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    transaction_id integer NOT NULL,
    kind text NOT NULL,
    activity_type_id integer,
    user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT transaction_activities_uuid_key UNIQUE (uuid),
    CONSTRAINT transaction_activities_transaction_key UNIQUE (tenant_id, transaction_id),
    CONSTRAINT transaction_activities_kind_check CHECK ((kind = ANY (ARRAY['contribution'::text, 'rollover'::text, 'shares_received'::text, 'withdrawal'::text, 'dividend'::text, 'interest'::text, 'capital_gain_distribution'::text, 'realized_gain'::text, 'fee'::text, 'advisory_fee'::text, 'trading_fee'::text, 'plan_fee'::text, 'regulatory_fee'::text, 'tax_withheld'::text, 'transfer'::text, 'roth_conversion'::text, 'exchange'::text, 'purchase'::text, 'sale'::text, 'dividend_reinvestment'::text, 'return_of_capital'::text, 'stock_split'::text, 'merger_spinoff'::text, 'opening_balance'::text, 'balance_adjustment'::text]))),
    CONSTRAINT transaction_activities_transaction_id_fkey FOREIGN KEY (tenant_id, transaction_id)
        REFERENCES public.transactions(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT transaction_activities_activity_type_id_fkey FOREIGN KEY (tenant_id, activity_type_id)
        REFERENCES public.investment_activity_types(tenant_id, id) ON DELETE SET NULL (activity_type_id),
    CONSTRAINT transaction_activities_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT transaction_activities_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)
);
CREATE INDEX idx_transaction_activities_type ON public.transaction_activities USING btree (tenant_id, activity_type_id) WHERE (activity_type_id IS NOT NULL);
CREATE INDEX idx_transaction_activities_user_id ON public.transaction_activities USING btree (user_id);
COMMENT ON TABLE public.transaction_activities IS 'The activity type a person or an import gave a transaction; it goes before what the app finds.';

CREATE TABLE public.activity_wordings (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    account_id integer NOT NULL,
    wording_key text NOT NULL,
    money_in boolean NOT NULL,
    kind text NOT NULL,
    activity_type_id integer,
    user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT activity_wordings_uuid_key UNIQUE (uuid),
    CONSTRAINT activity_wordings_wording_key UNIQUE (tenant_id, account_id, wording_key, money_in),
    CONSTRAINT activity_wordings_wording_check CHECK (((wording_key <> ''::text) AND (length(wording_key) <= 500))),
    CONSTRAINT activity_wordings_kind_check CHECK ((kind = ANY (ARRAY['contribution'::text, 'rollover'::text, 'shares_received'::text, 'withdrawal'::text, 'dividend'::text, 'interest'::text, 'capital_gain_distribution'::text, 'realized_gain'::text, 'fee'::text, 'advisory_fee'::text, 'trading_fee'::text, 'plan_fee'::text, 'regulatory_fee'::text, 'tax_withheld'::text, 'transfer'::text, 'roth_conversion'::text, 'exchange'::text, 'purchase'::text, 'sale'::text, 'dividend_reinvestment'::text, 'return_of_capital'::text, 'stock_split'::text, 'merger_spinoff'::text, 'opening_balance'::text, 'balance_adjustment'::text]))),
    CONSTRAINT activity_wordings_account_id_fkey FOREIGN KEY (tenant_id, account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT activity_wordings_activity_type_id_fkey FOREIGN KEY (tenant_id, activity_type_id)
        REFERENCES public.investment_activity_types(tenant_id, id) ON DELETE SET NULL (activity_type_id),
    CONSTRAINT activity_wordings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT activity_wordings_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)
);
CREATE INDEX idx_activity_wordings_type ON public.activity_wordings USING btree (tenant_id, activity_type_id) WHERE (activity_type_id IS NOT NULL);
CREATE INDEX idx_activity_wordings_user_id ON public.activity_wordings USING btree (user_id);
COMMENT ON TABLE public.activity_wordings IS 'The activity type of an account''s rows with the same wording and direction, as a person said.';

CREATE TABLE public.investment_activity_details (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    account_id integer NOT NULL,
    transaction_id integer,
    offset_transaction_id integer,
    record_date date,
    record_kind text,
    source text,
    investment text,
    shares numeric(18,6),
    amount numeric(12,2),
    external_id text,
    user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT investment_activity_details_uuid_key UNIQUE (uuid),
    CONSTRAINT investment_activity_details_external_key UNIQUE (tenant_id, account_id, external_id),
    CONSTRAINT investment_activity_details_record_check CHECK ((((transaction_id IS NOT NULL) AND (record_date IS NULL) AND (record_kind IS NULL)) OR ((transaction_id IS NULL) AND (record_date IS NOT NULL) AND (record_kind IS NOT NULL) AND (amount IS NOT NULL)))),
    CONSTRAINT investment_activity_details_record_kind_check CHECK ((record_kind = ANY (ARRAY['contribution'::text, 'rollover'::text, 'shares_received'::text, 'withdrawal'::text, 'dividend'::text, 'interest'::text, 'capital_gain_distribution'::text, 'realized_gain'::text, 'fee'::text, 'advisory_fee'::text, 'trading_fee'::text, 'plan_fee'::text, 'regulatory_fee'::text, 'tax_withheld'::text, 'transfer'::text, 'roth_conversion'::text, 'exchange'::text, 'purchase'::text, 'sale'::text, 'dividend_reinvestment'::text, 'return_of_capital'::text, 'stock_split'::text, 'merger_spinoff'::text, 'opening_balance'::text, 'balance_adjustment'::text]))),
    CONSTRAINT investment_activity_details_source_check CHECK ((source = ANY (ARRAY['pre_tax'::text, 'roth'::text, 'after_tax'::text, 'roth_in_plan_conversion'::text, 'employer_match'::text, 'roth_employer_match'::text, 'rollover'::text, 'roth_rollover'::text, 'profit_sharing'::text]))),
    CONSTRAINT investment_activity_details_investment_check CHECK (((investment <> ''::text) AND (length(investment) <= 200))),
    CONSTRAINT investment_activity_details_account_id_fkey FOREIGN KEY (tenant_id, account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT investment_activity_details_transaction_id_fkey FOREIGN KEY (tenant_id, transaction_id)
        REFERENCES public.transactions(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT investment_activity_details_offset_fkey FOREIGN KEY (tenant_id, offset_transaction_id)
        REFERENCES public.transactions(tenant_id, id) ON DELETE SET NULL (offset_transaction_id),
    CONSTRAINT investment_activity_details_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT investment_activity_details_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)
);
CREATE INDEX idx_investment_activity_details_transaction ON public.investment_activity_details USING btree (tenant_id, transaction_id) WHERE (transaction_id IS NOT NULL);
CREATE INDEX idx_investment_activity_details_offset ON public.investment_activity_details USING btree (tenant_id, offset_transaction_id) WHERE (offset_transaction_id IS NOT NULL);
CREATE INDEX idx_investment_activity_details_user_id ON public.investment_activity_details USING btree (user_id);
COMMENT ON TABLE public.investment_activity_details IS 'The source, investment, shares and counted amount of an investment row; one with no transaction moved no money.';

ALTER TABLE public.investment_activity_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.investment_activity_types FORCE ROW LEVEL SECURITY;
CREATE POLICY investment_activity_types_tenant_isolation ON public.investment_activity_types
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.investment_activity_types TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.investment_activity_types_id_seq TO nuggets_app;
CREATE TRIGGER update_investment_activity_types_updated_at BEFORE UPDATE ON public.investment_activity_types
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.transaction_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transaction_activities FORCE ROW LEVEL SECURITY;
CREATE POLICY transaction_activities_tenant_isolation ON public.transaction_activities
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.transaction_activities TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.transaction_activities_id_seq TO nuggets_app;
CREATE TRIGGER update_transaction_activities_updated_at BEFORE UPDATE ON public.transaction_activities
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.activity_wordings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_wordings FORCE ROW LEVEL SECURITY;
CREATE POLICY activity_wordings_tenant_isolation ON public.activity_wordings
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.activity_wordings TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.activity_wordings_id_seq TO nuggets_app;
CREATE TRIGGER update_activity_wordings_updated_at BEFORE UPDATE ON public.activity_wordings
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.investment_activity_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.investment_activity_details FORCE ROW LEVEL SECURITY;
CREATE POLICY investment_activity_details_tenant_isolation ON public.investment_activity_details
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.investment_activity_details TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.investment_activity_details_id_seq TO nuggets_app;
CREATE TRIGGER update_investment_activity_details_updated_at BEFORE UPDATE ON public.investment_activity_details
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.transaction_tax_types DROP CONSTRAINT transaction_tax_types_tax_type_check;
ALTER TABLE public.transaction_tax_types ADD CONSTRAINT transaction_tax_types_tax_type_check
    CHECK ((tax_type = ANY (ARRAY['dividend'::text, 'interest'::text, 'charitable_gift'::text, 'property_tax'::text, 'none'::text])));

-- === DOWN ===

-- The three added types have no place in the older CHECK.
DELETE FROM public.transaction_tax_types WHERE tax_type = ANY (ARRAY['interest'::text, 'charitable_gift'::text, 'property_tax'::text]);
ALTER TABLE public.transaction_tax_types DROP CONSTRAINT transaction_tax_types_tax_type_check;
ALTER TABLE public.transaction_tax_types ADD CONSTRAINT transaction_tax_types_tax_type_check
    CHECK ((tax_type = ANY (ARRAY['dividend'::text, 'none'::text])));
DROP TABLE public.investment_activity_details;
DROP TABLE public.activity_wordings;
DROP TABLE public.transaction_activities;
DROP TABLE public.investment_activity_types;
