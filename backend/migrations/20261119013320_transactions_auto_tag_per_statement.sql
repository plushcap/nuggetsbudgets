-- Migration: a transaction's auto tag is applied once per statement, and neither it nor the lock a
-- tag takes on its transaction reads the table once for each row, whatever the statistics say
-- Created: 2026-11-19T01:33:20.000Z
--
-- A transaction inserted, or whose merchant or budget item changes, gets its merchant's auto tag,
-- else its budget item's. The row trigger that did it (trg_transaction_auto_tag) called
-- apply_transaction_auto_tags(ARRAY[id]) for each row: four statements a row, among them an
-- insert into taggings whose three statement triggers ran each time, about 0.3 ms a row on a
-- good plan. And each call read its transaction from transactions again, by whatever plan the
-- statistics gave. Once autovacuum has analyzed the table while its rows were deleted or not yet
-- committed (reltuples 0 over many pages), the planner takes it for empty and every index scan
-- for nearly free: it read the row through a full scan of idx_transactions_budget_item with the
-- id as a filter, a read of the whole table for each row (about 3 ms a row: a minute for an import
-- of 20,000 rows).
--
-- Now two statement triggers do it once for a statement's rows, from its transition tables,
-- which hold each row as written, so transactions isn't read again: an insert tags every new row;
-- an update re-tags the rows whose merchant or budget item changed, removing their auto tags
-- first. A trigger with a transition table can't name columns (UPDATE OF), so the update trigger
-- runs for every update of transactions and finds the changed rows itself, with EXCEPT (which
-- hashes or sorts, never loops, and takes two nulls for the same). The statement that wrote the
-- rows holds their locks, so the lock apply_transaction_auto_tags takes first isn't needed.
--
-- Each read is one pass whatever the plan: the rows are read into arrays once; the merchants' and
-- budget items' tags are read by id = ANY (a constant array, which the executor hashes when it
-- scans instead), into maps the rows are looked up in, rather than joined.
--
-- lock_referenced_transactions, the statement trigger that checks and locks the transactions new
-- taggings and annotations point at, joined the new rows to transactions: with the same
-- statistics, a loop that read all the new rows for each of the table's transactions (35 s to
-- lock 6,667 tags of a 20,000-row import). The one-row trigger hid it; a batch of tags met it,
-- from this trigger or apply_transaction_auto_tags. Now it reads them by id = ANY, a constant
-- array, too, comparing each row's tenant with the one the new row says.
--
-- apply_transaction_auto_tags stays for the code that re-tags transactions it names
-- (TaggingService). apply_transaction_auto_tag, the one-row form only the old trigger called, goes.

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

DROP TRIGGER trg_transaction_auto_tag ON public.transactions;

CREATE TRIGGER trg_transactions_auto_tag_insert
    AFTER INSERT ON public.transactions
    REFERENCING NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION public.transactions_apply_auto_tags();

CREATE TRIGGER trg_transactions_auto_tag_update
    AFTER UPDATE ON public.transactions
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION public.transactions_apply_auto_tags();

DROP FUNCTION public.trigger_transaction_auto_tag();

DROP FUNCTION public.apply_transaction_auto_tag(integer);

CREATE OR REPLACE FUNCTION public.lock_referenced_transactions() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
    type_column text := TG_ARGV[0];
    id_column text := TG_ARGV[1];
    ids integer[];
    keys bigint[];
    locked bigint;
    missing integer;
BEGIN
    -- The new rows' transactions, each as its id and as its (tenant, id) in one number.
    EXECUTE format(
        'SELECT array_agg(DISTINCT n.%2$I), array_agg(DISTINCT (n.tenant_id::bigint << 32) | n.%2$I::bigint)'
        ' FROM new_rows n WHERE n.%1$I = %3$L',
        type_column, id_column, 'transaction')
       INTO ids, keys;
    IF keys IS NULL THEN
        RETURN NULL;
    END IF;
    -- In id order. A row a delete holds makes this wait; one it deleted meanwhile isn't
    -- locked (or counted). By id = ANY of constant arrays: one read of each row, whatever the plan.
    EXECUTE 'SELECT count(*) FROM (SELECT 1 FROM public.transactions t'
            ' WHERE t.id = ANY ($1) AND ((t.tenant_id::bigint << 32) | t.id::bigint) = ANY ($2)'
            ' ORDER BY t.id FOR KEY SHARE OF t) AS l'
       INTO locked
      USING ids, keys;
    IF locked < cardinality(keys) THEN
        EXECUTE format(
            'SELECT n.%2$I FROM new_rows n WHERE n.%1$I = %3$L AND NOT EXISTS'
            ' (SELECT 1 FROM public.transactions t WHERE t.tenant_id = n.tenant_id AND t.id = n.%2$I) LIMIT 1',
            type_column, id_column, 'transaction')
           INTO missing;
        RAISE EXCEPTION 'insert on table "%" violates its reference to transactions: transaction % does not exist', TG_TABLE_NAME, missing
            USING ERRCODE = 'foreign_key_violation', TABLE = TG_TABLE_NAME,
                  HINT = 'A tag or a note on a transaction is written while the transaction is there.';
    END IF;
    RETURN NULL;
END;
$_$;

-- === DOWN ===

CREATE OR REPLACE FUNCTION public.lock_referenced_transactions() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
    type_column text := TG_ARGV[0];
    id_column text := TG_ARGV[1];
    wanted bigint;
    locked bigint;
    missing integer;
BEGIN
    EXECUTE format(
        'SELECT count(DISTINCT (n.tenant_id, n.%2$I)) FROM new_rows n WHERE n.%1$I = %3$L',
        type_column, id_column, 'transaction')
       INTO wanted;
    IF wanted = 0 THEN
        RETURN NULL;
    END IF;
    -- In id order. A row a delete holds makes this wait; one it deleted meanwhile isn't
    -- locked (or counted).
    EXECUTE format(
        'SELECT count(*) FROM (SELECT 1 FROM public.transactions t'
        ' WHERE (t.tenant_id, t.id) IN (SELECT n.tenant_id, n.%2$I FROM new_rows n WHERE n.%1$I = %3$L)'
        ' ORDER BY t.id FOR KEY SHARE OF t) AS l',
        type_column, id_column, 'transaction')
       INTO locked;
    IF locked < wanted THEN
        EXECUTE format(
            'SELECT n.%2$I FROM new_rows n WHERE n.%1$I = %3$L AND NOT EXISTS'
            ' (SELECT 1 FROM public.transactions t WHERE t.tenant_id = n.tenant_id AND t.id = n.%2$I) LIMIT 1',
            type_column, id_column, 'transaction')
           INTO missing;
        RAISE EXCEPTION 'insert on table "%" violates its reference to transactions: transaction % does not exist', TG_TABLE_NAME, missing
            USING ERRCODE = 'foreign_key_violation', TABLE = TG_TABLE_NAME,
                  HINT = 'A tag or a note on a transaction is written while the transaction is there.';
    END IF;
    RETURN NULL;
END;
$_$;

CREATE FUNCTION public.apply_transaction_auto_tag(p_transaction_id integer) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM apply_transaction_auto_tags(ARRAY[p_transaction_id]);
END;
$$;

COMMENT ON FUNCTION public.apply_transaction_auto_tag(p_transaction_id integer) IS 'Applies auto-tag to transaction based on budget_item and merchant rules. Merchant rule overrides budget_item rule.';

GRANT ALL ON FUNCTION public.apply_transaction_auto_tag(p_transaction_id integer) TO nuggets_app;

CREATE FUNCTION public.trigger_transaction_auto_tag() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- Only apply auto-tagging if budget_item_id or merchant_id changed (or on insert)
  IF TG_OP = 'INSERT' OR
     OLD.budget_item_id IS DISTINCT FROM NEW.budget_item_id OR
     OLD.merchant_id IS DISTINCT FROM NEW.merchant_id THEN

    PERFORM apply_transaction_auto_tag(NEW.id);
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.trigger_transaction_auto_tag() IS 'Trigger function that applies auto-tagging when transaction budget_item_id or merchant_id changes';

GRANT ALL ON FUNCTION public.trigger_transaction_auto_tag() TO nuggets_app;

DROP TRIGGER trg_transactions_auto_tag_update ON public.transactions;

DROP TRIGGER trg_transactions_auto_tag_insert ON public.transactions;

CREATE TRIGGER trg_transaction_auto_tag AFTER INSERT OR UPDATE OF budget_item_id, merchant_id ON public.transactions FOR EACH ROW EXECUTE FUNCTION public.trigger_transaction_auto_tag();

DROP FUNCTION public.transactions_apply_auto_tags();
