-- Migration: stock grants
-- Created: 2026-12-26T20:00:00.000Z
--
-- Stock an employer has granted a household person (RSUs), and when each part of it vests.
-- @nuggets/shared stockGrants.ts holds the request and answer shapes.
--
--  - stock_grants: a grant of a security's shares to a person by an employer, on a day. Shares not
--    vested yet aren't the household's: no balance, holding or net worth reads these tables.
--  - stock_vests: a grant's vests, one a day at most. Whether one is upcoming, vested or forfeited is
--    worked out from its date and forfeited_on, never stored. What happened on the day (the price,
--    the shares withheld for tax), the paycheck it was paid on and the investment event that
--    brought its shares in are filled in after it. A paycheck holds the vests of several grants.
--  - attachment_links.stock_grant_id, stock_vest_id: their documents, which go in the grant's own folder in RSUs
--    (document_folders.stock_grant_id, as an account's in Accounts).
--  - paycheck_categories.counts_as gains stock_vest_pay: pay that is stock, which the retirement
--    plan's salary hint leaves out (it counted as a bonus, irregular_pay). A category named for
--    RSUs or stock vesting that counted as irregular pay takes it.
--
-- Financial records, which grow with the household's years, not with use: no retention job. New,
-- empty tables, and nullable columns with no default: no rewrite.

CREATE TABLE public.stock_grants (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    person_id integer NOT NULL,
    employer_id integer NOT NULL,
    security_id integer NOT NULL,
    grant_date date NOT NULL,
    grant_number character varying(60),
    shares numeric(18,6) NOT NULL,
    notes text,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT stock_grants_uuid_key UNIQUE (uuid),
    CONSTRAINT stock_grants_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT stock_grants_shares_check CHECK (shares > (0)::numeric),
    CONSTRAINT stock_grants_notes_check CHECK (length(notes) <= 1000),
    CONSTRAINT stock_grants_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT stock_grants_person_id_fkey FOREIGN KEY (tenant_id, person_id)
        REFERENCES public.household_people(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT stock_grants_employer_id_fkey FOREIGN KEY (tenant_id, employer_id)
        REFERENCES public.employers(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT stock_grants_security_id_fkey FOREIGN KEY (tenant_id, security_id)
        REFERENCES public.securities(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT stock_grants_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT stock_grants_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

-- A grant number is the employer's own, once per person and employer.
CREATE UNIQUE INDEX stock_grants_number_key ON public.stock_grants USING btree (tenant_id, person_id, employer_id, grant_number) WHERE (grant_number IS NOT NULL);
CREATE INDEX idx_stock_grants_employer ON public.stock_grants USING btree (tenant_id, employer_id);
CREATE INDEX idx_stock_grants_person ON public.stock_grants USING btree (tenant_id, person_id);
CREATE INDEX idx_stock_grants_security ON public.stock_grants USING btree (tenant_id, security_id);
CREATE INDEX idx_stock_grants_created_by_user_id ON public.stock_grants USING btree (created_by_user_id);
CREATE INDEX idx_stock_grants_updated_by_user_id ON public.stock_grants USING btree (updated_by_user_id);

COMMENT ON TABLE public.stock_grants IS 'Stock an employer granted a household person (RSUs). Shares not vested yet aren''t the household''s: no balance, holding or net worth counts them.';
COMMENT ON COLUMN public.stock_grants.shares IS 'The shares granted. Its vests (stock_vests) add up to this at most.';

ALTER TABLE public.stock_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_grants_tenant_isolation ON public.stock_grants
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.stock_grants TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.stock_grants_id_seq TO nuggets_app;
CREATE TRIGGER update_stock_grants_updated_at BEFORE UPDATE ON public.stock_grants
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.stock_vests (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    grant_id integer NOT NULL,
    vest_date date NOT NULL,
    shares numeric(18,6) NOT NULL,
    price_per_share numeric(12,4),
    shares_withheld numeric(18,6),
    forfeited_on date,
    paycheck_id integer,
    holding_event_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT stock_vests_uuid_key UNIQUE (uuid),
    CONSTRAINT stock_vests_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT stock_vests_date_key UNIQUE (tenant_id, grant_id, vest_date) DEFERRABLE INITIALLY DEFERRED,
    CONSTRAINT stock_vests_shares_check CHECK (shares > (0)::numeric),
    CONSTRAINT stock_vests_price_check CHECK (price_per_share > (0)::numeric),
    CONSTRAINT stock_vests_withheld_check CHECK (((shares_withheld >= (0)::numeric) AND (shares_withheld <= shares))),
    CONSTRAINT stock_vests_forfeited_check CHECK (((forfeited_on IS NULL) OR ((forfeited_on <= vest_date) AND (price_per_share IS NULL) AND (shares_withheld IS NULL) AND (paycheck_id IS NULL) AND (holding_event_id IS NULL)))),
    CONSTRAINT stock_vests_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT stock_vests_grant_id_fkey FOREIGN KEY (tenant_id, grant_id)
        REFERENCES public.stock_grants(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT stock_vests_paycheck_id_fkey FOREIGN KEY (tenant_id, paycheck_id)
        REFERENCES public.paychecks(tenant_id, id) ON DELETE SET NULL (paycheck_id),
    CONSTRAINT stock_vests_holding_event_id_fkey FOREIGN KEY (tenant_id, holding_event_id)
        REFERENCES public.holding_events(tenant_id, id) ON DELETE SET NULL (holding_event_id)
);

CREATE INDEX idx_stock_vests_date ON public.stock_vests USING btree (tenant_id, vest_date);
CREATE INDEX idx_stock_vests_paycheck ON public.stock_vests USING btree (tenant_id, paycheck_id);
CREATE INDEX idx_stock_vests_holding_event ON public.stock_vests USING btree (tenant_id, holding_event_id);

COMMENT ON TABLE public.stock_vests IS 'A stock grant''s vests. One is forfeited when forfeited_on is set, else vested once its date has come, else upcoming: worked out when read, never stored.';
COMMENT ON COLUMN public.stock_vests.price_per_share IS 'The share''s price the employer valued the vest at, once it has vested.';
COMMENT ON COLUMN public.stock_vests.shares_withheld IS 'The shares kept back to pay its tax; the rest reached the brokerage account.';
COMMENT ON COLUMN public.stock_vests.forfeited_on IS 'The last day worked, when the job ended before the vest: the shares never came.';

ALTER TABLE public.stock_vests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_vests FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_vests_tenant_isolation ON public.stock_vests
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.stock_vests TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.stock_vests_id_seq TO nuggets_app;
CREATE TRIGGER update_stock_vests_updated_at BEFORE UPDATE ON public.stock_vests
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Their documents --------------------------------------------------------------------------

ALTER TABLE public.attachment_links
    ADD COLUMN stock_grant_id integer,
    ADD COLUMN stock_vest_id integer,
    DROP CONSTRAINT attachment_links_one_record,
    ADD CONSTRAINT attachment_links_one_record CHECK (num_nonnulls(transaction_id, budget_item_id, merchant_id, holding_event_id, paycheck_id, goal_id, w2_id, account_id, loan_id, stock_grant_id, stock_vest_id) = 1),
    ADD CONSTRAINT attachment_links_stock_grant_id_fkey FOREIGN KEY (tenant_id, stock_grant_id)
        REFERENCES public.stock_grants(tenant_id, id) ON DELETE CASCADE,
    ADD CONSTRAINT attachment_links_stock_vest_id_fkey FOREIGN KEY (tenant_id, stock_vest_id)
        REFERENCES public.stock_vests(tenant_id, id) ON DELETE CASCADE;
CREATE UNIQUE INDEX attachment_links_stock_grant_key ON public.attachment_links USING btree (tenant_id, stock_grant_id, attachment_id) WHERE (stock_grant_id IS NOT NULL);
CREATE UNIQUE INDEX attachment_links_stock_vest_key ON public.attachment_links USING btree (tenant_id, stock_vest_id, attachment_id) WHERE (stock_vest_id IS NOT NULL);

COMMENT ON TABLE public.attachment_links IS 'A document (attachments) on a record: exactly one of the record columns. Deleting a transaction, holding event, paycheck, W-2, account, loan, stock grant or vest takes its links, never the document; a budget item, merchant or goal isn''t deleted while one is on it.';

ALTER TABLE public.document_folders
    ADD COLUMN stock_grant_id integer,
    ADD CONSTRAINT document_folders_stock_grant_id_fkey FOREIGN KEY (tenant_id, stock_grant_id)
        REFERENCES public.stock_grants(tenant_id, id) ON DELETE SET NULL (stock_grant_id),
    DROP CONSTRAINT document_folders_one_record,
    ADD CONSTRAINT document_folders_one_record CHECK (num_nonnulls(account_id, budget_item_id, stock_grant_id) <= 1);
CREATE UNIQUE INDEX document_folders_stock_grant_key ON public.document_folders USING btree (tenant_id, stock_grant_id) WHERE (stock_grant_id IS NOT NULL);
COMMENT ON COLUMN public.document_folders.stock_grant_id IS 'The stock grant whose folder it is, as account_id is an account''s: its documents and its vests'' go in it.';

-- The RSUs folder, last among the top folders, as the Accounts folder was added: a folder already
-- called RSUs becomes it; where another default folder has that name, the new one is RSUs 2, or
-- the first number free.
UPDATE public.document_folders
   SET default_key = 'rsus'
 WHERE parent_id IS NULL AND name = 'RSUs' AND default_key IS NULL;
INSERT INTO public.document_folders (tenant_id, name, default_key, sort_order)
SELECT t.id,
       (SELECT names.name
          FROM (SELECT n, CASE n WHEN 1 THEN 'RSUs' ELSE 'RSUs ' || n END AS name
                  FROM generate_series(1, 1 + (SELECT count(*) FROM public.document_folders f WHERE f.tenant_id = t.id)) AS n) names
         WHERE NOT EXISTS (SELECT 1 FROM public.document_folders f WHERE f.tenant_id = t.id AND f.parent_id IS NULL AND f.name = names.name)
         ORDER BY names.n LIMIT 1),
       'rsus',
       COALESCE((SELECT max(f.sort_order) + 1 FROM public.document_folders f WHERE f.tenant_id = t.id AND f.parent_id IS NULL), 0)
  FROM public.tenants t
 WHERE NOT EXISTS (SELECT 1 FROM public.document_folders f WHERE f.tenant_id = t.id AND f.default_key = 'rsus');

-- Stock vest pay ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.paycheck_counts_as_effect(p_counts_as text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
    SELECT CASE
        WHEN p_counts_as IN ('regular_pay', 'irregular_pay', 'commission_pay', 'stock_vest_pay') THEN 'adds_to_gross'
        WHEN p_counts_as IN ('federal_income_tax', 'state_income_tax', 'local_income_tax', 'income_tax',
                             'social_security_tax', 'medicare_tax', 'state_disability_tax', 'payroll_tax',
                             'pretax_retirement_deferral', 'roth_retirement_deferral', 'after_tax_retirement_deferral',
                             'retirement_loan_repayment', 'hsa_contribution',
                             'health_fsa_contribution', 'dependent_care_fsa_contribution', 'fsa_contribution',
                             'health_premium') THEN 'comes_off_net'
        WHEN p_counts_as IN ('employer_retirement_match', 'employer_hsa_contribution') THEN 'no_effect'
    END
$$;

-- The list spelled as Postgres prints it once reloaded, as the paychecks migrations' are.
ALTER TABLE public.paycheck_categories
    DROP CONSTRAINT paycheck_categories_counts_as_check,
    ADD CONSTRAINT paycheck_categories_counts_as_check CHECK (((counts_as)::text = ANY (ARRAY[('regular_pay'::character varying)::text, ('irregular_pay'::character varying)::text, ('commission_pay'::character varying)::text, ('stock_vest_pay'::character varying)::text, ('federal_income_tax'::character varying)::text, ('state_income_tax'::character varying)::text, ('local_income_tax'::character varying)::text, ('income_tax'::character varying)::text, ('social_security_tax'::character varying)::text, ('medicare_tax'::character varying)::text, ('state_disability_tax'::character varying)::text, ('payroll_tax'::character varying)::text, ('pretax_retirement_deferral'::character varying)::text, ('roth_retirement_deferral'::character varying)::text, ('after_tax_retirement_deferral'::character varying)::text, ('retirement_loan_repayment'::character varying)::text, ('employer_retirement_match'::character varying)::text, ('hsa_contribution'::character varying)::text, ('employer_hsa_contribution'::character varying)::text, ('health_fsa_contribution'::character varying)::text, ('dependent_care_fsa_contribution'::character varying)::text, ('fsa_contribution'::character varying)::text, ('health_premium'::character varying)::text])));

-- With the table's triggers off, as the paycheck tax meanings migration: the audit timestamps stay,
-- and the kind has the effect of the one it replaces.
ALTER TABLE public.paycheck_categories DISABLE TRIGGER update_paycheck_categories_updated_at;
ALTER TABLE public.paycheck_categories DISABLE TRIGGER trg_paycheck_categories_tree;

UPDATE public.paycheck_categories
   SET counts_as = 'stock_vest_pay'
 WHERE parent_id IS NOT NULL
   AND counts_as = 'irregular_pay'
   AND name ~* '\m(rsus?|restricted stock|stock vest(s|ed|ing)?|vested stock)\M';

ALTER TABLE public.paycheck_categories ENABLE TRIGGER trg_paycheck_categories_tree;
ALTER TABLE public.paycheck_categories ENABLE TRIGGER update_paycheck_categories_updated_at;

-- === DOWN ===

ALTER TABLE public.paycheck_categories DISABLE TRIGGER update_paycheck_categories_updated_at;
ALTER TABLE public.paycheck_categories DISABLE TRIGGER trg_paycheck_categories_tree;

UPDATE public.paycheck_categories SET counts_as = 'irregular_pay' WHERE counts_as = 'stock_vest_pay';

ALTER TABLE public.paycheck_categories ENABLE TRIGGER trg_paycheck_categories_tree;
ALTER TABLE public.paycheck_categories ENABLE TRIGGER update_paycheck_categories_updated_at;

ALTER TABLE public.paycheck_categories
    DROP CONSTRAINT paycheck_categories_counts_as_check,
    ADD CONSTRAINT paycheck_categories_counts_as_check CHECK (((counts_as)::text = ANY (ARRAY[('regular_pay'::character varying)::text, ('irregular_pay'::character varying)::text, ('commission_pay'::character varying)::text, ('federal_income_tax'::character varying)::text, ('state_income_tax'::character varying)::text, ('local_income_tax'::character varying)::text, ('income_tax'::character varying)::text, ('social_security_tax'::character varying)::text, ('medicare_tax'::character varying)::text, ('state_disability_tax'::character varying)::text, ('payroll_tax'::character varying)::text, ('pretax_retirement_deferral'::character varying)::text, ('roth_retirement_deferral'::character varying)::text, ('after_tax_retirement_deferral'::character varying)::text, ('retirement_loan_repayment'::character varying)::text, ('employer_retirement_match'::character varying)::text, ('hsa_contribution'::character varying)::text, ('employer_hsa_contribution'::character varying)::text, ('health_fsa_contribution'::character varying)::text, ('dependent_care_fsa_contribution'::character varying)::text, ('fsa_contribution'::character varying)::text, ('health_premium'::character varying)::text])));

CREATE OR REPLACE FUNCTION public.paycheck_counts_as_effect(p_counts_as text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
    SELECT CASE
        WHEN p_counts_as IN ('regular_pay', 'irregular_pay', 'commission_pay') THEN 'adds_to_gross'
        WHEN p_counts_as IN ('federal_income_tax', 'state_income_tax', 'local_income_tax', 'income_tax',
                             'social_security_tax', 'medicare_tax', 'state_disability_tax', 'payroll_tax',
                             'pretax_retirement_deferral', 'roth_retirement_deferral', 'after_tax_retirement_deferral',
                             'retirement_loan_repayment', 'hsa_contribution',
                             'health_fsa_contribution', 'dependent_care_fsa_contribution', 'fsa_contribution',
                             'health_premium') THEN 'comes_off_net'
        WHEN p_counts_as IN ('employer_retirement_match', 'employer_hsa_contribution') THEN 'no_effect'
    END
$$;

-- The RSUs folder goes where nothing is in it (another, or one with documents, stays an ordinary folder).
DELETE FROM public.document_folders f
 WHERE f.default_key = 'rsus'
   AND NOT EXISTS (SELECT 1 FROM public.attachments a WHERE a.folder_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM public.document_folders c WHERE c.parent_id = f.id);
UPDATE public.document_folders SET default_key = NULL WHERE default_key = 'rsus';
ALTER TABLE public.document_folders
    DROP COLUMN stock_grant_id,
    ADD CONSTRAINT document_folders_one_record CHECK (num_nonnulls(account_id, budget_item_id) <= 1);

-- A grant's and a vest's documents stay in the library, on no record.
DELETE FROM public.attachment_links WHERE stock_grant_id IS NOT NULL OR stock_vest_id IS NOT NULL;
ALTER TABLE public.attachment_links
    DROP CONSTRAINT attachment_links_one_record,
    DROP COLUMN stock_grant_id,
    DROP COLUMN stock_vest_id,
    ADD CONSTRAINT attachment_links_one_record CHECK (num_nonnulls(transaction_id, budget_item_id, merchant_id, holding_event_id, paycheck_id, goal_id, w2_id, account_id, loan_id) = 1);
COMMENT ON TABLE public.attachment_links IS 'A document (attachments) on a record: exactly one of the record columns. Deleting a transaction, holding event, paycheck, W-2, account or loan takes its links, never the document; a budget item, merchant or goal isn''t deleted while one is on it.';

DROP TABLE public.stock_vests;
DROP TABLE public.stock_grants;
