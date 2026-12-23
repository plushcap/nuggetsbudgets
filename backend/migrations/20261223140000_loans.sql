-- Loans: a loan's terms (rate, term, escrow, picture, lender's website), the account its balance is
-- in and the bill that pays it. What is owed is always the account's balance and the payment always
-- the bill's default monthly amount: neither is stored here. Its interest rate by effective date
-- (loan_rates) and its saved payoff plans (loan_scenarios). A document can be on a loan, and the
-- documents library gets a Loans folder.

-- Loans ----------------------------------------------------------------------------------

CREATE TABLE public.loans (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    account_id integer NOT NULL,
    budget_item_id integer,
    name character varying(100) NOT NULL,
    kind character varying(20) DEFAULT 'other'::character varying NOT NULL,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    original_amount numeric(12,2),
    start_date date,
    term_months integer,
    escrow_amount numeric(12,2) DEFAULT 0 NOT NULL,
    image_path character varying(500),
    website character varying(2048),
    notes text,
    instructions text,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT loans_uuid_key UNIQUE (uuid),
    CONSTRAINT loans_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT loans_account_key UNIQUE (tenant_id, account_id),
    CONSTRAINT loans_budget_item_key UNIQUE (tenant_id, budget_item_id),
    CONSTRAINT loans_name_check CHECK (length(btrim((name)::text)) > 0),
    CONSTRAINT loans_kind_check CHECK (((kind)::text = ANY (ARRAY[('mortgage'::character varying)::text, ('home_equity'::character varying)::text, ('auto'::character varying)::text, ('student'::character varying)::text, ('personal'::character varying)::text, ('other'::character varying)::text]))),
    CONSTRAINT loans_status_check CHECK (((status)::text = ANY (ARRAY[('active'::character varying)::text, ('archived'::character varying)::text]))),
    CONSTRAINT loans_original_amount_check CHECK (original_amount > 0),
    CONSTRAINT loans_term_months_check CHECK (term_months BETWEEN 1 AND 600),
    CONSTRAINT loans_escrow_amount_check CHECK (escrow_amount >= 0),
    CONSTRAINT loans_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT loans_account_id_fkey FOREIGN KEY (tenant_id, account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT loans_budget_item_id_fkey FOREIGN KEY (tenant_id, budget_item_id)
        REFERENCES public.budget_items(tenant_id, id) ON DELETE RESTRICT
);

COMMENT ON TABLE public.loans IS 'A loan: its terms, the account its balance is in (what is owed is the account''s balance, never stored) and the bill that pays it.';
COMMENT ON COLUMN public.loans.budget_item_id IS 'The bill that pays it; its default monthly amount is the loan''s payment (escrow included). NULL while none is linked. A bill pays one loan.';
COMMENT ON COLUMN public.loans.escrow_amount IS 'The part of each payment that isn''t the loan''s (taxes, insurance, fees).';
COMMENT ON COLUMN public.loans.image_path IS 'The loan''s picture: an /api/images/<uuid> URL.';
COMMENT ON COLUMN public.loans.website IS 'The lender''s website, to open from the loan.';
COMMENT ON COLUMN public.loans.instructions IS 'Free-form instructions/context for AI agents. Distinct from user-facing notes.';

ALTER TABLE public.loans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loans FORCE ROW LEVEL SECURITY;
CREATE POLICY loans_tenant_isolation ON public.loans
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.loans TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.loans_id_seq TO nuggets_app;
CREATE TRIGGER update_loans_updated_at BEFORE UPDATE ON public.loans
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Rates ----------------------------------------------------------------------------------

CREATE TABLE public.loan_rates (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    loan_id integer NOT NULL,
    effective_date date NOT NULL,
    rate numeric(6,3) NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT loan_rates_uuid_key UNIQUE (uuid),
    CONSTRAINT loan_rates_loan_day_key UNIQUE (tenant_id, loan_id, effective_date),
    CONSTRAINT loan_rates_rate_check CHECK (rate >= (0)::numeric AND rate <= (100)::numeric),
    CONSTRAINT loan_rates_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT loan_rates_loan_id_fkey FOREIGN KEY (tenant_id, loan_id)
        REFERENCES public.loans(tenant_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE public.loan_rates IS 'A loan''s interest rate from a day on; the earliest also counts before its day. A later day is a rate change to come.';
COMMENT ON COLUMN public.loan_rates.rate IS 'Percent a year: 6.5 is 6.5%.';

ALTER TABLE public.loan_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loan_rates FORCE ROW LEVEL SECURITY;
CREATE POLICY loan_rates_tenant_isolation ON public.loan_rates
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.loan_rates TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.loan_rates_id_seq TO nuggets_app;

-- Payoff plans ---------------------------------------------------------------------------

CREATE TABLE public.loan_scenarios (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    loan_id integer NOT NULL,
    name character varying(60) NOT NULL,
    in_use boolean DEFAULT false NOT NULL,
    monthly_payment numeric(12,2),
    one_time_amount numeric(12,2),
    one_time_date date,
    yearly_amount numeric(12,2),
    yearly_month smallint,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT loan_scenarios_uuid_key UNIQUE (uuid),
    CONSTRAINT loan_scenarios_name_key UNIQUE (tenant_id, loan_id, name),
    CONSTRAINT loan_scenarios_name_check CHECK (length(btrim((name)::text)) > 0),
    CONSTRAINT loan_scenarios_payment_check CHECK (CASE WHEN in_use THEN monthly_payment IS NULL ELSE monthly_payment IS NOT NULL AND monthly_payment > (0)::numeric END),
    CONSTRAINT loan_scenarios_one_time_check CHECK (((one_time_amount IS NULL) = (one_time_date IS NULL)) AND (one_time_amount IS NULL OR one_time_amount > (0)::numeric)),
    CONSTRAINT loan_scenarios_yearly_check CHECK (((yearly_amount IS NULL) = (yearly_month IS NULL)) AND (yearly_amount IS NULL OR (yearly_amount > (0)::numeric AND yearly_month BETWEEN 1 AND 12))),
    CONSTRAINT loan_scenarios_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT loan_scenarios_loan_id_fkey FOREIGN KEY (tenant_id, loan_id)
        REFERENCES public.loans(tenant_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX loan_scenarios_in_use_key ON public.loan_scenarios USING btree (tenant_id, loan_id) WHERE in_use;

COMMENT ON TABLE public.loan_scenarios IS 'A loan''s saved payoff plans. At most one is in use: its payment is the bill''s own amount, so it follows the bill.';
COMMENT ON COLUMN public.loan_scenarios.monthly_payment IS 'What it pays each month, escrow included. NULL for the plan in use: the bill''s default monthly amount.';

ALTER TABLE public.loan_scenarios ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loan_scenarios FORCE ROW LEVEL SECURITY;
CREATE POLICY loan_scenarios_tenant_isolation ON public.loan_scenarios
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.loan_scenarios TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.loan_scenarios_id_seq TO nuggets_app;
CREATE TRIGGER update_loan_scenarios_updated_at BEFORE UPDATE ON public.loan_scenarios
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Documents on a loan --------------------------------------------------------------------

ALTER TABLE public.attachment_links
    ADD COLUMN loan_id integer,
    DROP CONSTRAINT attachment_links_one_record,
    ADD CONSTRAINT attachment_links_one_record CHECK (num_nonnulls(transaction_id, budget_item_id, merchant_id, holding_event_id, paycheck_id, goal_id, w2_id, account_id, loan_id) = 1),
    ADD CONSTRAINT attachment_links_loan_id_fkey FOREIGN KEY (tenant_id, loan_id)
        REFERENCES public.loans(tenant_id, id) ON DELETE CASCADE;
CREATE UNIQUE INDEX attachment_links_loan_key ON public.attachment_links USING btree (tenant_id, loan_id, attachment_id) WHERE (loan_id IS NOT NULL);

COMMENT ON TABLE public.attachment_links IS 'A document (attachments) on a record: exactly one of the record columns. Deleting a transaction, holding event, paycheck, W-2, account or loan takes its links, never the document; a budget item, merchant or goal isn''t deleted while one is on it.';

-- The Loans folder, last among the top folders. A folder already called Loans becomes it.
UPDATE public.document_folders
   SET default_key = 'loans'
 WHERE parent_id IS NULL AND name = 'Loans' AND default_key IS NULL;
INSERT INTO public.document_folders (tenant_id, name, default_key, sort_order)
SELECT t.id, 'Loans', 'loans',
       COALESCE((SELECT max(f.sort_order) + 1 FROM public.document_folders f WHERE f.tenant_id = t.id AND f.parent_id IS NULL), 0)
  FROM public.tenants t
ON CONFLICT ON CONSTRAINT document_folders_name_key DO NOTHING;

-- === DOWN ===

-- The Loans folder goes where nothing is in it (another, or one with documents, stays an ordinary folder).
DELETE FROM public.document_folders f
 WHERE f.default_key = 'loans'
   AND NOT EXISTS (SELECT 1 FROM public.attachments a WHERE a.folder_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM public.document_folders c WHERE c.parent_id = f.id);
UPDATE public.document_folders SET default_key = NULL WHERE default_key = 'loans';

-- A loan's documents stay in the library, on no record.
DELETE FROM public.attachment_links WHERE loan_id IS NOT NULL;
ALTER TABLE public.attachment_links
    DROP CONSTRAINT attachment_links_one_record,
    DROP COLUMN loan_id,
    ADD CONSTRAINT attachment_links_one_record CHECK (num_nonnulls(transaction_id, budget_item_id, merchant_id, holding_event_id, paycheck_id, goal_id, w2_id, account_id) = 1);
COMMENT ON TABLE public.attachment_links IS 'A document (attachments) on a record: exactly one of the record columns. Deleting a transaction, holding event, paycheck, W-2 or account takes its links, never the document; a budget item, merchant or goal isn''t deleted while one is on it.';

DROP TABLE public.loan_scenarios;
DROP TABLE public.loan_rates;
DROP TABLE public.loans;
