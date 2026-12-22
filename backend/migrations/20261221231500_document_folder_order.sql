-- The order of the documents library's folders, as people arrange them: each folder's place among
-- the folders beside it (the same parent), 0 first. Folders were listed by name; existing ones
-- keep that order. A new folder goes last; dragging one renumbers its new siblings 0, 1, 2, …

ALTER TABLE public.document_folders ADD COLUMN sort_order integer DEFAULT 0 NOT NULL;
ALTER TABLE public.document_folders ADD CONSTRAINT document_folders_sort_order_check CHECK (sort_order >= 0);

UPDATE public.document_folders f
   SET sort_order = o.place
  FROM (SELECT id, (row_number() OVER (PARTITION BY tenant_id, parent_id ORDER BY name, id) - 1)::int AS place
          FROM public.document_folders) o
 WHERE o.id = f.id;

COMMENT ON COLUMN public.document_folders.sort_order IS 'Its place among the folders in the same parent, 0 first; ties by name.';

-- === DOWN ===

ALTER TABLE public.document_folders DROP COLUMN sort_order;
