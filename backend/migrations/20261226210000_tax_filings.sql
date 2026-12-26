-- Migration: tax filings
-- Created: 2026-12-26T21:00:00.000Z
--
-- A household's income tax return for a year: how it files, what was filed and paid, the forms it
-- expects, and the figures typed for its tax estimate. @nuggets/shared taxFilings.ts holds the
-- shapes, taxEstimate.ts the math. Records, not a return: no Social Security number has a column.
--
--  - tax_filings: one a tax year. What the estimate reads that no other record has.
--  - tax_filing_amounts: a line of the estimate typed for the year. One left out is worked out from
--    the ledger when read (dividends, sales, mortgage interest), so it is never stored.
--  - tax_returns: what was filed, a federal and a state row.
--  - tax_payments: money sent to or refunded by a tax office for the year, linked to its transaction.
--  - tax_forms: a form a person marked received or not needed, or added. The forms to expect are
--    worked out from the paychecks, accounts and loans.
--  - attachment_links.tax_filing_id: its documents, which go in Tax Returns.
--
-- Financial records, a few a year: no retention job. New, empty tables, and nullable columns with no
-- default: no rewrite.

CREATE TABLE public.tax_filings (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    tax_year smallint NOT NULL,
    filing_status text NOT NULL,
    person_id integer,
    state character(2),
    state_rate_percent numeric(5,3),
    filers_65 smallint DEFAULT 0 NOT NULL,
    children smallint DEFAULT 0 NOT NULL,
    notes text,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT tax_filings_uuid_key UNIQUE (uuid),
    CONSTRAINT tax_filings_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT tax_filings_year_key UNIQUE (tenant_id, tax_year),
    CONSTRAINT tax_filings_year_check CHECK (((tax_year >= 1970) AND (tax_year <= 2100))),
    CONSTRAINT tax_filings_status_check CHECK ((filing_status = ANY (ARRAY['married'::text, 'single'::text]))),
    CONSTRAINT tax_filings_person_check CHECK (((person_id IS NULL) OR (filing_status = 'single'::text))),
    CONSTRAINT tax_filings_state_check CHECK ((state ~ '^[A-Z]{2}$'::text)),
    CONSTRAINT tax_filings_state_rate_check CHECK (((state_rate_percent >= (0)::numeric) AND (state_rate_percent <= (20)::numeric))),
    CONSTRAINT tax_filings_filers_65_check CHECK (((filers_65 >= 0) AND (filers_65 <= 2))),
    CONSTRAINT tax_filings_children_check CHECK (((children >= 0) AND (children <= 20))),
    CONSTRAINT tax_filings_notes_check CHECK (length(notes) <= 1000),
    CONSTRAINT tax_filings_person_id_fkey FOREIGN KEY (tenant_id, person_id)
        REFERENCES public.household_people(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT tax_filings_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT tax_filings_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT tax_filings_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)
);

CREATE INDEX idx_tax_filings_person ON public.tax_filings USING btree (tenant_id, person_id);
CREATE INDEX idx_tax_filings_created_by_user_id ON public.tax_filings USING btree (created_by_user_id);
CREATE INDEX idx_tax_filings_updated_by_user_id ON public.tax_filings USING btree (updated_by_user_id);

COMMENT ON TABLE public.tax_filings IS 'A household''s income tax for a year: how it files, and what its estimate needs that no other record has. Holds no Social Security number.';
COMMENT ON COLUMN public.tax_filings.person_id IS 'Whose single return it is; null counts everyone''s pay.';
COMMENT ON COLUMN public.tax_filings.state_rate_percent IS 'The state''s rate on federal taxable income, for a state whose rules the app doesn''t have.';
COMMENT ON COLUMN public.tax_filings.children IS 'Children under 17 at the year''s end, for the child tax credit.';

ALTER TABLE public.tax_filings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tax_filings FORCE ROW LEVEL SECURITY;
CREATE POLICY tax_filings_tenant_isolation ON public.tax_filings
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tax_filings TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.tax_filings_id_seq TO nuggets_app;
CREATE TRIGGER update_tax_filings_updated_at BEFORE UPDATE ON public.tax_filings
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.tax_filing_amounts (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    tax_filing_id integer NOT NULL,
    line text NOT NULL,
    amount numeric(12,2) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT tax_filing_amounts_uuid_key UNIQUE (uuid),
    CONSTRAINT tax_filing_amounts_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT tax_filing_amounts_line_key UNIQUE (tenant_id, tax_filing_id, line),
    CONSTRAINT tax_filing_amounts_line_check CHECK ((line = ANY (ARRAY['other_wages'::text, 'interest'::text, 'dividends'::text, 'qualified_dividends'::text, 'short_term_gains'::text, 'long_term_gains'::text, 'other_income'::text, 'adjustments'::text, 'mortgage_interest'::text, 'property_taxes'::text, 'charitable_gifts'::text, 'other_itemized'::text, 'federal_credits'::text, 'state_subtractions'::text, 'state_credits'::text, 'other_federal_withheld'::text, 'other_state_withheld'::text, 'prior_year_tax'::text, 'prior_year_agi'::text]))),
    CONSTRAINT tax_filing_amounts_amount_check CHECK (((amount >= (0)::numeric) OR (line = ANY (ARRAY['short_term_gains'::text, 'long_term_gains'::text, 'other_income'::text])))),
    CONSTRAINT tax_filing_amounts_tax_filing_id_fkey FOREIGN KEY (tenant_id, tax_filing_id)
        REFERENCES public.tax_filings(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT tax_filing_amounts_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)
);

COMMENT ON TABLE public.tax_filing_amounts IS 'A figure typed for a line of a year''s tax estimate, in place of what the tenant''s records come to.';
ALTER TABLE public.tax_filing_amounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tax_filing_amounts FORCE ROW LEVEL SECURITY;
CREATE POLICY tax_filing_amounts_tenant_isolation ON public.tax_filing_amounts
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tax_filing_amounts TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.tax_filing_amounts_id_seq TO nuggets_app;
CREATE TRIGGER update_tax_filing_amounts_updated_at BEFORE UPDATE ON public.tax_filing_amounts
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.tax_returns (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    tax_filing_id integer NOT NULL,
    jurisdiction text NOT NULL,
    status text NOT NULL,
    filed_on date,
    adjusted_gross_income numeric(12,2),
    taxable_income numeric(12,2),
    total_tax numeric(12,2),
    total_payments numeric(12,2),
    refund numeric(12,2),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT tax_returns_uuid_key UNIQUE (uuid),
    CONSTRAINT tax_returns_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT tax_returns_jurisdiction_key UNIQUE (tenant_id, tax_filing_id, jurisdiction),
    CONSTRAINT tax_returns_jurisdiction_check CHECK ((jurisdiction = ANY (ARRAY['federal'::text, 'state'::text]))),
    CONSTRAINT tax_returns_status_check CHECK ((status = ANY (ARRAY['extension'::text, 'filed'::text]))),
    CONSTRAINT tax_returns_filed_check CHECK (((status = 'filed'::text) = (filed_on IS NOT NULL))),
    CONSTRAINT tax_returns_tax_filing_id_fkey FOREIGN KEY (tenant_id, tax_filing_id)
        REFERENCES public.tax_filings(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT tax_returns_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)
);

COMMENT ON TABLE public.tax_returns IS 'A return filed for a year, or its extension, with the main figures it shows. No row: not filed.';
COMMENT ON COLUMN public.tax_returns.refund IS 'What came back, or below 0 what was owed.';

ALTER TABLE public.tax_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tax_returns FORCE ROW LEVEL SECURITY;
CREATE POLICY tax_returns_tenant_isolation ON public.tax_returns
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tax_returns TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.tax_returns_id_seq TO nuggets_app;
CREATE TRIGGER update_tax_returns_updated_at BEFORE UPDATE ON public.tax_returns
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.tax_payments (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    tax_filing_id integer NOT NULL,
    jurisdiction text NOT NULL,
    kind text NOT NULL,
    paid_on date NOT NULL,
    amount numeric(12,2) NOT NULL,
    transaction_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT tax_payments_uuid_key UNIQUE (uuid),
    CONSTRAINT tax_payments_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT tax_payments_jurisdiction_check CHECK ((jurisdiction = ANY (ARRAY['federal'::text, 'state'::text]))),
    CONSTRAINT tax_payments_kind_check CHECK ((kind = ANY (ARRAY['estimated'::text, 'extension'::text, 'balance'::text, 'refund'::text]))),
    CONSTRAINT tax_payments_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT tax_payments_tax_filing_id_fkey FOREIGN KEY (tenant_id, tax_filing_id)
        REFERENCES public.tax_filings(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT tax_payments_transaction_id_fkey FOREIGN KEY (tenant_id, transaction_id)
        REFERENCES public.transactions(tenant_id, id) ON DELETE SET NULL (transaction_id),
    CONSTRAINT tax_payments_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)
);

CREATE INDEX idx_tax_payments_filing ON public.tax_payments USING btree (tenant_id, tax_filing_id);
CREATE UNIQUE INDEX tax_payments_transaction_key ON public.tax_payments USING btree (tenant_id, transaction_id) WHERE (transaction_id IS NOT NULL);

COMMENT ON TABLE public.tax_payments IS 'Money sent to a tax office for a year, or refunded by it, outside pay''s withholding.';
COMMENT ON COLUMN public.tax_payments.transaction_id IS 'The transaction it is; a payment outlives its transaction.';

ALTER TABLE public.tax_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tax_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY tax_payments_tenant_isolation ON public.tax_payments
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tax_payments TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.tax_payments_id_seq TO nuggets_app;
CREATE TRIGGER update_tax_payments_updated_at BEFORE UPDATE ON public.tax_payments
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.tax_forms (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    tax_filing_id integer NOT NULL,
    form text NOT NULL,
    account_id integer,
    issuer character varying(100),
    status text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT tax_forms_uuid_key UNIQUE (uuid),
    CONSTRAINT tax_forms_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT tax_forms_form_check CHECK ((form = ANY (ARRAY['W-2'::text, '1099-INT'::text, '1099-DIV'::text, '1099-B'::text, '1099-R'::text, '1099-SA'::text, '1099-G'::text, '1099-MISC'::text, '1099-NEC'::text, '1098'::text, '1095'::text, '5498'::text, 'K-1'::text, 'other'::text]))),
    CONSTRAINT tax_forms_status_check CHECK ((status = ANY (ARRAY['expected'::text, 'received'::text, 'not_needed'::text]))),
    CONSTRAINT tax_forms_from_check CHECK ((num_nonnulls(account_id, issuer) = 1)),
    CONSTRAINT tax_forms_tax_filing_id_fkey FOREIGN KEY (tenant_id, tax_filing_id)
        REFERENCES public.tax_filings(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT tax_forms_account_id_fkey FOREIGN KEY (tenant_id, account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT tax_forms_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)
);

CREATE INDEX idx_tax_forms_filing ON public.tax_forms USING btree (tenant_id, tax_filing_id);
CREATE UNIQUE INDEX tax_forms_account_key ON public.tax_forms USING btree (tenant_id, tax_filing_id, account_id, form) WHERE (account_id IS NOT NULL);
CREATE INDEX idx_tax_forms_account ON public.tax_forms USING btree (tenant_id, account_id);

COMMENT ON TABLE public.tax_forms IS 'A tax form a person marked received or not needed for a year, or added. The others to expect are worked out when read.';
ALTER TABLE public.tax_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tax_forms FORCE ROW LEVEL SECURITY;
CREATE POLICY tax_forms_tenant_isolation ON public.tax_forms
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tax_forms TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.tax_forms_id_seq TO nuggets_app;
CREATE TRIGGER update_tax_forms_updated_at BEFORE UPDATE ON public.tax_forms
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Their documents --------------------------------------------------------------------------

ALTER TABLE public.attachment_links
    ADD COLUMN tax_filing_id integer,
    DROP CONSTRAINT attachment_links_one_record,
    ADD CONSTRAINT attachment_links_one_record CHECK (num_nonnulls(transaction_id, budget_item_id, merchant_id, holding_event_id, paycheck_id, goal_id, w2_id, account_id, loan_id, stock_grant_id, stock_vest_id, tax_filing_id) = 1),
    ADD CONSTRAINT attachment_links_tax_filing_id_fkey FOREIGN KEY (tenant_id, tax_filing_id)
        REFERENCES public.tax_filings(tenant_id, id) ON DELETE CASCADE;
CREATE UNIQUE INDEX attachment_links_tax_filing_key ON public.attachment_links USING btree (tenant_id, tax_filing_id, attachment_id) WHERE (tax_filing_id IS NOT NULL);
COMMENT ON TABLE public.attachment_links IS 'A document (attachments) on a record: exactly one of the record columns. Deleting a transaction, holding event, paycheck, W-2, account, loan, stock grant or vest, or tax filing takes its links, never the document; a budget item, merchant or goal isn''t deleted while one is on it.';

-- === DOWN ===

-- A filing's documents stay in the library, on no record.
DELETE FROM public.attachment_links WHERE tax_filing_id IS NOT NULL;
ALTER TABLE public.attachment_links
    DROP CONSTRAINT attachment_links_one_record,
    DROP COLUMN tax_filing_id,
    ADD CONSTRAINT attachment_links_one_record CHECK (num_nonnulls(transaction_id, budget_item_id, merchant_id, holding_event_id, paycheck_id, goal_id, w2_id, account_id, loan_id, stock_grant_id, stock_vest_id) = 1);
COMMENT ON TABLE public.attachment_links IS 'A document (attachments) on a record: exactly one of the record columns. Deleting a transaction, holding event, paycheck, W-2, account, loan, stock grant or vest takes its links, never the document; a budget item, merchant or goal isn''t deleted while one is on it.';

DROP TABLE public.tax_forms;
DROP TABLE public.tax_payments;
DROP TABLE public.tax_returns;
DROP TABLE public.tax_filing_amounts;
DROP TABLE public.tax_filings;
