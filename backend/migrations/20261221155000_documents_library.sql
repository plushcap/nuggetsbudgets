-- Migration: documents library
-- Created: 2026-12-21T15:50:00.000Z
--
-- Every uploaded file is a document of the ledger's library (the Documents page), in a folder or
-- none, and on any number of records:
--
--  - document_folders: the library's folders, nested (parent_id). A ledger starts with the default
--    ones (DOCUMENT_FOLDER_DEFAULTS in @nuggets/shared): Receipts, Paychecks, Taxes (W2s, 1099s,
--    Tax Returns), Bank Statements, Insurance and Bills, each with its default_key, which says
--    where a record's documents go when an upload names no folder (a paycheck's paystub to
--    Paychecks, a W-2's to W2s). A folder can be renamed and moved; its default_key stays with it.
--    A folder is deleted only empty (the service moves what it holds up first): parent_id is
--    RESTRICT.
--  - attachments.folder_id: the document's folder; none is the library's top. A folder deleted
--    leaves it there (SET NULL).
--  - attachment_links: a document on a record, one row each, so a document is on any number of
--    records (a bank statement on an account and on its transactions) and a record has any number
--    of documents. It replaces the attachments' own columns naming one record of each kind
--    (transaction_id, budget_item_id, merchant_id, holding_event_id, paycheck_id, goal_id, w2_id),
--    and it can name an account too. Deleting a transaction, holding event, paycheck, W-2 or
--    account takes its links with it, never the document, which stays in the library: so
--    detach_shared_attachments and attachment_is_shared go. A budget item, a merchant or a goal
--    still isn't deleted while a document is on it (RESTRICT), as before.
--
-- Every attachment gets a link for each record it named, and a folder by the first it was on of a
-- paycheck, a W-2, a transaction, a merchant or a budget item.
--
-- Documents and folders are financial records the household keeps, not use: no retention job.

-- Folders ----------------------------------------------------------------------------------

CREATE TABLE public.document_folders (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    parent_id integer,
    name character varying(100) NOT NULL,
    default_key character varying(40),
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT document_folders_uuid_key UNIQUE (uuid),
    CONSTRAINT document_folders_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT document_folders_name_key UNIQUE NULLS NOT DISTINCT (tenant_id, parent_id, name),
    CONSTRAINT document_folders_name_check CHECK (length(btrim((name)::text)) > 0),
    CONSTRAINT document_folders_not_own_parent CHECK (parent_id IS DISTINCT FROM id),
    CONSTRAINT document_folders_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT document_folders_parent_id_fkey FOREIGN KEY (tenant_id, parent_id)
        REFERENCES public.document_folders(tenant_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX document_folders_default_key_key ON public.document_folders USING btree (tenant_id, default_key) WHERE (default_key IS NOT NULL);

COMMENT ON TABLE public.document_folders IS 'The folders of a tenant''s documents library, nested by parent_id. Deleted only empty.';
COMMENT ON COLUMN public.document_folders.default_key IS 'A default folder''s key (DOCUMENT_FOLDER_DEFAULTS): where a record''s documents go when an upload names no folder. Stays with the folder when it is renamed or moved.';

ALTER TABLE public.document_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_folders FORCE ROW LEVEL SECURITY;
CREATE POLICY document_folders_tenant_isolation ON public.document_folders
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.document_folders TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.document_folders_id_seq TO nuggets_app;
CREATE TRIGGER update_document_folders_updated_at BEFORE UPDATE ON public.document_folders
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Every ledger's default folders (as the owner: RLS doesn't apply).
WITH tops AS (
    INSERT INTO public.document_folders (tenant_id, name, default_key)
    SELECT t.id, d.name, d.key
      FROM public.tenants t
     CROSS JOIN (VALUES ('Receipts', 'receipts'), ('Paychecks', 'paychecks'), ('Taxes', 'taxes'),
                        ('Bank Statements', 'bank_statements'), ('Insurance', 'insurance'), ('Bills', 'bills')) AS d(name, key)
    RETURNING id, tenant_id, default_key
)
INSERT INTO public.document_folders (tenant_id, parent_id, name, default_key)
SELECT tops.tenant_id, tops.id, d.name, d.key
  FROM tops
 CROSS JOIN (VALUES ('W2s', 'w2s'), ('1099s', '1099s'), ('Tax Returns', 'tax_returns')) AS d(name, key)
 WHERE tops.default_key = 'taxes';

-- A document's folder ----------------------------------------------------------------------

ALTER TABLE public.attachments
    ADD CONSTRAINT attachments_tenant_id_id_key UNIQUE (tenant_id, id),
    ADD COLUMN folder_id integer,
    ADD CONSTRAINT attachments_folder_id_fkey FOREIGN KEY (tenant_id, folder_id)
        REFERENCES public.document_folders(tenant_id, id) ON DELETE SET NULL (folder_id);
-- The unique key leads with tenant_id: an index on it alone repeats it.
DROP INDEX public.idx_attachments_tenant_id;
CREATE INDEX idx_attachments_folder_id ON public.attachments USING btree (tenant_id, folder_id);
-- The library's pages, newest first.
CREATE INDEX idx_attachments_created_at ON public.attachments USING btree (tenant_id, created_at DESC, id DESC);

COMMENT ON COLUMN public.attachments.folder_id IS 'The document''s folder in the library; none is the library''s top.';

-- Links ------------------------------------------------------------------------------------

CREATE TABLE public.attachment_links (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    attachment_id integer NOT NULL,
    transaction_id integer,
    budget_item_id integer,
    merchant_id integer,
    holding_event_id integer,
    paycheck_id integer,
    goal_id integer,
    w2_id integer,
    account_id integer,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT attachment_links_uuid_key UNIQUE (uuid),
    CONSTRAINT attachment_links_one_record CHECK (num_nonnulls(transaction_id, budget_item_id, merchant_id, holding_event_id, paycheck_id, goal_id, w2_id, account_id) = 1),
    CONSTRAINT attachment_links_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT attachment_links_attachment_id_fkey FOREIGN KEY (tenant_id, attachment_id)
        REFERENCES public.attachments(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT attachment_links_transaction_id_fkey FOREIGN KEY (tenant_id, transaction_id)
        REFERENCES public.transactions(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT attachment_links_budget_item_id_fkey FOREIGN KEY (tenant_id, budget_item_id)
        REFERENCES public.budget_items(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT attachment_links_merchant_id_fkey FOREIGN KEY (tenant_id, merchant_id)
        REFERENCES public.merchants(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT attachment_links_holding_event_id_fkey FOREIGN KEY (tenant_id, holding_event_id)
        REFERENCES public.holding_events(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT attachment_links_paycheck_id_fkey FOREIGN KEY (tenant_id, paycheck_id)
        REFERENCES public.paychecks(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT attachment_links_goal_id_fkey FOREIGN KEY (tenant_id, goal_id)
        REFERENCES public.goals(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT attachment_links_w2_id_fkey FOREIGN KEY (tenant_id, w2_id)
        REFERENCES public.w2s(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT attachment_links_account_id_fkey FOREIGN KEY (tenant_id, account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE CASCADE
);

-- A document is on a record once; each also serves its record's documents and the key's deletes.
CREATE UNIQUE INDEX attachment_links_transaction_key ON public.attachment_links USING btree (tenant_id, transaction_id, attachment_id) WHERE (transaction_id IS NOT NULL);
CREATE UNIQUE INDEX attachment_links_budget_item_key ON public.attachment_links USING btree (tenant_id, budget_item_id, attachment_id) WHERE (budget_item_id IS NOT NULL);
CREATE UNIQUE INDEX attachment_links_merchant_key ON public.attachment_links USING btree (tenant_id, merchant_id, attachment_id) WHERE (merchant_id IS NOT NULL);
CREATE UNIQUE INDEX attachment_links_holding_event_key ON public.attachment_links USING btree (tenant_id, holding_event_id, attachment_id) WHERE (holding_event_id IS NOT NULL);
CREATE UNIQUE INDEX attachment_links_paycheck_key ON public.attachment_links USING btree (tenant_id, paycheck_id, attachment_id) WHERE (paycheck_id IS NOT NULL);
CREATE UNIQUE INDEX attachment_links_goal_key ON public.attachment_links USING btree (tenant_id, goal_id, attachment_id) WHERE (goal_id IS NOT NULL);
CREATE UNIQUE INDEX attachment_links_w2_key ON public.attachment_links USING btree (tenant_id, w2_id, attachment_id) WHERE (w2_id IS NOT NULL);
CREATE UNIQUE INDEX attachment_links_account_key ON public.attachment_links USING btree (tenant_id, account_id, attachment_id) WHERE (account_id IS NOT NULL);
CREATE INDEX idx_attachment_links_attachment_id ON public.attachment_links USING btree (tenant_id, attachment_id);

COMMENT ON TABLE public.attachment_links IS 'A document (attachments) on a record: exactly one of the record columns. Deleting a transaction, holding event, paycheck, W-2 or account takes its links, never the document; a budget item, merchant or goal isn''t deleted while one is on it.';

ALTER TABLE public.attachment_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attachment_links FORCE ROW LEVEL SECURITY;
CREATE POLICY attachment_links_tenant_isolation ON public.attachment_links
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.attachment_links TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.attachment_links_id_seq TO nuggets_app;
CREATE TRIGGER attachment_links_clear_created_by_import AFTER INSERT OR UPDATE OF merchant_id ON public.attachment_links
    FOR EACH ROW WHEN ((new.merchant_id IS NOT NULL)) EXECUTE FUNCTION public.merchants_referenced_clear_created_by_import('merchant_id');

-- Each record an attachment named, as a link (in the order of the attachments, then the kinds).
INSERT INTO public.attachment_links (tenant_id, attachment_id, transaction_id, budget_item_id, merchant_id, holding_event_id, paycheck_id, goal_id, w2_id, created_at)
SELECT a.tenant_id, a.id,
       CASE k.kind WHEN 1 THEN a.transaction_id END,
       CASE k.kind WHEN 2 THEN a.budget_item_id END,
       CASE k.kind WHEN 3 THEN a.merchant_id END,
       CASE k.kind WHEN 4 THEN a.holding_event_id END,
       CASE k.kind WHEN 5 THEN a.paycheck_id END,
       CASE k.kind WHEN 6 THEN a.goal_id END,
       CASE k.kind WHEN 7 THEN a.w2_id END,
       a.created_at
  FROM public.attachments a
 CROSS JOIN generate_series(1, 7) AS k(kind)
 WHERE (k.kind = 1 AND a.transaction_id IS NOT NULL)
    OR (k.kind = 2 AND a.budget_item_id IS NOT NULL)
    OR (k.kind = 3 AND a.merchant_id IS NOT NULL)
    OR (k.kind = 4 AND a.holding_event_id IS NOT NULL)
    OR (k.kind = 5 AND a.paycheck_id IS NOT NULL)
    OR (k.kind = 6 AND a.goal_id IS NOT NULL)
    OR (k.kind = 7 AND a.w2_id IS NOT NULL)
 ORDER BY a.id, k.kind;

-- Each into the default folder of the first kind of record it was on, by this order.
UPDATE public.attachments a
   SET folder_id = f.id
  FROM public.document_folders f
 WHERE f.tenant_id = a.tenant_id
   AND f.default_key = CASE
         WHEN a.paycheck_id IS NOT NULL THEN 'paychecks'
         WHEN a.w2_id IS NOT NULL THEN 'w2s'
         WHEN a.transaction_id IS NOT NULL OR a.merchant_id IS NOT NULL THEN 'receipts'
         WHEN a.budget_item_id IS NOT NULL THEN 'bills'
       END;

-- The attachments' own record columns go, and what kept them --------------------------------

DROP TRIGGER trigger_w2s_detach_shared_attachments ON public.w2s;
DROP TRIGGER trigger_paychecks_detach_shared_attachments ON public.paychecks;
DROP TRIGGER trigger_holding_events_detach_shared_attachments ON public.holding_events;
DROP TRIGGER trigger_transactions_detach_shared_attachments ON public.transactions;
DROP FUNCTION public.detach_shared_attachments();
DROP FUNCTION public.attachment_is_shared(public.attachments);
DROP TRIGGER attachments_clear_created_by_import ON public.attachments;

ALTER TABLE public.attachments
    DROP CONSTRAINT attachments_has_relationship,
    DROP COLUMN budget_item_id,
    DROP COLUMN transaction_id,
    DROP COLUMN merchant_id,
    DROP COLUMN holding_event_id,
    DROP COLUMN paycheck_id,
    DROP COLUMN goal_id,
    DROP COLUMN w2_id;

COMMENT ON TABLE public.attachments IS 'A document of the tenant''s library: an uploaded file (stored encrypted, named safe_filename), in a folder or none, on the records attachment_links names.';

-- === DOWN ===

-- The attachments get their record columns back, in their places: the table is made again as it
-- was, from a copy. Each keeps one record of each kind (its first link's); a document on no
-- record goes (its file stays on disk, as a cascade leaves one), as does an account's link.
CREATE TEMPORARY TABLE attachments_before_down ON COMMIT DROP AS
SELECT a.id, a.uuid,
       (SELECT min(l.budget_item_id) FROM public.attachment_links l WHERE l.attachment_id = a.id) AS budget_item_id,
       (SELECT min(l.transaction_id) FROM public.attachment_links l WHERE l.attachment_id = a.id) AS transaction_id,
       (SELECT min(l.merchant_id) FROM public.attachment_links l WHERE l.attachment_id = a.id) AS merchant_id,
       a.name, a.original_filename, a.safe_filename, a.file_extension, a.file_size, a.mime_type,
       a.date_uploaded, a.bill_date, a.notes, a.file_name, a.attachment_type, a.created_at, a.updated_at, a.tenant_id,
       (SELECT min(l.holding_event_id) FROM public.attachment_links l WHERE l.attachment_id = a.id) AS holding_event_id,
       (SELECT min(l.paycheck_id) FROM public.attachment_links l WHERE l.attachment_id = a.id) AS paycheck_id,
       (SELECT min(l.goal_id) FROM public.attachment_links l WHERE l.attachment_id = a.id) AS goal_id,
       (SELECT min(l.w2_id) FROM public.attachment_links l WHERE l.attachment_id = a.id) AS w2_id
  FROM public.attachments a;

DROP TABLE public.attachment_links;
ALTER SEQUENCE public.attachments_id_seq OWNED BY NONE;
DROP TABLE public.attachments;
DROP TABLE public.document_folders;

CREATE TABLE public.attachments (
    id integer NOT NULL,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    budget_item_id integer,
    transaction_id integer,
    merchant_id integer,
    name character varying(255) NOT NULL,
    original_filename character varying(500) NOT NULL,
    safe_filename character varying(500) NOT NULL,
    file_extension character varying(10) NOT NULL,
    file_size bigint,
    mime_type character varying(100),
    date_uploaded timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    bill_date date,
    notes text,
    file_name character varying(500) NOT NULL,
    attachment_type character varying(50) DEFAULT 'document'::character varying,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    holding_event_id integer,
    paycheck_id integer,
    goal_id integer,
    w2_id integer,
    CONSTRAINT attachments_has_relationship CHECK (((budget_item_id IS NOT NULL) OR (transaction_id IS NOT NULL) OR (merchant_id IS NOT NULL) OR (holding_event_id IS NOT NULL) OR (paycheck_id IS NOT NULL) OR (goal_id IS NOT NULL) OR (w2_id IS NOT NULL)))
);

INSERT INTO public.attachments
SELECT * FROM attachments_before_down
 WHERE num_nonnulls(budget_item_id, transaction_id, merchant_id, holding_event_id, paycheck_id, goal_id, w2_id) > 0;

ALTER TABLE ONLY public.attachments FORCE ROW LEVEL SECURITY;
ALTER SEQUENCE public.attachments_id_seq OWNED BY public.attachments.id;
ALTER TABLE ONLY public.attachments ALTER COLUMN id SET DEFAULT nextval('public.attachments_id_seq'::regclass);
ALTER TABLE ONLY public.attachments ADD CONSTRAINT attachments_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.attachments ADD CONSTRAINT attachments_uuid_key UNIQUE (uuid);
CREATE INDEX idx_attachments_attachment_type ON public.attachments USING btree (attachment_type);
CREATE INDEX idx_attachments_bill_date ON public.attachments USING btree (bill_date);
CREATE INDEX idx_attachments_budget_item_id ON public.attachments USING btree (budget_item_id);
CREATE INDEX idx_attachments_date_uploaded ON public.attachments USING btree (date_uploaded);
CREATE INDEX idx_attachments_file_extension ON public.attachments USING btree (file_extension);
CREATE INDEX idx_attachments_goal_id ON public.attachments USING btree (goal_id);
CREATE INDEX idx_attachments_holding_event_id ON public.attachments USING btree (holding_event_id);
CREATE INDEX idx_attachments_merchant_id ON public.attachments USING btree (merchant_id);
CREATE INDEX idx_attachments_paycheck_id ON public.attachments USING btree (paycheck_id);
CREATE INDEX idx_attachments_tenant_id ON public.attachments USING btree (tenant_id);
CREATE INDEX idx_attachments_transaction_id ON public.attachments USING btree (transaction_id);
CREATE INDEX idx_attachments_w2_id ON public.attachments USING btree (w2_id);
CREATE TRIGGER attachments_clear_created_by_import AFTER INSERT OR UPDATE OF merchant_id ON public.attachments FOR EACH ROW WHEN ((new.merchant_id IS NOT NULL)) EXECUTE FUNCTION public.merchants_referenced_clear_created_by_import('merchant_id');
CREATE TRIGGER generate_attachment_safe_filename BEFORE INSERT OR UPDATE ON public.attachments FOR EACH ROW EXECUTE FUNCTION public.generate_safe_filename();
CREATE TRIGGER update_attachments_updated_at BEFORE UPDATE ON public.attachments FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
ALTER TABLE ONLY public.attachments
    ADD CONSTRAINT attachments_budget_item_id_fkey FOREIGN KEY (tenant_id, budget_item_id) REFERENCES public.budget_items(tenant_id, id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.attachments
    ADD CONSTRAINT attachments_goal_id_fkey FOREIGN KEY (tenant_id, goal_id) REFERENCES public.goals(tenant_id, id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.attachments
    ADD CONSTRAINT attachments_holding_event_id_fkey FOREIGN KEY (tenant_id, holding_event_id) REFERENCES public.holding_events(tenant_id, id) ON DELETE CASCADE;
ALTER TABLE ONLY public.attachments
    ADD CONSTRAINT attachments_merchant_id_fkey FOREIGN KEY (tenant_id, merchant_id) REFERENCES public.merchants(tenant_id, id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.attachments
    ADD CONSTRAINT attachments_paycheck_id_fkey FOREIGN KEY (tenant_id, paycheck_id) REFERENCES public.paychecks(tenant_id, id) ON DELETE CASCADE;
ALTER TABLE ONLY public.attachments
    ADD CONSTRAINT attachments_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);
ALTER TABLE ONLY public.attachments
    ADD CONSTRAINT attachments_transaction_id_fkey FOREIGN KEY (tenant_id, transaction_id) REFERENCES public.transactions(tenant_id, id) ON DELETE CASCADE;
ALTER TABLE ONLY public.attachments
    ADD CONSTRAINT attachments_w2_id_fkey FOREIGN KEY (tenant_id, w2_id) REFERENCES public.w2s(tenant_id, id) ON DELETE CASCADE;
ALTER TABLE public.attachments ENABLE ROW LEVEL SECURITY;
CREATE POLICY attachments_tenant_isolation ON public.attachments USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, DELETE, UPDATE ON TABLE public.attachments TO nuggets_app;

CREATE FUNCTION public.attachment_is_shared(a public.attachments) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $$
    SELECT num_nonnulls(a.transaction_id, a.budget_item_id, a.merchant_id, a.holding_event_id, a.paycheck_id, a.goal_id, a.w2_id) > 1
$$;

COMMENT ON FUNCTION public.attachment_is_shared(public.attachments) IS 'Whether an attachment is on more than one thing (a transaction, budget item, merchant, holding event, paycheck, goal or W-2): deleting one of them then only takes the attachment off it.';

CREATE FUNCTION public.detach_shared_attachments() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
BEGIN
    EXECUTE format('UPDATE public.attachments a SET %1$I = NULL'
                   ' WHERE a.tenant_id = $1 AND a.%1$I = $2 AND public.attachment_is_shared(a)', TG_ARGV[0])
      USING OLD.tenant_id, OLD.id;
    RETURN OLD;
END;
$_$;

COMMENT ON FUNCTION public.detach_shared_attachments() IS 'Row trigger on the tables whose rows take their attachments with them (ON DELETE CASCADE): before one is deleted, it comes off the attachments that are on something else too (their column TG_ARGV[0] is nulled), so only its own go.';

CREATE TRIGGER trigger_transactions_detach_shared_attachments BEFORE DELETE ON public.transactions
    FOR EACH ROW EXECUTE FUNCTION public.detach_shared_attachments('transaction_id');
CREATE TRIGGER trigger_holding_events_detach_shared_attachments BEFORE DELETE ON public.holding_events
    FOR EACH ROW EXECUTE FUNCTION public.detach_shared_attachments('holding_event_id');
CREATE TRIGGER trigger_paychecks_detach_shared_attachments BEFORE DELETE ON public.paychecks
    FOR EACH ROW EXECUTE FUNCTION public.detach_shared_attachments('paycheck_id');
CREATE TRIGGER trigger_w2s_detach_shared_attachments BEFORE DELETE ON public.w2s
    FOR EACH ROW EXECUTE FUNCTION public.detach_shared_attachments('w2_id');

COMMENT ON COLUMN public.attachments.paycheck_id IS 'The paycheck a document (its paystub) is attached to; deleted with it, unless it is on something else too.';
COMMENT ON COLUMN public.attachments.w2_id IS 'The W-2 a document (the form, or its W-2c) is attached to; deleted with it, unless it is on something else too.';
