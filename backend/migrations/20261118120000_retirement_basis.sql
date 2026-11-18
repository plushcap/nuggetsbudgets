-- Migration: what a retirement account's money counts as for tax
-- Created: 2026-11-18T12:00:00.000Z
--
-- A bank feed says that money went into or out of a retirement account, not what it counts as for
-- tax: a 401(k) deposit doesn't say pre-tax, Roth or the employer's match, and a Roth IRA's balance
-- doesn't say how much of it is contributions (free of tax and the 10% at any age), conversions
-- (each owing the 10% for five tax years) or earnings. These tables record it beside the
-- transactions, never editing one, so a closed budget period doesn't stop it being said:
--
--  - retirement_basis_entries: what an amount counts as. Most belong to a transaction of the
--    account (its deposit or its withdrawal: their amounts add up to at most the transaction's, in
--    its sign; the service checks it); the others are an opening basis, a correction, or a
--    conversion or rollover inside the account, with no transaction. `amount` is pre-signed, in
--    positive, out negative. `origin` says who said it: a rule, the plan's contribution split, a
--    member or an agent; a rule never replaces a member's. A deposit early in the year into an IRA
--    may be for the year before (until the filing deadline): `needs_confirmation` says a rule
--    tagged it with the date's year and a member should check it.
--  - retirement_basis_rules: how the bank sync tags an account's new transactions, first match
--    by priority: by direction, the other account of a transfer, and the description.
--  - accounts.roth_first_tax_year: the tax year of the account's first Roth contribution, which
--    starts the five-year clock for its earnings; NULL: the earliest Roth entry's year.
--
-- New, empty tables, which grow with the transactions they describe (they're deleted with them),
-- not with use: no retention job. One nullable column on accounts, no default: no rewrite.

ALTER TABLE public.accounts
    ADD COLUMN roth_first_tax_year integer,
    ADD CONSTRAINT accounts_roth_first_tax_year_check CHECK (roth_first_tax_year BETWEEN 1998 AND 2999);

COMMENT ON COLUMN public.accounts.roth_first_tax_year IS 'The tax year of the first Roth contribution to the account, which starts the five-year clock for its earnings; NULL: the earliest Roth entry''s year.';

CREATE TABLE public.retirement_basis_rules (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    account_id integer NOT NULL,
    name character varying(100) NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    direction character varying(10) NOT NULL,
    counterpart_account_id integer,
    match_method character varying(10),
    match_text character varying(200),
    result_kind character varying(20) NOT NULL,
    result_source character varying(20) NOT NULL,
    tax_year_rule character varying(30) DEFAULT 'date_year' NOT NULL,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT retirement_basis_rules_uuid_key UNIQUE (uuid),
    CONSTRAINT retirement_basis_rules_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT retirement_basis_rules_direction_check CHECK (((direction)::text = ANY (ARRAY[('in'::character varying)::text, ('out'::character varying)::text]))),
    CONSTRAINT retirement_basis_rules_match_method_check CHECK (((match_method)::text = ANY (ARRAY[('contains'::character varying)::text, ('regex'::character varying)::text]))),
    CONSTRAINT retirement_basis_rules_match_check CHECK ((match_method IS NULL) = (match_text IS NULL)),
    CONSTRAINT retirement_basis_rules_result_kind_check CHECK (((result_kind)::text = ANY (ARRAY[('contribution'::character varying)::text, ('conversion'::character varying)::text, ('rollover_in'::character varying)::text, ('distribution'::character varying)::text]))),
    CONSTRAINT retirement_basis_rules_result_source_check CHECK (((result_source)::text = ANY (ARRAY[('pre_tax'::character varying)::text, ('roth'::character varying)::text, ('employer'::character varying)::text, ('after_tax'::character varying)::text, ('plan_split'::character varying)::text]))),
    CONSTRAINT retirement_basis_rules_tax_year_rule_check CHECK (((tax_year_rule)::text = ANY (ARRAY[('date_year'::character varying)::text, ('ask_if_before_april_15'::character varying)::text]))),
    CONSTRAINT retirement_basis_rules_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT retirement_basis_rules_account_id_fkey FOREIGN KEY (tenant_id, account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT retirement_basis_rules_counterpart_account_id_fkey FOREIGN KEY (tenant_id, counterpart_account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT retirement_basis_rules_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT retirement_basis_rules_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_retirement_basis_rules_account ON public.retirement_basis_rules USING btree (tenant_id, account_id, priority);
CREATE INDEX idx_retirement_basis_rules_counterpart ON public.retirement_basis_rules USING btree (tenant_id, counterpart_account_id);
CREATE INDEX idx_retirement_basis_rules_created_by_user_id ON public.retirement_basis_rules USING btree (created_by_user_id);
CREATE INDEX idx_retirement_basis_rules_updated_by_user_id ON public.retirement_basis_rules USING btree (updated_by_user_id);

COMMENT ON TABLE public.retirement_basis_rules IS 'How the bank sync tags a retirement account''s new transactions for tax (retirement_basis_entries): the first active rule that matches, by priority then id.';
COMMENT ON COLUMN public.retirement_basis_rules.direction IS 'in: a deposit (amount above 0); out: a withdrawal.';
COMMENT ON COLUMN public.retirement_basis_rules.counterpart_account_id IS 'Matches only a transfer with this account on its other side; NULL: any transaction.';
COMMENT ON COLUMN public.retirement_basis_rules.match_text IS 'Matches only a description that contains it (contains, ignoring case) or matches it (regex, run with a time limit); NULL: any description.';
COMMENT ON COLUMN public.retirement_basis_rules.result_source IS 'What the money is: a source, or plan_split for the base plan''s contribution split of the account (else its tax split, else all pre-tax).';
COMMENT ON COLUMN public.retirement_basis_rules.tax_year_rule IS 'date_year: the transaction''s year; ask_if_before_april_15: that year, flagged for a member to confirm when dated January 1 to April 15.';

ALTER TABLE public.retirement_basis_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.retirement_basis_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY retirement_basis_rules_tenant_isolation ON public.retirement_basis_rules
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.retirement_basis_rules TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.retirement_basis_rules_id_seq TO nuggets_app;
CREATE TRIGGER update_retirement_basis_rules_updated_at BEFORE UPDATE ON public.retirement_basis_rules
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.retirement_basis_entries (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    account_id integer NOT NULL,
    transaction_id integer,
    entry_date date NOT NULL,
    kind character varying(20) NOT NULL,
    source character varying(20) NOT NULL,
    tax_year integer NOT NULL,
    amount numeric(12,2) NOT NULL,
    taxable_amount numeric(12,2),
    origin character varying(20) NOT NULL,
    rule_id integer,
    needs_confirmation boolean DEFAULT false NOT NULL,
    opening boolean DEFAULT false NOT NULL,
    notes text,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT retirement_basis_entries_uuid_key UNIQUE (uuid),
    CONSTRAINT retirement_basis_entries_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT retirement_basis_entries_kind_check CHECK (((kind)::text = ANY (ARRAY[('contribution'::character varying)::text, ('conversion'::character varying)::text, ('rollover_in'::character varying)::text, ('distribution'::character varying)::text, ('opening'::character varying)::text, ('correction'::character varying)::text]))),
    CONSTRAINT retirement_basis_entries_source_check CHECK (((source)::text = ANY (ARRAY[('pre_tax'::character varying)::text, ('roth'::character varying)::text, ('employer'::character varying)::text, ('after_tax'::character varying)::text]))),
    CONSTRAINT retirement_basis_entries_origin_check CHECK (((origin)::text = ANY (ARRAY[('rule'::character varying)::text, ('default_split'::character varying)::text, ('member'::character varying)::text, ('agent'::character varying)::text]))),
    CONSTRAINT retirement_basis_entries_tax_year_check CHECK (tax_year BETWEEN 1974 AND 2999),
    CONSTRAINT retirement_basis_entries_amount_check CHECK (amount <> 0),
    CONSTRAINT retirement_basis_entries_distribution_check CHECK (kind <> 'distribution' OR amount < 0),
    CONSTRAINT retirement_basis_entries_opening_check CHECK (NOT opening OR transaction_id IS NULL),
    CONSTRAINT retirement_basis_entries_taxable_amount_check CHECK (taxable_amount >= 0 AND taxable_amount <= amount),
    CONSTRAINT retirement_basis_entries_notes_check CHECK (length(notes) <= 1000),
    CONSTRAINT retirement_basis_entries_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT retirement_basis_entries_account_id_fkey FOREIGN KEY (tenant_id, account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT retirement_basis_entries_transaction_id_fkey FOREIGN KEY (tenant_id, transaction_id)
        REFERENCES public.transactions(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT retirement_basis_entries_rule_id_fkey FOREIGN KEY (tenant_id, rule_id)
        REFERENCES public.retirement_basis_rules(tenant_id, id) ON DELETE SET NULL (rule_id),
    CONSTRAINT retirement_basis_entries_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT retirement_basis_entries_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_retirement_basis_entries_account ON public.retirement_basis_entries USING btree (tenant_id, account_id, entry_date);
CREATE INDEX idx_retirement_basis_entries_transaction ON public.retirement_basis_entries USING btree (tenant_id, transaction_id);
CREATE INDEX idx_retirement_basis_entries_rule ON public.retirement_basis_entries USING btree (tenant_id, rule_id);
CREATE INDEX idx_retirement_basis_entries_created_by_user_id ON public.retirement_basis_entries USING btree (created_by_user_id);
CREATE INDEX idx_retirement_basis_entries_updated_by_user_id ON public.retirement_basis_entries USING btree (updated_by_user_id);

COMMENT ON TABLE public.retirement_basis_entries IS 'What money in or out of a retirement account counts as for tax (its source, kind and tax year), beside the transaction it describes, which it never changes. Read by the retirement plan''s Roth layers.';
COMMENT ON COLUMN public.retirement_basis_entries.transaction_id IS 'The account''s transaction this describes (deleted with it); NULL for an opening basis, a correction, or a conversion or rollover inside the account.';
COMMENT ON COLUMN public.retirement_basis_entries.entry_date IS 'The transaction''s date, or the day an entry without one is as of.';
COMMENT ON COLUMN public.retirement_basis_entries.tax_year IS 'The tax year it counts for: a contribution''s, which may be the year before its date, or a conversion''s, which starts its five-year clock.';
COMMENT ON COLUMN public.retirement_basis_entries.amount IS 'Pre-signed: into the account (or this source) positive, out negative.';
COMMENT ON COLUMN public.retirement_basis_entries.taxable_amount IS 'For a conversion''s Roth side: the part that was taxable when converted, which alone owes the 10% within its five years (after-tax money converted, a backdoor Roth, wasn''t); NULL: all of it.';
COMMENT ON COLUMN public.retirement_basis_entries.origin IS 'Who said it: a rule, the plan''s contribution split, a member or an agent. A rule never replaces a member''s.';
COMMENT ON COLUMN public.retirement_basis_entries.opening IS 'Part of the account''s opening basis, its Roth contributions and conversions before the account''s recorded history (setting the opening basis replaces these).';
COMMENT ON COLUMN public.retirement_basis_entries.needs_confirmation IS 'A deposit dated January 1 to April 15 tagged with its date''s year by a rule that asks: it may be for the year before.';

ALTER TABLE public.retirement_basis_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.retirement_basis_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY retirement_basis_entries_tenant_isolation ON public.retirement_basis_entries
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.retirement_basis_entries TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.retirement_basis_entries_id_seq TO nuggets_app;
CREATE TRIGGER update_retirement_basis_entries_updated_at BEFORE UPDATE ON public.retirement_basis_entries
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- === DOWN ===

DROP TABLE public.retirement_basis_entries;
DROP TABLE public.retirement_basis_rules;
ALTER TABLE public.accounts
    DROP CONSTRAINT accounts_roth_first_tax_year_check,
    DROP COLUMN roth_first_tax_year;
