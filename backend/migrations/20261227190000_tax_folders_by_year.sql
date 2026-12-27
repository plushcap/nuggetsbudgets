-- Migration: tax documents by year, and documents' content hashes
-- Created: 2026-12-27T19:00:00.000Z
--
-- Tax documents are filed by tax year, then by kind: Taxes > 2026 > W2s. The app makes both folders
-- when the first document of that year and kind is uploaded (services/attachments/recordFolders.ts),
-- finding them by name under Taxes, so a folder someone made there is used. The default folders
-- directly under Taxes (W2s, 1099s, Tax Returns) are no longer defaults:
--
--  - a document in one that is on a W-2 or a tax year moves to that year's folder (its year is the
--    record's; one on records of two years stays);
--  - one left with no document and no folder in it goes;
--  - one with something in it still stays where it is, as an ordinary folder: nothing says for sure
--    which year those documents are of.
--
-- A ledger without its Taxes folder, or with it too deep for two folders more (five at most), moves
-- nothing.
--
-- attachments.content_sha256: the SHA-256 of a document's own bytes (its stored file is encrypted),
-- so the same file uploaded again is found (services/attachments/duplicates.ts). Null for a document
-- from before this, filled in when a file of its size is uploaded. A new nullable column: no rewrite.

ALTER TABLE public.attachments
    ADD COLUMN content_sha256 character varying(64),
    ADD CONSTRAINT attachments_content_sha256_check CHECK (content_sha256 ~ '^[0-9a-f]{64}$');
CREATE INDEX idx_attachments_content_sha256 ON public.attachments USING btree (tenant_id, content_sha256) WHERE (content_sha256 IS NOT NULL);
COMMENT ON COLUMN public.attachments.content_sha256 IS 'The SHA-256 of the file''s own bytes, in hex: the same file uploaded again is found by it. Null until worked out, for a document from before it was kept.';

-- Where each document whose record says its year goes. Its kind is its folder's; in Tax Returns,
-- where every tax year's upload went, its file's name says (taxDocumentFolder in @nuggets/shared).
CREATE TEMPORARY TABLE tax_moves ON COMMIT DROP AS
WITH RECURSIVE up(id, tenant_id, parent_id, depth) AS (
    SELECT id, tenant_id, parent_id, 1 FROM public.document_folders WHERE default_key = 'taxes'
  UNION ALL
    SELECT up.id, up.tenant_id, f.parent_id, up.depth + 1
      FROM up JOIN public.document_folders f ON f.id = up.parent_id
     WHERE up.depth < 100
), taxes AS (
    SELECT id, tenant_id FROM up GROUP BY id, tenant_id HAVING max(depth) <= 3
)
SELECT a.id AS attachment_id, a.tenant_id, taxes.id AS taxes_id, years.year,
       CASE
         WHEN f.default_key = 'w2s' THEN 'W2s'
         WHEN f.default_key = '1099s' THEN '1099s'
         WHEN a.original_filename ~* '(return|(^|[^0-9])(20[0-9][0-9])?1040([^0-9]|$))' THEN 'Tax Returns'
         WHEN a.original_filename ~ '(^|[^0-9])(20[0-9][0-9])?1099([^0-9]|$)' THEN '1099s'
         WHEN a.original_filename ~ '(^|[^0-9])(20[0-9][0-9])?5498([^0-9]|$)' THEN '5498s'
         WHEN a.original_filename ~* '(form|^|[^a-z])w[-_ ‐‑–]?2([^0-9]|$)' OR a.original_filename ~ '[a-z]W-?2([^0-9]|$)' THEN 'W2s'
         ELSE 'Tax Returns'
       END AS kind
  FROM public.attachments a
  JOIN public.document_folders f ON f.id = a.folder_id AND f.default_key IN ('w2s', '1099s', 'tax_returns')
  JOIN taxes ON taxes.tenant_id = a.tenant_id
 CROSS JOIN LATERAL (
         SELECT min(r.tax_year)::text AS year
           FROM (SELECT w.tax_year FROM public.attachment_links l JOIN public.w2s w ON w.id = l.w2_id WHERE l.attachment_id = a.id
                 UNION
                 SELECT t.tax_year FROM public.attachment_links l JOIN public.tax_filings t ON t.id = l.tax_filing_id WHERE l.attachment_id = a.id) r
         HAVING count(*) = 1
       ) years;

INSERT INTO public.document_folders (tenant_id, parent_id, name, sort_order)
SELECT y.tenant_id, y.taxes_id, y.year,
       (SELECT COALESCE(max(f.sort_order), -1) FROM public.document_folders f WHERE f.parent_id = y.taxes_id)
         + row_number() OVER (PARTITION BY y.taxes_id ORDER BY y.year)
  FROM (SELECT DISTINCT tenant_id, taxes_id, year FROM tax_moves) y
ON CONFLICT ON CONSTRAINT document_folders_name_key DO NOTHING;

INSERT INTO public.document_folders (tenant_id, parent_id, name, sort_order)
SELECT k.tenant_id, k.year_id, k.kind,
       (SELECT COALESCE(max(f.sort_order), -1) FROM public.document_folders f WHERE f.parent_id = k.year_id)
         + row_number() OVER (PARTITION BY k.year_id ORDER BY k.kind)
  FROM (SELECT DISTINCT m.tenant_id, y.id AS year_id, m.kind
          FROM tax_moves m JOIN public.document_folders y ON y.parent_id = m.taxes_id AND y.name = m.year) k
ON CONFLICT ON CONSTRAINT document_folders_name_key DO NOTHING;

UPDATE public.attachments a
   SET folder_id = k.id
  FROM tax_moves m
  JOIN public.document_folders y ON y.parent_id = m.taxes_id AND y.name = m.year
  JOIN public.document_folders k ON k.parent_id = y.id AND k.name = m.kind
 WHERE a.id = m.attachment_id;

-- Again while one goes: one may be in another.
DO $$
BEGIN
  LOOP
    DELETE FROM public.document_folders f
     WHERE f.default_key IN ('w2s', '1099s', 'tax_returns')
       AND NOT EXISTS (SELECT 1 FROM public.attachments a WHERE a.folder_id = f.id)
       AND NOT EXISTS (SELECT 1 FROM public.document_folders c WHERE c.parent_id = f.id);
    EXIT WHEN NOT FOUND;
  END LOOP;
END $$;
UPDATE public.document_folders SET default_key = NULL WHERE default_key IN ('w2s', '1099s', 'tax_returns');

-- === DOWN ===

-- The default folders come back under Taxes: a folder of the name there becomes it, else a new one.
-- The year folders and what is in them stay.
UPDATE public.document_folders f
   SET default_key = d.key
  FROM (VALUES ('W2s', 'w2s'), ('1099s', '1099s'), ('Tax Returns', 'tax_returns')) AS d(name, key),
       public.document_folders t
 WHERE t.default_key = 'taxes' AND f.parent_id = t.id AND f.name = d.name AND f.default_key IS NULL;
INSERT INTO public.document_folders (tenant_id, parent_id, name, default_key, sort_order)
SELECT t.tenant_id, t.id, d.name, d.key,
       (SELECT COALESCE(max(f.sort_order), -1) FROM public.document_folders f WHERE f.parent_id = t.id) + d.place
  FROM public.document_folders t
 CROSS JOIN (VALUES ('1099s', '1099s', 1), ('Tax Returns', 'tax_returns', 2), ('W2s', 'w2s', 3)) AS d(name, key, place)
 WHERE t.default_key = 'taxes'
ON CONFLICT DO NOTHING;

ALTER TABLE public.attachments DROP COLUMN content_sha256;
