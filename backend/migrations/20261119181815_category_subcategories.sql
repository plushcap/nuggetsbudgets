-- Migration: categories take one level of subcategories; categories.priority goes
-- Created: 2026-11-19T18:18:15.000Z
--
-- categories.parent_id: the top-level category a subcategory is under; NULL for a top-level
-- category. Every category there is stays top-level (nothing is converted). Two levels only:
--   - a subcategory's parent is a top-level category, and a category with subcategories can't
--     become one: trg_categories_two_levels, after a row gets a parent, refuses either
--     (check_violation, constraint categories_two_levels). It takes a per-tenant advisory lock
--     first (the class CategoryService takes before its own checks), so two moves at once (A
--     under B while B goes under C) are checked one after the other, each seeing the other's
--     committed rows. That holds in READ COMMITTED, where each statement takes a new snapshot,
--     so the trigger refuses a parent set in a REPEATABLE READ or SERIALIZABLE transaction;
--   - not its own parent (chk_categories_not_own_parent);
--   - a category with subcategories can't be deleted: the key is NO ACTION, and CategoryService
--     refuses it first (409 CATEGORY_HAS_SUBCATEGORIES), so a subcategory never loses its parent
--     or turns top-level behind the user's back.
-- The key includes tenant_id (categories_tenant_id_id_key is the UNIQUE (tenant_id, id) it
-- references), so a category can't sit under another tenant's.
--
-- A name is unique among its siblings, not in the whole tenant: "Other" may be under two parents.
-- uq_categories_tenant_parent_name_key is (tenant_id, parent_id, name_key) NULLS NOT DISTINCT, so
-- the top level (parent_id NULL) is one set of siblings. It replaces uq_categories_tenant_name_key
-- and, by its (tenant_id, parent_id) prefix, serves the foreign key and the children lookups.
--
-- categories.priority goes: free text that defaulted to 'Undefined', and nothing read it. A budget
-- item's own priority (Essential or Optional) is the one the Budget and the retirement plan read.

ALTER TABLE public.categories
    ADD COLUMN parent_id integer,
    ADD CONSTRAINT chk_categories_not_own_parent CHECK (parent_id IS NULL OR parent_id <> id),
    ADD CONSTRAINT categories_parent_id_fkey FOREIGN KEY (tenant_id, parent_id) REFERENCES public.categories(tenant_id, id);

COMMENT ON COLUMN public.categories.parent_id IS 'The top-level category this subcategory is under; NULL for a top-level category. Two levels only (trg_categories_two_levels).';

DROP INDEX public.uq_categories_tenant_name_key;
CREATE UNIQUE INDEX uq_categories_tenant_parent_name_key ON public.categories USING btree (tenant_id, parent_id, name_key) NULLS NOT DISTINCT;

ALTER TABLE public.categories DROP COLUMN priority;

CREATE FUNCTION public.check_category_two_levels() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    parent_parent integer;
BEGIN
    -- One change of the tree at a time in a tenant: a move another transaction holds this lock
    -- for is committed or rolled back before the reads below, each a statement of its own, see
    -- the categories (READ COMMITTED). CategoryService takes it first (CATEGORY_TREE_LOCK_CLASS,
    -- 0x43415447), before its own checks. Released when the transaction ends.
    -- The lock serializes the checks only where each statement sees what committed before it:
    -- under REPEATABLE READ or SERIALIZABLE a transaction would check against the snapshot it
    -- took before the lock, and two moves could make three levels. The app writes categories in
    -- READ COMMITTED; a move in a stricter transaction is refused rather than let through.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'A category gets a parent only in a READ COMMITTED transaction'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'categories_two_levels', TABLE = 'categories';
    END IF;
    PERFORM pg_advisory_xact_lock(1128354887, NEW.tenant_id);

    -- Checked after the statement, with every row it wrote there. The parent (the foreign key
    -- has found it) must be top-level.
    SELECT c.parent_id INTO parent_parent
      FROM public.categories c
     WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.parent_id;
    IF parent_parent IS NOT NULL THEN
        RAISE EXCEPTION 'A subcategory''s parent must be a top-level category'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'categories_two_levels', TABLE = 'categories';
    END IF;
    -- And the category itself has no subcategories.
    IF EXISTS (SELECT 1 FROM public.categories c WHERE c.tenant_id = NEW.tenant_id AND c.parent_id = NEW.id) THEN
        RAISE EXCEPTION 'A category with subcategories can''t become a subcategory'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'categories_two_levels', TABLE = 'categories';
    END IF;
    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.check_category_two_levels() IS 'Row trigger on categories, after a row gets a parent: the parent must be top-level and the row must have no subcategories (categories go two levels deep). Serialized per tenant by an advisory lock.';

CREATE TRIGGER trg_categories_two_levels AFTER INSERT OR UPDATE OF parent_id ON public.categories FOR EACH ROW WHEN (NEW.parent_id IS NOT NULL) EXECUTE FUNCTION public.check_category_two_levels();

-- === DOWN ===

-- Back to one flat list: every subcategory becomes top-level. The tenant-wide unique name comes
-- back, so this fails while two categories of a tenant share a name (under different parents):
-- rename one first. priority comes back as 'Undefined' everywhere (what it held is gone).
DROP TRIGGER trg_categories_two_levels ON public.categories;
DROP FUNCTION public.check_category_two_levels();

ALTER TABLE public.categories ADD COLUMN priority character varying(50) DEFAULT 'Undefined'::character varying;

DROP INDEX public.uq_categories_tenant_parent_name_key;
CREATE UNIQUE INDEX uq_categories_tenant_name_key ON public.categories USING btree (tenant_id, name_key);

ALTER TABLE public.categories
    DROP CONSTRAINT categories_parent_id_fkey,
    DROP CONSTRAINT chk_categories_not_own_parent,
    DROP COLUMN parent_id;
