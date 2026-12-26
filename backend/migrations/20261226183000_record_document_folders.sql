-- Migration: accounts' and budget items' own document folders
-- Created: 2026-12-26T18:30:00.000Z
--
-- An account's documents go in a folder of its own, under a new default folder, Accounts, and a
-- budget item's in one under Bills. The record's folder is made at its first upload
-- (services/attachments/recordFolders.ts), named after the record, and stays its folder when
-- someone renames or moves it: account_id or budget_item_id says whose it is, not its name.
-- Another kind of record with folders of its own gets a column like them.
--
-- Documents already filed stay where they are, and the Bank Statements folder stays.

ALTER TABLE public.document_folders
    ADD COLUMN account_id integer,
    ADD COLUMN budget_item_id integer,
    ADD CONSTRAINT document_folders_account_id_fkey FOREIGN KEY (tenant_id, account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE SET NULL (account_id),
    ADD CONSTRAINT document_folders_budget_item_id_fkey FOREIGN KEY (tenant_id, budget_item_id)
        REFERENCES public.budget_items(tenant_id, id) ON DELETE SET NULL (budget_item_id),
    ADD CONSTRAINT document_folders_one_record CHECK (num_nonnulls(account_id, budget_item_id) <= 1);
CREATE UNIQUE INDEX document_folders_account_key ON public.document_folders USING btree (tenant_id, account_id) WHERE (account_id IS NOT NULL);
CREATE UNIQUE INDEX document_folders_budget_item_key ON public.document_folders USING btree (tenant_id, budget_item_id) WHERE (budget_item_id IS NOT NULL);
COMMENT ON COLUMN public.document_folders.budget_item_id IS 'The budget item whose folder it is, as account_id is an account''s.';
COMMENT ON COLUMN public.document_folders.account_id IS 'The account whose folder it is: where its documents go when an upload names no folder. Stays with the folder when it is renamed or moved; nulled when the account is deleted.';

-- The Accounts folder, last among the top folders. A folder already called Accounts becomes it;
-- where another default folder has been renamed to that, the new one is Accounts 2, or the first
-- number free.
UPDATE public.document_folders
   SET default_key = 'accounts'
 WHERE parent_id IS NULL AND name = 'Accounts' AND default_key IS NULL;
INSERT INTO public.document_folders (tenant_id, name, default_key, sort_order)
SELECT t.id,
       (SELECT names.name
          FROM (SELECT n, CASE n WHEN 1 THEN 'Accounts' ELSE 'Accounts ' || n END AS name
                  FROM generate_series(1, 1 + (SELECT count(*) FROM public.document_folders f WHERE f.tenant_id = t.id)) AS n) names
         WHERE NOT EXISTS (SELECT 1 FROM public.document_folders f WHERE f.tenant_id = t.id AND f.parent_id IS NULL AND f.name = names.name)
         ORDER BY names.n LIMIT 1),
       'accounts',
       COALESCE((SELECT max(f.sort_order) + 1 FROM public.document_folders f WHERE f.tenant_id = t.id AND f.parent_id IS NULL), 0)
  FROM public.tenants t
 WHERE NOT EXISTS (SELECT 1 FROM public.document_folders f WHERE f.tenant_id = t.id AND f.default_key = 'accounts');

-- === DOWN ===

-- The Accounts folder goes where nothing is in it (one with documents or folders stays an ordinary
-- folder, as the records' own do).
DELETE FROM public.document_folders f
 WHERE f.default_key = 'accounts'
   AND NOT EXISTS (SELECT 1 FROM public.attachments a WHERE a.folder_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM public.document_folders c WHERE c.parent_id = f.id);
UPDATE public.document_folders SET default_key = NULL WHERE default_key = 'accounts';
ALTER TABLE public.document_folders DROP COLUMN budget_item_id, DROP COLUMN account_id;
