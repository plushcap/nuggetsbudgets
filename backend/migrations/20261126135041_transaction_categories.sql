-- Migration: categories on transactions, four levels deep, for the money flow
-- Created: 2026-11-26T13:50:41.000Z
--
-- The money flow (the Sankey) counts every transaction under one category, which tags can't
-- promise (a transaction may have many). So a transaction gets a category, and the categories
-- grow to say which side of the money flow they are on:
--
--  - categories go four levels deep (were two): trg_categories_levels, after a row gets a
--    parent, refuses one that would go under itself or a category under it, or put a category
--    deeper than four levels (check_violation, constraint categories_levels). As before it takes
--    the tenant's category tree lock first (0x43415447) and runs only in READ COMMITTED.
--  - categories.designation, on a top-level category only (categories_designation_top_check):
--    expense, income or other. Everything under it is its; the money flow draws income on the
--    left, expense on the right, and leaves other out (transfers, say). Nothing is built in: any
--    number of top-level categories may share one. A top-level category gets one from its budget
--    items here: income when every budget item in it (or under it) is an Income one, other when
--    every one is a Transfer, else expense.
--  - categories.goes_to_category_id: a category on the income side may name one on the expense
--    side its money goes to (interest that lands in a goal's account goes to that goal's saving):
--    every transaction in it is drawn on both sides. The service keeps it to an income category
--    naming an expense one.
--  - transaction_categories: the category a person, or a rule, gave a transaction (one at most,
--    the 1:1 the money flow needs). A transaction without one is in its budget item's category:
--    readers take COALESCE(tc.category_id, bi.category_id), so a budget item's category is never
--    copied anywhere. type 'manual' (a person's, or a one-way rule's: it stays) or 'auto' (a
--    two-way rule keeps it in step); tag_rule_id the rule that gave it. Kept apart from
--    transactions, as taggings are: writing it writes no transaction (and moves no figure of a
--    closed month: categories, like tags, describe).
--  - tag_rules.category_id: a rule gives a tag or a category (exactly one). A category rule
--    applies to transactions; the rules of a transaction are tried in the tenant's order and the
--    first that matches gives its category, a person's wins, and with none the budget item's
--    stands. Deleted with its category, as a tag rule is with its tag.
--  - the rules' triggers look again at what this makes reachable: a category moved with its
--    branch (every budget item below it), and what a category rule a delete turns off gave.

-- Four levels --------------------------------------------------------------------------------

DROP TRIGGER trg_categories_two_levels ON public.categories;
DROP FUNCTION public.check_category_two_levels();

CREATE FUNCTION public.check_category_levels() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    parent_depth integer;
    under_itself boolean;
    height integer;
BEGIN
    -- One change of the tree at a time in a tenant (CategoryService takes the lock first), and
    -- only where each statement sees what committed before it: under REPEATABLE READ two moves
    -- checked against one snapshot could make a cycle or go too deep.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'A category gets a parent only in a READ COMMITTED transaction'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'categories_levels', TABLE = 'categories';
    END IF;
    PERFORM pg_advisory_xact_lock(1128354887, NEW.tenant_id);

    -- The parent's depth (1: top level), and whether the row is among its ancestors.
    WITH RECURSIVE up AS (
        SELECT c.id, c.parent_id, 1 AS depth
          FROM public.categories c
         WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.parent_id
        UNION ALL
        SELECT c.id, c.parent_id, up.depth + 1
          FROM public.categories c
          JOIN up ON c.tenant_id = NEW.tenant_id AND c.id = up.parent_id
         WHERE up.depth < 16
    )
    SELECT max(up.depth), bool_or(up.id = NEW.id) INTO parent_depth, under_itself FROM up;
    IF under_itself THEN
        RAISE EXCEPTION 'A category can''t go under itself or a category under it'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'categories_levels', TABLE = 'categories';
    END IF;

    -- How many levels the row and the categories under it make (1: it has none).
    WITH RECURSIVE down AS (
        SELECT NEW.id AS id, 1 AS height
        UNION ALL
        SELECT c.id, down.height + 1
          FROM public.categories c
          JOIN down ON c.tenant_id = NEW.tenant_id AND c.parent_id = down.id
         WHERE down.height < 16
    )
    SELECT max(down.height) INTO height FROM down;
    IF parent_depth + height > 4 THEN
        RAISE EXCEPTION 'Categories go at most four levels deep'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'categories_levels', TABLE = 'categories';
    END IF;
    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.check_category_levels() IS 'Row trigger on categories, after a row gets a parent: not under itself or a category under it, and no category deeper than four levels. Serialized per tenant by an advisory lock.';

CREATE TRIGGER trg_categories_levels AFTER INSERT OR UPDATE OF parent_id ON public.categories
    FOR EACH ROW WHEN (NEW.parent_id IS NOT NULL) EXECUTE FUNCTION public.check_category_levels();

GRANT ALL ON FUNCTION public.check_category_levels() TO nuggets_app;

COMMENT ON COLUMN public.categories.parent_id IS 'The category this one is under; NULL for a top-level category. Four levels at most (trg_categories_levels).';

-- Designation and "goes to" ------------------------------------------------------------------

ALTER TABLE public.categories
    ADD COLUMN designation character varying(10),
    ADD COLUMN goes_to_category_id integer;

ALTER TABLE public.categories DISABLE TRIGGER USER;
UPDATE public.categories c
   SET designation = CASE
         WHEN items.n > 0 AND items.income = items.n THEN 'income'
         WHEN items.n > 0 AND items.transfer = items.n THEN 'other'
         ELSE 'expense' END
  FROM (SELECT top.id,
               count(bi.id) AS n,
               count(bi.id) FILTER (WHERE bi.expense_type = 'Income') AS income,
               count(bi.id) FILTER (WHERE bi.expense_type IN ('Transfer', 'Transfer: Payment')) AS transfer
          FROM public.categories top
          LEFT JOIN public.categories sub ON sub.tenant_id = top.tenant_id AND sub.parent_id = top.id
          LEFT JOIN public.budget_items bi
            ON bi.tenant_id = top.tenant_id AND (bi.category_id = top.id OR bi.category_id = sub.id)
         WHERE top.parent_id IS NULL
         GROUP BY top.id) items
 WHERE c.id = items.id;
ALTER TABLE public.categories ENABLE TRIGGER USER;

ALTER TABLE public.categories
    ADD CONSTRAINT categories_designation_check CHECK (((designation)::text = ANY (ARRAY['expense'::text, 'income'::text, 'other'::text]))),
    ADD CONSTRAINT categories_designation_top_check CHECK (((parent_id IS NULL) = (designation IS NOT NULL))),
    ADD CONSTRAINT categories_goes_to_not_own_check CHECK (((goes_to_category_id IS NULL) OR (goes_to_category_id <> id))),
    ADD CONSTRAINT categories_goes_to_category_id_fkey FOREIGN KEY (tenant_id, goes_to_category_id) REFERENCES public.categories(tenant_id, id) ON DELETE SET NULL (goes_to_category_id);

CREATE INDEX idx_categories_goes_to ON public.categories USING btree (tenant_id, goes_to_category_id) WHERE (goes_to_category_id IS NOT NULL);

-- A category written at the top level without a designation is an expense one; one put under
-- another loses its own (it shares its top-level category's). So a write that names no
-- designation (an older client, a seed) still makes a valid tree.
CREATE FUNCTION public.categories_fill_designation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    IF NEW.parent_id IS NULL THEN
        NEW.designation := COALESCE(NEW.designation, 'expense');
    ELSE
        NEW.designation := NULL;
    END IF;
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.categories_fill_designation() IS 'Row trigger on categories, before a write of its parent or designation: a top-level category without a designation is expense, one under another has none.';

CREATE TRIGGER trg_categories_fill_designation BEFORE INSERT OR UPDATE OF parent_id, designation ON public.categories
    FOR EACH ROW EXECUTE FUNCTION public.categories_fill_designation();

GRANT ALL ON FUNCTION public.categories_fill_designation() TO nuggets_app;

COMMENT ON COLUMN public.categories.designation IS 'A top-level category''s side of the money flow, which every category under it shares: expense (money out), income (money in) or other (left out). NULL below the top level.';
COMMENT ON COLUMN public.categories.goes_to_category_id IS 'An income category''s money goes to this expense category too: the money flow draws its transactions on both sides (interest a goal''s account earns, going to the goal''s saving).';

-- A transaction's category -------------------------------------------------------------------

CREATE TABLE public.transaction_categories (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    transaction_id integer NOT NULL,
    category_id integer NOT NULL,
    type character varying(10) DEFAULT 'manual'::character varying NOT NULL,
    tag_rule_id integer,
    user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT transaction_categories_uuid_key UNIQUE (uuid),
    CONSTRAINT transaction_categories_transaction_key UNIQUE (tenant_id, transaction_id),
    CONSTRAINT transaction_categories_type_check CHECK (((type)::text = ANY (ARRAY['manual'::text, 'auto'::text]))),
    CONSTRAINT transaction_categories_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT transaction_categories_transaction_id_fkey FOREIGN KEY (tenant_id, transaction_id) REFERENCES public.transactions(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT transaction_categories_category_id_fkey FOREIGN KEY (tenant_id, category_id) REFERENCES public.categories(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT transaction_categories_tag_rule_id_fkey FOREIGN KEY (tenant_id, tag_rule_id) REFERENCES public.tag_rules(tenant_id, id) ON DELETE SET NULL (tag_rule_id),
    CONSTRAINT transaction_categories_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_transaction_categories_category ON public.transaction_categories USING btree (tenant_id, category_id);
CREATE INDEX idx_transaction_categories_rule ON public.transaction_categories USING btree (tenant_id, tag_rule_id) WHERE (tag_rule_id IS NOT NULL);
CREATE INDEX idx_transaction_categories_user_id ON public.transaction_categories USING btree (user_id);

COMMENT ON TABLE public.transaction_categories IS 'The category a person or a rule gave a transaction (at most one). Without a row the transaction is in its budget item''s category: COALESCE(tc.category_id, bi.category_id).';
COMMENT ON COLUMN public.transaction_categories.type IS 'manual (a person, or a one-way rule, gave it: it stays until a person changes it) or auto (a two-way rule keeps it: it goes when no rule gives it, and the budget item''s category stands)';
COMMENT ON COLUMN public.transaction_categories.tag_rule_id IS 'The rule that gave the category (null for a person''s)';
COMMENT ON COLUMN public.transaction_categories.user_id IS 'Audit: the user who set the category';

ALTER TABLE public.transaction_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transaction_categories FORCE ROW LEVEL SECURITY;
CREATE POLICY transaction_categories_tenant_isolation ON public.transaction_categories
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.transaction_categories TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.transaction_categories_id_seq TO nuggets_app;
CREATE TRIGGER update_transaction_categories_updated_at BEFORE UPDATE ON public.transaction_categories
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Rules that give a category -----------------------------------------------------------------

ALTER TABLE public.tag_rules ALTER COLUMN tag_id DROP NOT NULL;
ALTER TABLE public.tag_rules
    ADD COLUMN category_id integer,
    ADD CONSTRAINT tag_rules_one_target_check CHECK ((num_nonnulls(tag_id, category_id) = 1)),
    ADD CONSTRAINT tag_rules_category_transactions_check CHECK (((category_id IS NULL) OR ((applies_to)::text = 'transactions'::text))),
    ADD CONSTRAINT tag_rules_category_id_fkey FOREIGN KEY (tenant_id, category_id) REFERENCES public.categories(tenant_id, id) ON DELETE CASCADE;

CREATE INDEX idx_tag_rules_category ON public.tag_rules USING btree (tenant_id, category_id) WHERE (category_id IS NOT NULL);

COMMENT ON TABLE public.tag_rules IS 'Rules that give a tag (tag_id) to transactions (and, for budget_items rules, to budget items), or a category (category_id) to transactions. Two-way rules keep what they give in step with the conditions; one-way rules only give it.';
COMMENT ON COLUMN public.tag_rules.category_id IS 'The category the rule gives a transaction, for a category rule (tag_id is null): the first matching category rule by sort_order gives it.';

-- What the rules look at again --------------------------------------------------------------

-- A category moves with its whole branch now, so the budget items of every category below it
-- change their path too: the rules look at all of them again (a condition on a category counts
-- the categories under it).
CREATE OR REPLACE FUNCTION public.tag_rule_queue_category_moved() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    PERFORM pg_advisory_xact_lock_shared(1413960268, NEW.tenant_id);
    WITH RECURSIVE branch AS (
        SELECT NEW.id AS id
        UNION
        SELECT c.id
          FROM public.categories c
          JOIN branch ON c.tenant_id = NEW.tenant_id AND c.parent_id = branch.id
    )
    INSERT INTO public.tag_rule_queue (tenant_id, taggable_type, taggable_id)
    SELECT bi.tenant_id, 'budget_item', bi.id
      FROM public.budget_items bi
     WHERE bi.tenant_id = NEW.tenant_id
       AND bi.category_id IN (SELECT branch.id FROM branch)
       AND EXISTS (SELECT 1 FROM public.tag_rules r WHERE r.tenant_id = NEW.tenant_id AND r.is_active)
    ON CONFLICT ON CONSTRAINT tag_rule_queue_key DO NOTHING;
    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.tag_rule_queue_category_moved() IS 'Row trigger on categories, after one moves under another parent: notes the budget items of it and of every category below it in tag_rule_queue (a condition on a category counts the categories under it).';

-- A rule a delete turns off gives nothing more: the transactions it gave a category (two-way)
-- are looked at again, as the things it tagged are.
CREATE OR REPLACE FUNCTION public.tag_rules_named_row_deleted() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
    column_name text := TG_ARGV[0];
    problem_code text := TG_ARGV[1];
    rule_ids integer[];
    give_up timestamptz := clock_timestamp() + interval '10 seconds';
BEGIN
    EXECUTE format('SELECT array_agg(DISTINCT ref.tag_rule_id) FROM public.tag_rule_references ref'
                   ' WHERE ref.tenant_id = $1 AND ref.%I = $2', column_name)
       INTO rule_ids
      USING OLD.tenant_id, OLD.id;
    IF rule_ids IS NULL THEN
        RETURN OLD;
    END IF;
    -- A change of the rules: the tag rule lock, whole ('TGRL', 0x5447524c, as lockTagRules takes
    -- it): tried, not waited for in the queue, where it would hold up the tenant's writes behind
    -- it; refused as a lock not got (55P03, answered 409) after 10 seconds.
    WHILE NOT pg_try_advisory_xact_lock(1413960268, OLD.tenant_id) LOOP
        IF clock_timestamp() > give_up THEN
            RAISE EXCEPTION 'the tag rules naming this row could not be turned off: they were being changed'
                USING ERRCODE = 'lock_not_available';
        END IF;
        PERFORM pg_sleep(0.05);
    END LOOP;
    UPDATE public.tag_rules r
       SET is_active = false, problem = problem_code
     WHERE r.tenant_id = OLD.tenant_id AND r.id = ANY (rule_ids) AND r.is_active;
    INSERT INTO public.tag_rule_queue (tenant_id, taggable_type, taggable_id)
    SELECT DISTINCT tg.tenant_id, tg.taggable_type, tg.taggable_id
      FROM public.taggings tg
     WHERE tg.tenant_id = OLD.tenant_id AND tg.tag_rule_id = ANY (rule_ids) AND tg.type = 'auto'
    ON CONFLICT ON CONSTRAINT tag_rule_queue_key DO NOTHING;
    INSERT INTO public.tag_rule_queue (tenant_id, taggable_type, taggable_id)
    SELECT tc.tenant_id, 'transaction', tc.transaction_id
      FROM public.transaction_categories tc
     WHERE tc.tenant_id = OLD.tenant_id AND tc.tag_rule_id = ANY (rule_ids) AND tc.type = 'auto'
    ON CONFLICT ON CONSTRAINT tag_rule_queue_key DO NOTHING;
    RETURN OLD;
END;
$_$;

COMMENT ON FUNCTION public.tag_rules_named_row_deleted() IS 'Row trigger before a delete of an account, merchant, budget item or category: turns off the tag rules that name it (problem TG_ARGV[1]) and notes what they tagged, and the transactions they gave a category, in tag_rule_queue. A merge points the rules at the row it keeps first, so they are left on.';

-- === DOWN ===

-- The rules' triggers as they were: what a category rule gave isn't there any more.
CREATE OR REPLACE FUNCTION public.tag_rules_named_row_deleted() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
    column_name text := TG_ARGV[0];
    problem_code text := TG_ARGV[1];
    rule_ids integer[];
    give_up timestamptz := clock_timestamp() + interval '10 seconds';
BEGIN
    EXECUTE format('SELECT array_agg(DISTINCT ref.tag_rule_id) FROM public.tag_rule_references ref'
                   ' WHERE ref.tenant_id = $1 AND ref.%I = $2', column_name)
       INTO rule_ids
      USING OLD.tenant_id, OLD.id;
    IF rule_ids IS NULL THEN
        RETURN OLD;
    END IF;
    -- A change of the rules: the tag rule lock, whole ('TGRL', 0x5447524c, as lockTagRules takes
    -- it): tried, not waited for in the queue, where it would hold up the tenant's writes behind
    -- it; refused as a lock not got (55P03, answered 409) after 10 seconds.
    WHILE NOT pg_try_advisory_xact_lock(1413960268, OLD.tenant_id) LOOP
        IF clock_timestamp() > give_up THEN
            RAISE EXCEPTION 'the tag rules naming this row could not be turned off: they were being changed'
                USING ERRCODE = 'lock_not_available';
        END IF;
        PERFORM pg_sleep(0.05);
    END LOOP;
    UPDATE public.tag_rules r
       SET is_active = false, problem = problem_code
     WHERE r.tenant_id = OLD.tenant_id AND r.id = ANY (rule_ids) AND r.is_active;
    INSERT INTO public.tag_rule_queue (tenant_id, taggable_type, taggable_id)
    SELECT DISTINCT tg.tenant_id, tg.taggable_type, tg.taggable_id
      FROM public.taggings tg
     WHERE tg.tenant_id = OLD.tenant_id AND tg.tag_rule_id = ANY (rule_ids) AND tg.type = 'auto'
    ON CONFLICT ON CONSTRAINT tag_rule_queue_key DO NOTHING;
    RETURN OLD;
END;
$_$;

COMMENT ON FUNCTION public.tag_rules_named_row_deleted() IS 'Row trigger before a delete of an account, merchant, budget item or category: turns off the tag rules that name it (problem TG_ARGV[1]) and notes what they tagged in tag_rule_queue. A merge points the rules at the row it keeps first, so they are left on.';

CREATE OR REPLACE FUNCTION public.tag_rule_queue_category_moved() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    PERFORM pg_advisory_xact_lock_shared(1413960268, NEW.tenant_id);
    INSERT INTO public.tag_rule_queue (tenant_id, taggable_type, taggable_id)
    SELECT bi.tenant_id, 'budget_item', bi.id
      FROM public.budget_items bi
     WHERE bi.tenant_id = NEW.tenant_id
       AND bi.category_id = NEW.id
       AND EXISTS (SELECT 1 FROM public.tag_rules r WHERE r.tenant_id = NEW.tenant_id AND r.is_active)
    ON CONFLICT ON CONSTRAINT tag_rule_queue_key DO NOTHING;
    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.tag_rule_queue_category_moved() IS 'Row trigger on categories, after one moves under another parent: notes its budget items in tag_rule_queue (a rule on a top-level category counts its subcategories).';

ALTER TABLE public.tag_rules DROP CONSTRAINT tag_rules_category_id_fkey;
DROP INDEX public.idx_tag_rules_category;
DELETE FROM public.tag_rules WHERE category_id IS NOT NULL;
ALTER TABLE public.tag_rules
    DROP CONSTRAINT tag_rules_category_transactions_check,
    DROP CONSTRAINT tag_rules_one_target_check,
    DROP COLUMN category_id;
ALTER TABLE public.tag_rules ALTER COLUMN tag_id SET NOT NULL;
COMMENT ON TABLE public.tag_rules IS 'Tag rules: conditions that give a tag to transactions (and, for budget_items rules, to budget items). Two-way rules keep their tag in step with the conditions; one-way rules only add it.';

DROP TABLE public.transaction_categories;

DROP TRIGGER trg_categories_fill_designation ON public.categories;
DROP FUNCTION public.categories_fill_designation();
DROP INDEX public.idx_categories_goes_to;
ALTER TABLE public.categories
    DROP CONSTRAINT categories_goes_to_category_id_fkey,
    DROP CONSTRAINT categories_goes_to_not_own_check,
    DROP CONSTRAINT categories_designation_top_check,
    DROP CONSTRAINT categories_designation_check,
    DROP COLUMN goes_to_category_id,
    DROP COLUMN designation;

-- Back to two levels: a category below the second level goes under its top-level category's
-- subcategory chain's second level (its ancestor at level 2), so the tree fits. Two categories
-- that end up under one parent with the same name stop the rollback (23505 on
-- uq_categories_tenant_parent_name_key), which rolls back whole: rename one, then roll back again.
ALTER TABLE public.categories DISABLE TRIGGER USER;
WITH RECURSIVE tree AS (
    SELECT c.id, c.parent_id, 1 AS depth, NULL::integer AS second
      FROM public.categories c WHERE c.parent_id IS NULL
    UNION ALL
    SELECT c.id, c.parent_id, tree.depth + 1, CASE WHEN tree.depth = 1 THEN c.id ELSE tree.second END
      FROM public.categories c JOIN tree ON c.parent_id = tree.id
)
UPDATE public.categories c
   SET parent_id = (SELECT p.parent_id FROM public.categories p WHERE p.id = tree.second)
  FROM tree
 WHERE c.id = tree.id AND tree.depth > 2;
ALTER TABLE public.categories ENABLE TRIGGER USER;

DROP TRIGGER trg_categories_levels ON public.categories;
DROP FUNCTION public.check_category_levels();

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


COMMENT ON COLUMN public.categories.parent_id IS 'The top-level category this subcategory is under; NULL for a top-level category. Two levels only (trg_categories_two_levels).';
