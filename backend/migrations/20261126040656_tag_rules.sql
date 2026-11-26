-- Migration: tag rules, one engine for every automatic tag
-- Created: 2026-11-26T04:06:56.000Z
--
-- Three systems tagged things on their own: a merchant's auto tag and a budget item's auto tag,
-- copied onto transactions by triggers (the merchant's won), and a budget item's tags in the
-- report roots, which only the Sankey read. They become one: tag rules (services/tagRules).
--
--  - tag_rules: a name, one tag, what it applies to, a mode, a tree of conditions (jsonb, ids of
--    the accounts, merchants, budget items and categories it names; @nuggets/shared tagRules.ts
--    has its shape), a place in the ledger's order, on or off, and a problem when something it
--    named was deleted.
--      applies_to 'transactions': any condition; tags transactions.
--      applies_to 'budget_items': conditions on budget items and categories only; tags the
--        budget items (their planned amounts) and every transaction filed under them.
--      mode 'two_way': the tag follows the rule (taggings.type 'auto': removed when no rule adds
--        it any more). 'one_way': adds only (type 'manual', as a person's tag).
--    Inside a report root a thing has at most one tag, the first matching rule's by sort_order,
--    and a manual one wins over the rules; outside report roots every matching rule adds its tag.
--  - tag_rule_references: what each rule names, as foreign keys, so a merge can point the rules
--    at the row it keeps and a delete can turn the rules off (tag_rules_named_row_deleted): a
--    rule is never loosened by a row it named going away.
--  - tag_exclusions: a tag a person took off something, which no rule puts back.
--  - tag_rule_queue: the transactions and budget items written in the current database
--    transaction whose tags the rules must look at again. Triggers note them; withTenant settles
--    them just before COMMIT, in the same transaction, so no write path has to call the engine
--    and every reader sees tags that agree with the rules. Only in a ledger with a rule on. The
--    triggers (and the settle) take the ledger's tag rule lock shared (class 0x5447524c 'TGRL')
--    and every change of the rules takes it whole: a write made while a rule is turned on waits
--    for it and is noted, and a change's run over the ledger sees the writes before it.
--  - Tags the rules write don't move tags.last_used_at, a person's use of a tag: it took a row
--    lock on the tag for every write a rule tagged, which made every write of the ledger that
--    gave one popular tag wait for the others.
--  - taggings.tag_rule_id: the rule that added a tag (set null if the rule goes).
--  - idx_taggings_one_tag_per_report_namespace now holds for transactions too, as it did for
--    budget items: the Sankey counts each transaction under one branch of a root.
--
-- The conversion, in the ledger's new order: the report tags first (each tag of a report root
-- that budget items carry becomes a budget_items rule "budget item is one of" them), then each
-- merchant's auto tag (a transactions rule "merchant is"), then each budget item's (a
-- budget_items rule "budget item is"). Then the tags those rules give are written as the engine
-- would: every auto tag of a transaction is worked out again, and the report tags of the budget
-- items are the rules' now. Outside the report roots a transaction now carries both its
-- merchant's and its budget item's tag, where the merchant's won before. A transaction with more
-- than one tag of a report root by hand keeps the newest. The Sankey's 'effective' measure goes:
-- the namespaces using it count 'actual'.
--
-- Two columns go (merchants and budget_items transaction_auto_tag_id), with the auto-tag
-- triggers and apply_transaction_auto_tags. New tables are empty but for the conversion's rows.

-- Tables -------------------------------------------------------------------------------------

CREATE TABLE public.tag_rules (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    name character varying(100) NOT NULL,
    tag_id integer NOT NULL,
    applies_to character varying(20) DEFAULT 'transactions'::character varying NOT NULL,
    mode character varying(10) DEFAULT 'two_way'::character varying NOT NULL,
    conditions jsonb NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    problem character varying(40),
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT tag_rules_uuid_key UNIQUE (uuid),
    CONSTRAINT tag_rules_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT tag_rules_applies_to_check CHECK (((applies_to)::text = ANY (ARRAY['transactions'::text, 'budget_items'::text]))),
    CONSTRAINT tag_rules_mode_check CHECK (((mode)::text = ANY (ARRAY['two_way'::text, 'one_way'::text]))),
    CONSTRAINT tag_rules_problem_check CHECK (((problem)::text = ANY (ARRAY['account_deleted'::text, 'merchant_deleted'::text, 'budget_item_deleted'::text, 'category_deleted'::text]))),
    CONSTRAINT tag_rules_name_check CHECK ((length(btrim((name)::text)) > 0)),
    CONSTRAINT tag_rules_conditions_check CHECK ((jsonb_typeof(conditions) = 'object'::text)),
    CONSTRAINT tag_rules_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT tag_rules_tag_id_fkey FOREIGN KEY (tenant_id, tag_id) REFERENCES public.tags(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT tag_rules_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT tag_rules_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_tag_rules_tag ON public.tag_rules USING btree (tenant_id, tag_id);
CREATE INDEX idx_tag_rules_created_by_user_id ON public.tag_rules USING btree (created_by_user_id);
CREATE INDEX idx_tag_rules_updated_by_user_id ON public.tag_rules USING btree (updated_by_user_id);

COMMENT ON TABLE public.tag_rules IS 'Tag rules: conditions that give a tag to transactions (and, for budget_items rules, to budget items). Two-way rules keep their tag in step with the conditions; one-way rules only add it.';
COMMENT ON COLUMN public.tag_rules.conditions IS 'The condition tree: {match: all|any, conditions: [...]}, each leaf a field (account, merchant, budget_item, category, amount, description) with the ids or values it compares; see @nuggets/shared tagRules.ts.';
COMMENT ON COLUMN public.tag_rules.sort_order IS 'The tenant''s order of its rules (then id): inside a report root the first matching rule gives the tag.';
COMMENT ON COLUMN public.tag_rules.problem IS 'Why the rule was turned off on its own: something it named was deleted (account_deleted, merchant_deleted, budget_item_deleted, category_deleted). Cleared when the rule is saved again.';

ALTER TABLE public.tag_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tag_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY tag_rules_tenant_isolation ON public.tag_rules
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tag_rules TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.tag_rules_id_seq TO nuggets_app;
CREATE TRIGGER update_tag_rules_updated_at BEFORE UPDATE ON public.tag_rules
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.tag_rule_references (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    tag_rule_id integer NOT NULL,
    account_id integer,
    merchant_id integer,
    budget_item_id integer,
    category_id integer,
    CONSTRAINT tag_rule_references_uuid_key UNIQUE (uuid),
    CONSTRAINT tag_rule_references_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT tag_rule_references_one_check CHECK ((num_nonnulls(account_id, merchant_id, budget_item_id, category_id) = 1)),
    CONSTRAINT tag_rule_references_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT tag_rule_references_tag_rule_id_fkey FOREIGN KEY (tenant_id, tag_rule_id) REFERENCES public.tag_rules(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT tag_rule_references_account_id_fkey FOREIGN KEY (tenant_id, account_id) REFERENCES public.accounts(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT tag_rule_references_merchant_id_fkey FOREIGN KEY (tenant_id, merchant_id) REFERENCES public.merchants(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT tag_rule_references_budget_item_id_fkey FOREIGN KEY (tenant_id, budget_item_id) REFERENCES public.budget_items(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT tag_rule_references_category_id_fkey FOREIGN KEY (tenant_id, category_id) REFERENCES public.categories(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_tag_rule_references_rule ON public.tag_rule_references USING btree (tenant_id, tag_rule_id);
CREATE INDEX idx_tag_rule_references_account ON public.tag_rule_references USING btree (tenant_id, account_id) WHERE (account_id IS NOT NULL);
CREATE INDEX idx_tag_rule_references_merchant ON public.tag_rule_references USING btree (tenant_id, merchant_id) WHERE (merchant_id IS NOT NULL);
CREATE INDEX idx_tag_rule_references_budget_item ON public.tag_rule_references USING btree (tenant_id, budget_item_id) WHERE (budget_item_id IS NOT NULL);
CREATE INDEX idx_tag_rule_references_category ON public.tag_rule_references USING btree (tenant_id, category_id) WHERE (category_id IS NOT NULL);

COMMENT ON TABLE public.tag_rule_references IS 'What each tag rule names (one row per account, merchant, budget item or category in its conditions), written with the rule: the rules a merge must repoint, and the rules a delete turns off.';

ALTER TABLE public.tag_rule_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tag_rule_references FORCE ROW LEVEL SECURITY;
CREATE POLICY tag_rule_references_tenant_isolation ON public.tag_rule_references
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tag_rule_references TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.tag_rule_references_id_seq TO nuggets_app;

-- A merchant a person names in a rule is a person's (as a merchant matching rule makes it).
CREATE TRIGGER tag_rule_references_clear_created_by_import
    AFTER INSERT OR UPDATE OF merchant_id ON public.tag_rule_references
    FOR EACH ROW WHEN (NEW.merchant_id IS NOT NULL)
    EXECUTE FUNCTION public.merchants_referenced_clear_created_by_import('merchant_id');

CREATE TABLE public.tag_exclusions (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    tag_id integer NOT NULL,
    taggable_type character varying(50) NOT NULL,
    taggable_id integer NOT NULL,
    user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT tag_exclusions_uuid_key UNIQUE (uuid),
    CONSTRAINT tag_exclusions_key UNIQUE (tenant_id, taggable_type, taggable_id, tag_id),
    CONSTRAINT tag_exclusions_taggable_type_check CHECK (((taggable_type)::text = ANY (ARRAY['transaction'::text, 'budget_item'::text]))),
    CONSTRAINT tag_exclusions_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT tag_exclusions_tag_id_fkey FOREIGN KEY (tenant_id, tag_id) REFERENCES public.tags(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT tag_exclusions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_tag_exclusions_tag ON public.tag_exclusions USING btree (tenant_id, tag_id);
CREATE INDEX idx_tag_exclusions_user_id ON public.tag_exclusions USING btree (user_id);

COMMENT ON TABLE public.tag_exclusions IS 'A tag a person took off a transaction or budget item: no tag rule puts it back. Deleted when the person adds the tag again, or with the thing (delete_polymorphic_references).';
COMMENT ON COLUMN public.tag_exclusions.user_id IS 'Audit: the user who took the tag off';

ALTER TABLE public.tag_exclusions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tag_exclusions FORCE ROW LEVEL SECURITY;
CREATE POLICY tag_exclusions_tenant_isolation ON public.tag_exclusions
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tag_exclusions TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.tag_exclusions_id_seq TO nuggets_app;

CREATE TABLE public.tag_rule_queue (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    taggable_type character varying(50) NOT NULL,
    taggable_id integer NOT NULL,
    CONSTRAINT tag_rule_queue_uuid_key UNIQUE (uuid),
    CONSTRAINT tag_rule_queue_key UNIQUE (tenant_id, taggable_type, taggable_id),
    CONSTRAINT tag_rule_queue_taggable_type_check CHECK (((taggable_type)::text = ANY (ARRAY['transaction'::text, 'budget_item'::text]))),
    -- A note for the rules means nothing without its tenant: it goes with it.
    CONSTRAINT tag_rule_queue_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE
);

COMMENT ON TABLE public.tag_rule_queue IS 'The transactions and budget items written in the current transaction whose tags the rules must look at again (a budget item: it and its transactions). Noted by triggers, settled by the server before COMMIT (withTenant), so empty between transactions; a row committed by a write outside the server (the owner''s) is settled by the next of the tenant''s transactions.';

ALTER TABLE public.tag_rule_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tag_rule_queue FORCE ROW LEVEL SECURITY;
CREATE POLICY tag_rule_queue_tenant_isolation ON public.tag_rule_queue
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tag_rule_queue TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.tag_rule_queue_id_seq TO nuggets_app;

ALTER TABLE public.taggings ADD COLUMN tag_rule_id integer;
ALTER TABLE public.taggings
    ADD CONSTRAINT taggings_tag_rule_id_fkey FOREIGN KEY (tenant_id, tag_rule_id) REFERENCES public.tag_rules(tenant_id, id) ON DELETE SET NULL (tag_rule_id);
CREATE INDEX idx_taggings_tag_rule ON public.taggings USING btree (tenant_id, tag_rule_id) WHERE (tag_rule_id IS NOT NULL);

COMMENT ON COLUMN public.taggings.tag_rule_id IS 'The tag rule that added the tag (null for a person''s)';
COMMENT ON COLUMN public.taggings.type IS 'manual (a person, or a one-way tag rule, added it: it stays until a person takes it off) or auto (a two-way tag rule keeps it: it comes off when no rule adds it)';

-- Polymorphic references: a thing's tag exclusions go with it, as its taggings do.
CREATE OR REPLACE FUNCTION public.delete_polymorphic_references() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    DELETE FROM public.taggings tg
     USING deleted_rows d
     WHERE tg.taggable_type = TG_ARGV[0] AND tg.taggable_id = d.id AND tg.tenant_id = d.tenant_id;
    DELETE FROM public.tag_exclusions te
     USING deleted_rows d
     WHERE te.taggable_type = TG_ARGV[0] AND te.taggable_id = d.id AND te.tenant_id = d.tenant_id;
    DELETE FROM public.annotations an
     USING deleted_rows d
     WHERE an.subject_type = TG_ARGV[0] AND an.subject_id = d.id AND an.tenant_id = d.tenant_id;
    RETURN NULL;
END;
$$;

-- Noting what the rules must look at again -------------------------------------------------

CREATE FUNCTION public.tag_rule_queue_transactions() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    -- The tag rule lock, shared, for the rows' tenant (all of them for the owner's writes), to the
    -- end of the transaction: a change of the rules under way (it takes the lock whole) is waited
    -- for and then seen below, and one that starts now waits for this transaction's commit, so
    -- its run over the tenant sees these rows.
    PERFORM pg_advisory_xact_lock_shared(1413960268, t.tenant_id)
       FROM (SELECT DISTINCT n.tenant_id FROM new_rows n ORDER BY 1) t;
    -- Every row inserted; of an update, those whose account, merchant, budget item, amount,
    -- description or split changed. Only in a tenant with a rule on: with none, no rule gives or
    -- takes a tag (and one turned on runs every rule, after this transaction).
    IF TG_OP = 'INSERT' THEN
        INSERT INTO public.tag_rule_queue (tenant_id, taggable_type, taggable_id)
        SELECT n.tenant_id, 'transaction', n.id
          FROM new_rows n
         WHERE n.tenant_id IN (SELECT r.tenant_id FROM public.tag_rules r WHERE r.is_active)
        ON CONFLICT ON CONSTRAINT tag_rule_queue_key DO NOTHING;
    ELSE
        INSERT INTO public.tag_rule_queue (tenant_id, taggable_type, taggable_id)
        SELECT c.tenant_id, 'transaction', c.id
          FROM (SELECT n.tenant_id, n.id, n.account_id, n.merchant_id, n.budget_item_id, n.amount,
                       n.description, n.import_description, n.is_split_parent
                  FROM new_rows n
                EXCEPT
                SELECT o.tenant_id, o.id, o.account_id, o.merchant_id, o.budget_item_id, o.amount,
                       o.description, o.import_description, o.is_split_parent
                  FROM old_rows o) c
         WHERE c.tenant_id IN (SELECT r.tenant_id FROM public.tag_rules r WHERE r.is_active)
        ON CONFLICT ON CONSTRAINT tag_rule_queue_key DO NOTHING;
    END IF;
    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.tag_rule_queue_transactions() IS 'Statement trigger on transactions: notes in tag_rule_queue each row inserted, and each updated whose account, merchant, budget item, amount, description or split changed, in a tenant with a tag rule on; it takes the tag rule lock shared first.';

CREATE TRIGGER trg_transactions_tag_rule_queue_insert
    AFTER INSERT ON public.transactions
    REFERENCING NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION public.tag_rule_queue_transactions();

CREATE TRIGGER trg_transactions_tag_rule_queue_update
    AFTER UPDATE ON public.transactions
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION public.tag_rule_queue_transactions();

CREATE FUNCTION public.tag_rule_queue_budget_items() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    -- The tag rule lock, shared, for the rows' tenant (all of them for the owner's writes), to the
    -- end of the transaction: a change of the rules under way (it takes the lock whole) is waited
    -- for and then seen below, and one that starts now waits for this transaction's commit, so
    -- its run over the tenant sees these rows.
    PERFORM pg_advisory_xact_lock_shared(1413960268, t.tenant_id)
       FROM (SELECT DISTINCT n.tenant_id FROM new_rows n ORDER BY 1) t;
    IF TG_OP = 'INSERT' THEN
        INSERT INTO public.tag_rule_queue (tenant_id, taggable_type, taggable_id)
        SELECT n.tenant_id, 'budget_item', n.id
          FROM new_rows n
         WHERE n.tenant_id IN (SELECT r.tenant_id FROM public.tag_rules r WHERE r.is_active)
        ON CONFLICT ON CONSTRAINT tag_rule_queue_key DO NOTHING;
    ELSE
        INSERT INTO public.tag_rule_queue (tenant_id, taggable_type, taggable_id)
        SELECT c.tenant_id, 'budget_item', c.id
          FROM (SELECT n.tenant_id, n.id, n.category_id FROM new_rows n
                EXCEPT
                SELECT o.tenant_id, o.id, o.category_id FROM old_rows o) c
         WHERE c.tenant_id IN (SELECT r.tenant_id FROM public.tag_rules r WHERE r.is_active)
        ON CONFLICT ON CONSTRAINT tag_rule_queue_key DO NOTHING;
    END IF;
    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.tag_rule_queue_budget_items() IS 'Statement trigger on budget_items: notes in tag_rule_queue each item inserted, and each updated whose category changed, in a tenant with a tag rule on (an item noted is looked at with its transactions); it takes the tag rule lock shared first.';

CREATE TRIGGER trg_budget_items_tag_rule_queue_insert
    AFTER INSERT ON public.budget_items
    REFERENCING NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION public.tag_rule_queue_budget_items();

CREATE TRIGGER trg_budget_items_tag_rule_queue_update
    AFTER UPDATE ON public.budget_items
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION public.tag_rule_queue_budget_items();

CREATE FUNCTION public.tag_rule_queue_category_moved() RETURNS trigger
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

CREATE TRIGGER trg_categories_tag_rule_queue
    AFTER UPDATE OF parent_id ON public.categories
    FOR EACH ROW WHEN ((OLD.parent_id IS DISTINCT FROM NEW.parent_id))
    EXECUTE FUNCTION public.tag_rule_queue_category_moved();

-- A row a rule names is deleted: the rule is turned off, never loosened, and what it tagged is
-- looked at again (its two-way tags come off, as a rule turned off by a person does). The
-- references go by their foreign keys' cascade, after this.
CREATE FUNCTION public.tag_rules_named_row_deleted() RETURNS trigger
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

CREATE TRIGGER trg_accounts_tag_rules_named
    BEFORE DELETE ON public.accounts
    FOR EACH ROW EXECUTE FUNCTION public.tag_rules_named_row_deleted('account_id', 'account_deleted');
CREATE TRIGGER trg_merchants_tag_rules_named
    BEFORE DELETE ON public.merchants
    FOR EACH ROW EXECUTE FUNCTION public.tag_rules_named_row_deleted('merchant_id', 'merchant_deleted');
CREATE TRIGGER trg_budget_items_tag_rules_named
    BEFORE DELETE ON public.budget_items
    FOR EACH ROW EXECUTE FUNCTION public.tag_rules_named_row_deleted('budget_item_id', 'budget_item_deleted');
CREATE TRIGGER trg_categories_tag_rules_named
    BEFORE DELETE ON public.categories
    FOR EACH ROW EXECUTE FUNCTION public.tag_rules_named_row_deleted('category_id', 'category_deleted');

GRANT ALL ON FUNCTION public.tag_rule_queue_transactions() TO nuggets_app;
GRANT ALL ON FUNCTION public.tag_rule_queue_budget_items() TO nuggets_app;
GRANT ALL ON FUNCTION public.tag_rule_queue_category_moved() TO nuggets_app;
GRANT ALL ON FUNCTION public.tag_rules_named_row_deleted() TO nuggets_app;

CREATE OR REPLACE FUNCTION public.update_tag_last_used() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A person's tags only (manual, put on by no rule): a rule's tag is no use of it, and moving
  -- it locked the tag's row for every write a rule tagged.
  UPDATE public.tags
     SET last_used_at = GREATEST(public.tags.last_used_at, used.at)
    FROM (SELECT i.tag_id, MAX(COALESCE(i.created_at, CURRENT_TIMESTAMP)) AS at
            FROM inserted_taggings i
           WHERE i.taggable_type = 'transaction' AND i.tag_id IS NOT NULL
             AND i.type = 'manual' AND i.tag_rule_id IS NULL
           GROUP BY i.tag_id) used
   WHERE public.tags.id = used.tag_id
     AND (public.tags.last_used_at IS NULL OR public.tags.last_used_at < used.at);
  RETURN NULL;
END;
$$;

-- The conversion --------------------------------------------------------------------------

CREATE TEMP TABLE converted_tag_rules (
    rule_id integer NOT NULL,
    tenant_id integer NOT NULL,
    tag_id integer NOT NULL,
    root_id integer,
    sort_order integer NOT NULL,
    source text NOT NULL,
    merchant_id integer,
    item_ids integer[]
) ON COMMIT DROP;

WITH sources AS (
    -- Each tag of a report root that budget items carry, with the items.
    SELECT tg.tenant_id, tg.tag_id, 'report'::text AS source, NULL::integer AS merchant_id,
           array_agg(tg.taggable_id ORDER BY tg.taggable_id) AS item_ids,
           min((t.name)::text) AS name, min((rt.name)::text) AS key1
      FROM public.taggings tg
      JOIN public.tags t ON t.tenant_id = tg.tenant_id AND t.id = tg.tag_id
      JOIN public.tags rt ON rt.tenant_id = tg.tenant_id AND rt.id = tg.report_root_id
     WHERE tg.taggable_type = 'budget_item' AND tg.report_root_id IS NOT NULL
       -- A budget item tagged with a report root itself keeps it by hand: a rule gives a tag under one.
       AND tg.tag_id <> tg.report_root_id
     GROUP BY tg.tenant_id, tg.tag_id
    UNION ALL
    SELECT m.tenant_id, m.transaction_auto_tag_id, 'merchant', m.id, NULL, (m.name)::text, (m.name)::text
      FROM public.merchants m
     WHERE m.transaction_auto_tag_id IS NOT NULL
       -- An auto tag that is a report root itself gives no rule (a rule gives a tag under one):
       -- the tags it gave stay, by hand.
       AND NOT EXISTS (SELECT 1 FROM public.tags rt WHERE rt.id = m.transaction_auto_tag_id AND rt.is_report_root)
    UNION ALL
    SELECT bi.tenant_id, bi.transaction_auto_tag_id, 'item', NULL, ARRAY[bi.id], (bi.name)::text, (bi.name)::text
      FROM public.budget_items bi
     WHERE bi.transaction_auto_tag_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.tags rt WHERE rt.id = bi.transaction_auto_tag_id AND rt.is_report_root)
), ordered AS (
    SELECT s.*,
           (row_number() OVER (PARTITION BY s.tenant_id
                               ORDER BY CASE s.source WHEN 'report' THEN 0 WHEN 'merchant' THEN 1 ELSE 2 END,
                                        s.key1, s.name, s.tag_id, s.merchant_id, s.item_ids))::integer AS n
      FROM sources s
), inserted AS (
    INSERT INTO public.tag_rules (tenant_id, name, tag_id, applies_to, mode, conditions, sort_order)
    SELECT o.tenant_id,
           left(COALESCE(NULLIF(btrim(o.name), ''), 'Converted rule'), 100),
           o.tag_id,
           CASE WHEN o.source = 'merchant' THEN 'transactions' ELSE 'budget_items' END,
           'two_way',
           jsonb_build_object('match', 'all', 'conditions', jsonb_build_array(
               CASE WHEN o.source = 'merchant'
                    THEN jsonb_build_object('field', 'merchant', 'ids', jsonb_build_array(o.merchant_id))
                    ELSE jsonb_build_object('field', 'budget_item', 'ids', to_jsonb(o.item_ids)) END)),
           o.n
      FROM ordered o
    RETURNING id, tenant_id, tag_id, sort_order
)
INSERT INTO converted_tag_rules (rule_id, tenant_id, tag_id, root_id, sort_order, source, merchant_id, item_ids)
SELECT i.id, i.tenant_id, i.tag_id, public.get_tag_report_root(i.tag_id), i.sort_order, o.source, o.merchant_id, o.item_ids
  FROM inserted i
  JOIN ordered o ON o.tenant_id = i.tenant_id AND o.n = i.sort_order;

INSERT INTO public.tag_rule_references (tenant_id, tag_rule_id, merchant_id)
SELECT c.tenant_id, c.rule_id, c.merchant_id
  FROM converted_tag_rules c
 WHERE c.source = 'merchant';

INSERT INTO public.tag_rule_references (tenant_id, tag_rule_id, budget_item_id)
SELECT c.tenant_id, c.rule_id, item.id
  FROM converted_tag_rules c
 CROSS JOIN LATERAL unnest(c.item_ids) AS item(id)
 WHERE c.source <> 'merchant';

-- The tags the converted rules give, as the engine would: inside a report root the first rule
-- (a manual tag of the root wins); outside, every rule. Each tag once, from its first rule.
-- tags.last_used_at says when a person last used a tag: the conversion leaves it.
ALTER TABLE public.taggings DISABLE TRIGGER trg_update_tag_last_used;

UPDATE public.taggings tg SET type = 'manual'
 WHERE tg.taggable_type = 'transaction' AND tg.type = 'auto'
   AND EXISTS (SELECT 1 FROM public.tags rt WHERE rt.id = tg.tag_id AND rt.is_report_root);
DELETE FROM public.taggings WHERE taggable_type = 'transaction' AND type = 'auto';

DELETE FROM public.taggings tg
 USING (SELECT id, row_number() OVER (PARTITION BY taggable_id, report_root_id ORDER BY id DESC) AS n
          FROM public.taggings
         WHERE taggable_type = 'transaction' AND report_root_id IS NOT NULL) dup
 WHERE tg.id = dup.id AND dup.n > 1;

DELETE FROM public.taggings WHERE taggable_type = 'budget_item' AND report_root_id IS NOT NULL AND tag_id <> report_root_id;

DROP INDEX public.idx_taggings_one_tag_per_report_namespace;
CREATE UNIQUE INDEX idx_taggings_one_tag_per_report_namespace ON public.taggings USING btree (taggable_type, taggable_id, report_root_id) WHERE (report_root_id IS NOT NULL);

WITH candidates AS (
    SELECT t.tenant_id, t.id AS taggable_id, c.rule_id, c.tag_id, c.root_id, c.sort_order
      FROM converted_tag_rules c
      JOIN public.transactions t
        ON t.tenant_id = c.tenant_id
       AND NOT t.is_split_parent
       AND CASE WHEN c.source = 'merchant' THEN t.merchant_id = c.merchant_id ELSE t.budget_item_id = ANY (c.item_ids) END
), in_root AS (
    SELECT DISTINCT ON (cd.taggable_id, cd.root_id) cd.*
      FROM candidates cd
     WHERE cd.root_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.taggings tg
                        WHERE tg.taggable_type = 'transaction' AND tg.taggable_id = cd.taggable_id
                          AND tg.report_root_id = cd.root_id)
     ORDER BY cd.taggable_id, cd.root_id, cd.sort_order
), wanted AS (
    SELECT DISTINCT ON (x.taggable_id, x.tag_id) x.*
      FROM (SELECT * FROM in_root UNION ALL SELECT * FROM candidates WHERE root_id IS NULL) x
     ORDER BY x.taggable_id, x.tag_id, x.sort_order
)
INSERT INTO public.taggings (tenant_id, tag_id, taggable_type, taggable_id, type, tag_rule_id)
SELECT w.tenant_id, w.tag_id, 'transaction', w.taggable_id, 'auto', w.rule_id
  FROM wanted w
ON CONFLICT (tenant_id, tag_id, taggable_type, taggable_id) DO NOTHING;

WITH candidates AS (
    SELECT bi.tenant_id, bi.id AS taggable_id, c.rule_id, c.tag_id, c.root_id, c.sort_order
      FROM converted_tag_rules c
      JOIN public.budget_items bi ON bi.tenant_id = c.tenant_id AND bi.id = ANY (c.item_ids)
     WHERE c.source <> 'merchant'
), in_root AS (
    SELECT DISTINCT ON (cd.taggable_id, cd.root_id) cd.*
      FROM candidates cd
     WHERE cd.root_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.taggings tg
                        WHERE tg.taggable_type = 'budget_item' AND tg.taggable_id = cd.taggable_id
                          AND tg.report_root_id = cd.root_id)
     ORDER BY cd.taggable_id, cd.root_id, cd.sort_order
), wanted AS (
    SELECT DISTINCT ON (x.taggable_id, x.tag_id) x.*
      FROM (SELECT * FROM in_root UNION ALL SELECT * FROM candidates WHERE root_id IS NULL) x
     ORDER BY x.taggable_id, x.tag_id, x.sort_order
)
INSERT INTO public.taggings (tenant_id, tag_id, taggable_type, taggable_id, type, tag_rule_id)
SELECT w.tenant_id, w.tag_id, 'budget_item', w.taggable_id, 'auto', w.rule_id
  FROM wanted w
ON CONFLICT (tenant_id, tag_id, taggable_type, taggable_id) DO NOTHING;

ALTER TABLE public.taggings ENABLE TRIGGER trg_update_tag_last_used;

-- The old systems go --------------------------------------------------------------------------

DROP TRIGGER trg_transactions_auto_tag_insert ON public.transactions;
DROP TRIGGER trg_transactions_auto_tag_update ON public.transactions;
DROP FUNCTION public.transactions_apply_auto_tags();
DROP FUNCTION public.apply_transaction_auto_tags(integer[]);

DROP TRIGGER merchants_clear_created_by_import ON public.merchants;
CREATE TRIGGER merchants_clear_created_by_import
    BEFORE UPDATE OF name, merchant_website, merchant_accountid, merchant_image, notes, instructions
    ON public.merchants
    FOR EACH ROW
    WHEN (OLD.created_by_import)
    EXECUTE FUNCTION public.merchants_clear_created_by_import();

ALTER TABLE public.merchants DROP COLUMN transaction_auto_tag_id;
ALTER TABLE public.budget_items DROP COLUMN transaction_auto_tag_id;

-- The Sankey counts what happened (actual) or what was planned (allocated); 'effective' mixed them.
ALTER TABLE public.tags DISABLE TRIGGER USER;
UPDATE public.tags SET report_flow_measure = 'actual' WHERE report_flow_measure = 'effective';
ALTER TABLE public.tags ENABLE TRIGGER USER;
ALTER TABLE public.tags ALTER COLUMN report_flow_measure SET DEFAULT 'actual'::character varying;
ALTER TABLE public.tags DROP CONSTRAINT chk_tags_report_flow_measure;
ALTER TABLE public.tags ADD CONSTRAINT chk_tags_report_flow_measure CHECK (((report_flow_measure)::text = ANY (ARRAY[('actual'::character varying)::text, ('allocated'::character varying)::text])));
COMMENT ON COLUMN public.tags.report_flow_measure IS 'Sankey flow measure for the namespace: actual (the transactions) or allocated (the budget items'' planned amounts). Only meaningful when is_report_root = true.';

-- === DOWN ===

-- The rules go back to what they came from, as far as they can: a rule naming one merchant is
-- its merchant's auto tag, one naming one budget item (its tag outside every report root) its
-- budget item's, and a budget item's tags in the report roots are its report tags again (by
-- hand). Every transaction's auto tag is the old one again: its merchant's, else its budget
-- item's. Tags a rule of any other kind gave come off; a one-way rule's stay.

ALTER TABLE public.tags DROP CONSTRAINT chk_tags_report_flow_measure;
ALTER TABLE public.tags ADD CONSTRAINT chk_tags_report_flow_measure CHECK (((report_flow_measure)::text = ANY (ARRAY[('actual'::character varying)::text, ('allocated'::character varying)::text, ('effective'::character varying)::text])));
ALTER TABLE public.tags ALTER COLUMN report_flow_measure SET DEFAULT 'effective'::character varying;
COMMENT ON COLUMN public.tags.report_flow_measure IS 'Sankey flow measure for the namespace: actual (transactions), allocated (budget events), or effective (hybrid by item characteristics). Only meaningful when is_report_root = true.';

ALTER TABLE public.budget_items ADD COLUMN transaction_auto_tag_id integer;
COMMENT ON COLUMN public.budget_items.transaction_auto_tag_id IS 'Tag applied automatically (type=auto) to transactions assigned to this budget item';
CREATE INDEX idx_budget_items_transaction_auto_tag_id ON public.budget_items USING btree (transaction_auto_tag_id);
ALTER TABLE ONLY public.budget_items
    ADD CONSTRAINT fk_budget_items_transaction_auto_tag FOREIGN KEY (tenant_id, transaction_auto_tag_id) REFERENCES public.tags(tenant_id, id) ON DELETE SET NULL (transaction_auto_tag_id);

ALTER TABLE public.merchants ADD COLUMN transaction_auto_tag_id integer;
COMMENT ON COLUMN public.merchants.transaction_auto_tag_id IS 'Tag applied automatically (type=auto) to transactions assigned to this merchant; overrides the budget item''s auto tag';
CREATE INDEX idx_merchants_transaction_auto_tag_id ON public.merchants USING btree (transaction_auto_tag_id);
ALTER TABLE ONLY public.merchants
    ADD CONSTRAINT fk_merchants_transaction_auto_tag FOREIGN KEY (tenant_id, transaction_auto_tag_id) REFERENCES public.tags(tenant_id, id) ON DELETE SET NULL (transaction_auto_tag_id);

DROP TRIGGER merchants_clear_created_by_import ON public.merchants;
CREATE TRIGGER merchants_clear_created_by_import
    BEFORE UPDATE OF name, merchant_website, merchant_accountid, merchant_image, notes, instructions, transaction_auto_tag_id
    ON public.merchants
    FOR EACH ROW
    WHEN (OLD.created_by_import)
    EXECUTE FUNCTION public.merchants_clear_created_by_import();

ALTER TABLE public.merchants DISABLE TRIGGER USER;
UPDATE public.merchants m
   SET transaction_auto_tag_id = r.tag_id
  FROM (SELECT DISTINCT ON (r.tenant_id, (r.conditions #>> '{conditions,0,ids,0}')::integer)
               r.tenant_id, (r.conditions #>> '{conditions,0,ids,0}')::integer AS merchant_id, r.tag_id
          FROM public.tag_rules r
         WHERE r.applies_to = 'transactions' AND r.is_active
           AND jsonb_array_length(r.conditions -> 'conditions') = 1
           AND r.conditions #>> '{conditions,0,field}' = 'merchant'
           AND COALESCE((r.conditions #>> '{conditions,0,not}')::boolean, false) = false
           AND jsonb_array_length(r.conditions #> '{conditions,0,ids}') = 1
         ORDER BY r.tenant_id, (r.conditions #>> '{conditions,0,ids,0}')::integer, r.sort_order, r.id) r
 WHERE m.tenant_id = r.tenant_id AND m.id = r.merchant_id;
ALTER TABLE public.merchants ENABLE TRIGGER USER;

ALTER TABLE public.budget_items DISABLE TRIGGER USER;
UPDATE public.budget_items bi
   SET transaction_auto_tag_id = r.tag_id
  FROM (SELECT DISTINCT ON (r.tenant_id, (r.conditions #>> '{conditions,0,ids,0}')::integer)
               r.tenant_id, (r.conditions #>> '{conditions,0,ids,0}')::integer AS item_id, r.tag_id
          FROM public.tag_rules r
         WHERE r.applies_to = 'budget_items' AND r.is_active
           AND public.get_tag_report_root(r.tag_id) IS NULL
           AND jsonb_array_length(r.conditions -> 'conditions') = 1
           AND r.conditions #>> '{conditions,0,field}' = 'budget_item'
           AND COALESCE((r.conditions #>> '{conditions,0,not}')::boolean, false) = false
           AND jsonb_array_length(r.conditions #> '{conditions,0,ids}') = 1
         ORDER BY r.tenant_id, (r.conditions #>> '{conditions,0,ids,0}')::integer, r.sort_order, r.id) r
 WHERE bi.tenant_id = r.tenant_id AND bi.id = r.item_id;
ALTER TABLE public.budget_items ENABLE TRIGGER USER;

ALTER TABLE public.taggings DISABLE TRIGGER trg_update_tag_last_used;

-- A budget item's tags in the report roots are its report tags again; its other rule tags go.
UPDATE public.taggings SET type = 'manual'
 WHERE taggable_type = 'budget_item' AND report_root_id IS NOT NULL;
DELETE FROM public.taggings
 WHERE taggable_type = 'budget_item' AND type = 'auto';

DELETE FROM public.taggings WHERE taggable_type = 'transaction' AND type = 'auto';

DROP INDEX public.idx_taggings_one_tag_per_report_namespace;
CREATE UNIQUE INDEX idx_taggings_one_tag_per_report_namespace ON public.taggings USING btree (taggable_type, taggable_id, report_root_id) WHERE ((report_root_id IS NOT NULL) AND ((taggable_type)::text = 'budget_item'::text));

INSERT INTO public.taggings (tenant_id, tag_id, taggable_type, taggable_id, type, user_id)
SELECT t.tenant_id, COALESCE(m.transaction_auto_tag_id, bi.transaction_auto_tag_id), 'transaction', t.id, 'auto', NULL
  FROM public.transactions t
  LEFT JOIN public.merchants m ON m.tenant_id = t.tenant_id AND m.id = t.merchant_id
  LEFT JOIN public.budget_items bi ON bi.tenant_id = t.tenant_id AND bi.id = t.budget_item_id
 WHERE COALESCE(m.transaction_auto_tag_id, bi.transaction_auto_tag_id) IS NOT NULL
ON CONFLICT (tenant_id, tag_id, taggable_type, taggable_id) DO NOTHING;

ALTER TABLE public.taggings ENABLE TRIGGER trg_update_tag_last_used;

CREATE FUNCTION public.apply_transaction_auto_tags(p_transaction_ids integer[]) RETURNS integer
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- The transactions first, in id order, as a tag on them locks them; one deleted
  -- meanwhile isn't locked, and gets no tag below.
  PERFORM 1 FROM transactions WHERE id = ANY (p_transaction_ids) ORDER BY id FOR KEY SHARE;

  -- First, remove the transactions' existing auto-type tags
  DELETE FROM taggings
  WHERE taggable_type = 'transaction'
    AND taggable_id = ANY (p_transaction_ids)
    AND type = 'auto';

  -- Each transaction's merchant auto tag, else its budget item's
  INSERT INTO taggings (tag_id, taggable_type, taggable_id, type, user_id)
  SELECT COALESCE(m.transaction_auto_tag_id, bi.transaction_auto_tag_id), 'transaction', t.id, 'auto', NULL
    FROM transactions t
    LEFT JOIN merchants m ON m.id = t.merchant_id
    LEFT JOIN budget_items bi ON bi.id = t.budget_item_id
   WHERE t.id = ANY (p_transaction_ids)
     AND COALESCE(m.transaction_auto_tag_id, bi.transaction_auto_tag_id) IS NOT NULL
  ON CONFLICT (tenant_id, tag_id, taggable_type, taggable_id) DO NOTHING;

  RETURN (SELECT count(DISTINCT id) FROM unnest(p_transaction_ids) AS ids(id) WHERE id IS NOT NULL);
END;
$$;

COMMENT ON FUNCTION public.apply_transaction_auto_tags(p_transaction_ids integer[]) IS 'Replace the auto tag of each given transaction: its merchant''s transaction_auto_tag_id, else its budget item''s. Returns how many transaction ids it was given.';

GRANT ALL ON FUNCTION public.apply_transaction_auto_tags(p_transaction_ids integer[]) TO nuggets_app;

CREATE FUNCTION public.transactions_apply_auto_tags() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  ids integer[];
  merchant_ids integer[];
  item_ids integer[];
  merchant_tags jsonb;
  item_tags jsonb;
BEGIN
  -- The rows to tag, with their merchant and budget item: every row inserted; of an update, those
  -- whose merchant or budget item changed.
  IF TG_OP = 'INSERT' THEN
    SELECT array_agg(n.id), array_agg(n.merchant_id), array_agg(n.budget_item_id)
      INTO ids, merchant_ids, item_ids
      FROM new_rows n;
  ELSE
    SELECT array_agg(c.id), array_agg(c.merchant_id), array_agg(c.budget_item_id)
      INTO ids, merchant_ids, item_ids
      FROM (SELECT n.id, n.merchant_id, n.budget_item_id FROM new_rows n
            EXCEPT
            SELECT o.id, o.merchant_id, o.budget_item_id FROM old_rows o) c;
  END IF;
  IF ids IS NULL THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    EXECUTE 'DELETE FROM public.taggings WHERE taggable_type = ''transaction'' AND type = ''auto'' AND taggable_id = ANY ($1)'
      USING ids;
  END IF;

  EXECUTE 'SELECT jsonb_object_agg(m.id, m.transaction_auto_tag_id) FROM public.merchants m'
          ' WHERE m.id = ANY ($1) AND m.transaction_auto_tag_id IS NOT NULL'
     INTO merchant_tags
    USING merchant_ids;
  EXECUTE 'SELECT jsonb_object_agg(bi.id, bi.transaction_auto_tag_id) FROM public.budget_items bi'
          ' WHERE bi.id = ANY ($1) AND bi.transaction_auto_tag_id IS NOT NULL'
     INTO item_tags
    USING item_ids;
  IF merchant_tags IS NULL AND item_tags IS NULL THEN
    RETURN NULL;
  END IF;

  -- Each row's merchant's tag, else its budget item's.
  INSERT INTO public.taggings (tag_id, taggable_type, taggable_id, type, user_id)
  SELECT x.tag_id, 'transaction', x.id, 'auto', NULL
    FROM (SELECT r.id,
                 COALESCE((merchant_tags ->> r.merchant_id::text)::integer, (item_tags ->> r.budget_item_id::text)::integer) AS tag_id
            FROM unnest(ids, merchant_ids, item_ids) AS r(id, merchant_id, budget_item_id)) x
   WHERE x.tag_id IS NOT NULL
  ON CONFLICT (tenant_id, tag_id, taggable_type, taggable_id) DO NOTHING;
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.transactions_apply_auto_tags() IS 'Statement trigger on transactions, from its transition tables: gives each inserted transaction, and each updated one whose merchant or budget item changed, its merchant''s auto tag, else its budget item''s (the updated ones lose their old auto tags first). Each table is read once, whatever the plan.';

GRANT ALL ON FUNCTION public.transactions_apply_auto_tags() TO nuggets_app;

CREATE TRIGGER trg_transactions_auto_tag_insert
    AFTER INSERT ON public.transactions
    REFERENCING NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION public.transactions_apply_auto_tags();

CREATE TRIGGER trg_transactions_auto_tag_update
    AFTER UPDATE ON public.transactions
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION public.transactions_apply_auto_tags();

DROP TRIGGER trg_accounts_tag_rules_named ON public.accounts;
DROP TRIGGER trg_merchants_tag_rules_named ON public.merchants;
DROP TRIGGER trg_budget_items_tag_rules_named ON public.budget_items;
DROP TRIGGER trg_categories_tag_rules_named ON public.categories;
DROP FUNCTION public.tag_rules_named_row_deleted();
DROP TRIGGER trg_categories_tag_rule_queue ON public.categories;
DROP FUNCTION public.tag_rule_queue_category_moved();
DROP TRIGGER trg_budget_items_tag_rule_queue_insert ON public.budget_items;
DROP TRIGGER trg_budget_items_tag_rule_queue_update ON public.budget_items;
DROP FUNCTION public.tag_rule_queue_budget_items();
DROP TRIGGER trg_transactions_tag_rule_queue_insert ON public.transactions;
DROP TRIGGER trg_transactions_tag_rule_queue_update ON public.transactions;
DROP FUNCTION public.tag_rule_queue_transactions();

CREATE OR REPLACE FUNCTION public.delete_polymorphic_references() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    DELETE FROM public.taggings tg
     USING deleted_rows d
     WHERE tg.taggable_type = TG_ARGV[0] AND tg.taggable_id = d.id AND tg.tenant_id = d.tenant_id;
    DELETE FROM public.annotations an
     USING deleted_rows d
     WHERE an.subject_type = TG_ARGV[0] AND an.subject_id = d.id AND an.tenant_id = d.tenant_id;
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_tag_last_used() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  UPDATE public.tags
     SET last_used_at = GREATEST(public.tags.last_used_at, used.at)
    FROM (SELECT i.tag_id, MAX(COALESCE(i.created_at, CURRENT_TIMESTAMP)) AS at
            FROM inserted_taggings i
           WHERE i.taggable_type = 'transaction' AND i.tag_id IS NOT NULL
           GROUP BY i.tag_id) used
   WHERE public.tags.id = used.tag_id
     AND (public.tags.last_used_at IS NULL OR public.tags.last_used_at < used.at);
  RETURN NULL;
END;
$$;

COMMENT ON COLUMN public.taggings.type IS 'manual (a person tagged it) or auto (an auto-tag rule)';
DROP INDEX public.idx_taggings_tag_rule;
ALTER TABLE public.taggings DROP CONSTRAINT taggings_tag_rule_id_fkey;
ALTER TABLE public.taggings DROP COLUMN tag_rule_id;

DROP TABLE public.tag_rule_queue;
DROP TABLE public.tag_exclusions;
DROP TABLE public.tag_rule_references;
DROP TABLE public.tag_rules;
