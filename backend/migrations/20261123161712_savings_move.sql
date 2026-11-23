-- Migration: a savings move, a linked pair of transactions between two of the household's
-- accounts whose one side may be filed under a budget item, and that side counts in the budget
-- Created: 2026-11-23T16:17:12.000Z
--
-- A transfer moves money between two accounts and the budget ignores it. A savings move is the
-- same pair, both sides of the new type 'savings move', pointing at each other with opposite
-- amounts (the pair check at COMMIT, check_transaction_splits_and_transfers, applies to it as to
-- a transfer or a payment). At most one side is filed under a budget item, and that side counts in
-- the item's actual, as an expense or an income does, by its pre-signed amount: checking -500.00
-- under a Savings expense line is money spent from the month's income; checking +2,000.00 under a
-- "From savings" income line is money the month took in. A pair with no budget item is ignored
-- by the budget, like a transfer. Everywhere else (balances, net worth, spending reports) it is a
-- transfer.
--
-- 1. 'savings move' is one of the types a transaction may have.
-- 2. The actual (calculate_actual_for_period_item) and the remaining that counts it
--    (calculate_remaining_for_period_item, calculate_remaining_for_period_items) count a savings
--    move's filed side with the expenses and incomes. The bodies are otherwise as they were.
-- 3. The database refuses, at COMMIT, a savings move whose two sides are both filed under a budget
--    item: they would cancel out, the money counted out of one line and back into another. The
--    services refuse it first (409 SAVINGS_MOVE_ONE_SIDE); this keeps any other write from it,
--    two at once included (the check takes a lock on the pair). Either side being a savings move
--    counts: the services keep a pair's two sides of one type.
-- 4. The database refuses, at COMMIT, a savings move that is no pair's side: one inserted, or made
--    a savings move, with no other side by then, and one with no other side given a budget item
--    (a lone side filed under one would count as spending or income that moved nowhere). The
--    services never write one (400 SAVINGS_MOVE_PAIR_ONLY); this keeps any other write from it.
--    A side left without its other side, as a transfer's may be (the foreign key's ON DELETE SET
--    NULL, when the other side is deleted on its own), keeps its budget item: that write changes
--    only transfer_transaction_id, which these triggers don't watch.

DROP TRIGGER trigger_transactions_type_known ON public.transactions;

CREATE TRIGGER trigger_transactions_type_known BEFORE INSERT OR UPDATE OF type ON public.transactions FOR EACH ROW EXECUTE FUNCTION public.check_known_or_unchanged('type', 'income', 'expense', 'payment', 'transfer', 'starting balance', 'balance adjustment', 'savings move');

CREATE OR REPLACE FUNCTION public.calculate_actual_for_period_item(p_budget_period_item_id integer) RETURNS numeric
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
    actual_amount DECIMAL(12, 2) := 0.00;
    target_budget_item_id INTEGER;
    target_budget_period_id INTEGER;
    is_rollover_item BOOLEAN := false;
    first_budget_period_start_date DATE;
BEGIN
    -- Get the budget item ID, period ID, and rollover flag for this budget period item
    SELECT bpi.budget_item_id, bpi.budget_period_id, bi.rollover
    INTO target_budget_item_id, target_budget_period_id, is_rollover_item
    FROM budget_period_items bpi
    JOIN budget_items bi ON bpi.budget_item_id = bi.id
    WHERE bpi.id = p_budget_period_item_id;

    -- Get the first budget period start date 
    SELECT MIN(start_date) INTO first_budget_period_start_date FROM budget_period;

    -- For ALL items (envelope and monthly), show period-specific actual amounts only
    -- EXCLUDE split parent transactions (is_split_parent = true) to avoid double-counting
    -- Include child transactions (parent_transaction_id IS NOT NULL) in the sum
    SELECT COALESCE(SUM(amount), 0.00) INTO actual_amount
    FROM transactions
    WHERE budget_item_id = target_budget_item_id
      AND budget_period_id = target_budget_period_id  -- Period-specific
      AND type IN ('expense', 'income', 'savings move')
      AND transaction_date >= first_budget_period_start_date  -- Only transactions after envelope system started
      AND (is_split_parent IS NULL OR is_split_parent = false);  -- Exclude split parents

    RETURN actual_amount;
END;
$$;

CREATE OR REPLACE FUNCTION public.calculate_remaining_for_period_item(p_budget_period_item_id integer) RETURNS numeric
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
    budget_amount DECIMAL(12, 2) := 0.00;
    actual_amount DECIMAL(12, 2) := 0.00;
    remaining_amount DECIMAL(12, 2) := 0.00;
    target_budget_item_id INTEGER;
    target_start_date DATE;
    is_rollover_item BOOLEAN := false;
    is_income_item BOOLEAN := false;
    item_expense_type VARCHAR(50);
    first_budget_period_start_date DATE;
BEGIN
    -- Get the budget item, the period's first day, rollover flag, and expense_type for this budget period item
    SELECT bpi.budget_item_id, bp.start_date, bi.rollover, bi.expense_type
    INTO target_budget_item_id, target_start_date, is_rollover_item, item_expense_type
    FROM budget_period_items bpi
    JOIN budget_items bi ON bpi.budget_item_id = bi.id
    LEFT JOIN budget_period bp ON bp.id = bpi.budget_period_id
    WHERE bpi.id = p_budget_period_item_id;

    -- Determine if this is an income item based on budget item expense_type
    is_income_item := (item_expense_type = 'Income');

    -- Get the first budget period start date
    SELECT MIN(start_date) INTO first_budget_period_start_date FROM budget_period;

    IF is_rollover_item THEN
        -- For envelope items, calculate cumulative remaining:
        -- Sum all budget events (including starting_balance AND transfers) of the
        -- periods that start no later than this one (by date: ids follow creation order).
        -- An event's period is its period item's. The envelope's own period items
        -- give it for (nearly) every event; any other is looked up.
        WITH own_period_items AS (
            SELECT bpi.id, bp.start_date
              FROM budget_period_items bpi
              JOIN budget_period bp ON bp.id = bpi.budget_period_id
             WHERE bpi.budget_item_id = target_budget_item_id
        )
        SELECT COALESCE(SUM(
            CASE
                WHEN bpt.transaction_type IN ('add', 'move_in') THEN bpt.amount
                WHEN bpt.transaction_type IN ('remove', 'move_out') THEN -bpt.amount
                ELSE 0
            END
        ), 0.00) INTO budget_amount
        FROM budget_period_transactions bpt
        LEFT JOIN own_period_items own ON own.id = bpt.budget_period_item_id
        WHERE bpt.budget_item_id = target_budget_item_id
          AND bpt.type IN ('budget_update', 'starting_balance', 'transfer')  -- Include transfers
          AND COALESCE(own.start_date,
                       (SELECT bp.start_date
                          FROM budget_period_items bpi
                          JOIN budget_period bp ON bp.id = bpi.budget_period_id
                         WHERE bpi.id = bpt.budget_period_item_id)) <= target_start_date;

        -- For envelope items, sum all actual spending of the same periods
        SELECT COALESCE(SUM(t.amount), 0.00) INTO actual_amount
        FROM transactions t
        WHERE t.budget_item_id = target_budget_item_id
          AND t.type IN ('expense', 'income', 'savings move')
          AND t.transaction_date >= first_budget_period_start_date
          AND t.budget_period_id = ANY (ARRAY(
                SELECT bp.id FROM budget_period bp WHERE bp.start_date <= target_start_date));
    ELSE
        -- For monthly items, use period-specific amounts
        -- calculate_budget_for_period_item already includes the transfers
        budget_amount := calculate_budget_for_period_item(p_budget_period_item_id);
        actual_amount := calculate_actual_for_period_item(p_budget_period_item_id);
    END IF;

    -- Calculate remaining based on item type
    -- NOTE: We do NOT add transfers_amount separately because:
    -- - For monthly items: calculate_budget_for_period_item already includes transfers
    -- - For rollover items: budget_amount query above already includes transfers
    IF is_income_item THEN
        -- For income items: remaining = actual income - budgeted income
        remaining_amount := actual_amount - budget_amount;
    ELSE
        -- For expense items: remaining = budgeted amount + actual spending (negative)
        remaining_amount := budget_amount + actual_amount;
    END IF;

    RETURN remaining_amount;
END;
$$;

CREATE OR REPLACE FUNCTION public.calculate_remaining_for_period_items(p_budget_period_item_ids integer[]) RETURNS TABLE(budget_period_item_id integer, remaining numeric)
    LANGUAGE sql STABLE
    AS $$
    WITH targets AS MATERIALIZED (
        -- Each period item asked for: its item, its period's first day, and the item's kind.
        SELECT bpi.id, bpi.budget_item_id, bp.start_date, bi.rollover, bi.expense_type = 'Income' AS income
          FROM public.budget_period_items bpi
          JOIN public.budget_items bi ON bi.id = bpi.budget_item_id
          LEFT JOIN public.budget_period bp ON bp.id = bpi.budget_period_id
         WHERE bpi.id = ANY (p_budget_period_item_ids)
    ), envelopes AS MATERIALIZED (
        SELECT DISTINCT t.budget_item_id, t.income FROM targets t WHERE t.rollover
    ), event_sums AS MATERIALIZED (
        -- The envelopes' budget events, summed per period item they are filed under: one
        -- pass over their events, whatever the plan of what follows.
        SELECT bpt.budget_item_id, bpt.budget_period_item_id,
               SUM(CASE WHEN bpt.transaction_type IN ('add', 'move_in') THEN bpt.amount
                        WHEN bpt.transaction_type IN ('remove', 'move_out') THEN -bpt.amount
                        ELSE 0 END) AS amount
          FROM public.budget_period_transactions bpt
         WHERE bpt.budget_item_id = ANY (ARRAY(SELECT e.budget_item_id FROM envelopes e))
           AND bpt.type IN ('budget_update', 'starting_balance', 'transfer')
         GROUP BY bpt.budget_item_id, bpt.budget_period_item_id
    ), spending_sums AS MATERIALIZED (
        -- Their spending, summed per budget period, from the first period's start on: one
        -- pass over their transactions.
        SELECT t.budget_item_id, t.budget_period_id, SUM(t.amount) AS amount
          FROM public.transactions t
         WHERE t.budget_item_id = ANY (ARRAY(SELECT e.budget_item_id FROM envelopes e))
           AND t.type IN ('expense', 'income', 'savings move')
           AND t.transaction_date >= (SELECT min(fp.start_date) FROM public.budget_period fp)
         GROUP BY t.budget_item_id, t.budget_period_id
    ), entries AS (
        -- Each envelope's events by their period's first day (an event's period is its
        -- period item's), signed as they count toward its remaining ...
        SELECT es.budget_item_id, bp.start_date AS day,
               es.amount * CASE WHEN e.income THEN -1 ELSE 1 END AS amount,
               false AS is_target
          FROM event_sums es
          JOIN envelopes e ON e.budget_item_id = es.budget_item_id
          JOIN public.budget_period_items event_item ON event_item.id = es.budget_period_item_id
          JOIN public.budget_period bp ON bp.id = event_item.budget_period_id
        UNION ALL
        -- ... its spending by its period's first day ...
        SELECT ss.budget_item_id, bp.start_date, ss.amount, false
          FROM spending_sums ss
          JOIN public.budget_period bp ON bp.id = ss.budget_period_id
        UNION ALL
        -- ... and a row at each period item asked for, which adds nothing.
        SELECT t.budget_item_id, t.start_date, NULL, true
          FROM targets t
         WHERE t.rollover AND t.start_date IS NOT NULL
    ), running AS (
        -- The default RANGE frame takes a period item's row with every entry of its
        -- period's start day: everything of the periods starting no later than its own.
        SELECT DISTINCT e.budget_item_id, e.day,
               SUM(e.amount) OVER (PARTITION BY e.budget_item_id ORDER BY e.day) AS remaining,
               e.is_target
          FROM entries e
    )
    SELECT t.id,
           (CASE WHEN t.rollover IS NOT TRUE THEN public.calculate_remaining_for_period_item(t.id)
                 ELSE COALESCE(r.remaining, 0) END)::numeric(12, 2)
      FROM targets t
      LEFT JOIN running r ON r.is_target AND r.budget_item_id = t.budget_item_id AND r.day = t.start_date
$$;

CREATE FUNCTION public.assert_savings_move_one_side(p_transaction_id integer) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
    side record;
    other record;
BEGIN
    IF p_transaction_id IS NULL THEN
        RETURN;
    END IF;
    -- The rows as they are now, at COMMIT: a later statement may have changed them since.
    SELECT t.uuid, t.type, t.budget_item_id, t.transfer_transaction_id INTO side FROM public.transactions t WHERE t.id = p_transaction_id;
    IF NOT FOUND OR side.transfer_transaction_id IS NULL OR side.budget_item_id IS NULL THEN
        RETURN;
    END IF;
    -- Only a savings move's sides are checked, and only they take the lock below: a transfer's or
    -- a payment's two sides may both be filed, and two writers filing sides of two transfers in
    -- opposite orders don't wait for each other here (taking the lock for them deadlocked such
    -- writers at COMMIT). The types are read before the lock: the services make a pair a savings
    -- move by an edit of both its rows, which waits for the row lock of a writer filing either side,
    -- so its own check, at its COMMIT, reads that side filed. (A write making one side of a pair a
    -- savings move on its own, which no service makes, can commit at the same moment as a filing
    -- of the other side and pass both checks.)
    SELECT t.type INTO other FROM public.transactions t WHERE t.id = side.transfer_transaction_id;
    IF NOT FOUND OR (side.type IS DISTINCT FROM 'savings move' AND other.type IS DISTINCT FROM 'savings move') THEN
        RETURN;
    END IF;
    -- Two writers filing the two sides at once each check before the other commits: they take
    -- turns on the pair ('SMOV', its lower id), held to the end of the transaction, and the one
    -- that waited reads the other side as the first committed it. Two transactions that each
    -- file one side of two pairs, in opposite orders, take the pairs' locks in opposite orders
    -- at COMMIT, so one of them can end in a deadlock (40P01) rather than this check's 23514:
    -- refused either way, and neither pair is left filed on both sides. The app writes one
    -- transaction's side at a time, and its bulk edit locks every pair it touches in id order
    -- first, so it doesn't cross like that.
    PERFORM pg_advisory_xact_lock(1397575510, LEAST(p_transaction_id, side.transfer_transaction_id));
    SELECT t.uuid, t.type, t.budget_item_id INTO other FROM public.transactions t WHERE t.id = side.transfer_transaction_id;
    IF NOT FOUND OR other.budget_item_id IS NULL THEN
        RETURN;
    END IF;
    IF side.type = 'savings move' OR other.type = 'savings move' THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            CONSTRAINT = 'transactions_savings_move_one_side',
            MESSAGE = format('both sides of savings move %s / %s are filed under a budget item: at most one may be', side.uuid, other.uuid);
    END IF;
END;
$$;

COMMENT ON FUNCTION public.assert_savings_move_one_side(p_transaction_id integer) IS 'Raises when the transaction and the other side of its pair are both filed under a budget item and either is a savings move: at most one side of a savings move counts in the budget.';

GRANT ALL ON FUNCTION public.assert_savings_move_one_side(p_transaction_id integer) TO nuggets_app;

CREATE FUNCTION public.check_savings_move_one_side() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    PERFORM public.assert_savings_move_one_side(NEW.id);
    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.check_savings_move_one_side() IS 'Constraint trigger on transactions, at COMMIT: a side of a pair filed under a budget item, whose other side is too, when either is a savings move, is refused (assert_savings_move_one_side).';

GRANT ALL ON FUNCTION public.check_savings_move_one_side() TO nuggets_app;

-- On every write that can make it so: a row inserted or linked with a budget item, a budget item
-- set on a side, a pair's type changed. The other side's budget item set later fires on that side.
CREATE CONSTRAINT TRIGGER trigger_transactions_savings_move_one_side AFTER INSERT OR UPDATE OF type, budget_item_id, transfer_transaction_id ON public.transactions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((new.transfer_transaction_id IS NOT NULL) AND (new.budget_item_id IS NOT NULL))) EXECUTE FUNCTION public.check_savings_move_one_side();

CREATE FUNCTION public.assert_savings_move_paired(p_transaction_id integer, p_filed_only boolean) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
    side record;
BEGIN
    IF p_transaction_id IS NULL THEN
        RETURN;
    END IF;
    -- The row as it is now, at COMMIT: a later statement may have linked it to its other side
    -- (a pair is written one side at a time), changed its type or cleared its budget item since.
    SELECT t.uuid, t.type, t.budget_item_id, t.transfer_transaction_id INTO side FROM public.transactions t WHERE t.id = p_transaction_id;
    IF NOT FOUND OR side.type IS DISTINCT FROM 'savings move' OR side.transfer_transaction_id IS NOT NULL THEN
        RETURN;
    END IF;
    IF NOT p_filed_only THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            CONSTRAINT = 'transactions_savings_move_paired',
            MESSAGE = format('transaction %s is a savings move with no other side: a savings move is a pair of transactions between two accounts', side.uuid);
    END IF;
    IF side.budget_item_id IS NOT NULL THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            CONSTRAINT = 'transactions_savings_move_paired',
            MESSAGE = format('savings move %s has no other side, so it can''t be filed under a budget item: only a side of a pair counts in the budget', side.uuid);
    END IF;
END;
$$;

COMMENT ON FUNCTION public.assert_savings_move_paired(p_transaction_id integer, p_filed_only boolean) IS 'Raises when the transaction is a savings move with no other side: always, or with p_filed_only only while it is filed under a budget item. A savings move is a pair of transactions between two accounts.';

GRANT ALL ON FUNCTION public.assert_savings_move_paired(p_transaction_id integer, p_filed_only boolean) TO nuggets_app;

CREATE FUNCTION public.check_savings_move_paired() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    -- Inserted as a savings move, or made one: a pair's side by COMMIT. A savings move given a
    -- budget item (its type unchanged): a pair's side by COMMIT while it has one.
    IF TG_OP = 'INSERT' THEN
        PERFORM public.assert_savings_move_paired(NEW.id, false);
    ELSE
        PERFORM public.assert_savings_move_paired(NEW.id, OLD.type IS NOT DISTINCT FROM NEW.type);
    END IF;
    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.check_savings_move_paired() IS 'Constraint trigger on transactions, at COMMIT: a savings move inserted or made one with no other side, or given a budget item with none, is refused (assert_savings_move_paired).';

GRANT ALL ON FUNCTION public.check_savings_move_paired() TO nuggets_app;

-- A savings move inserted; a transaction made one; a savings move given a budget item (set or
-- changed, not cleared). Not a write of transfer_transaction_id alone: a side left without its
-- other side is kept, as a transfer's is.
CREATE CONSTRAINT TRIGGER trigger_transactions_savings_move_paired_insert AFTER INSERT ON public.transactions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((new.type)::text = 'savings move'::text)) EXECUTE FUNCTION public.check_savings_move_paired();

CREATE CONSTRAINT TRIGGER trigger_transactions_savings_move_paired_update AFTER UPDATE OF type, budget_item_id ON public.transactions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((((new.type)::text = 'savings move'::text) AND (((old.type)::text IS DISTINCT FROM (new.type)::text) OR ((new.budget_item_id IS NOT NULL) AND (new.budget_item_id IS DISTINCT FROM old.budget_item_id))))) EXECUTE FUNCTION public.check_savings_move_paired();

-- === DOWN ===

-- Rolling back turns every savings move into a transfer and takes its budget item off: a transfer
-- may be filed under one, but this release's budget would then ignore it, and a savings move's
-- side and its filing would read as a transfer filed nowhere useful. The budget figures savings
-- moves made (an item's actual, its remaining, "Left this month") are lost: those months read as
-- if the money had moved by transfer. A closed month's saved close-out keeps the figures it saved,
-- and its "since close" shows the difference.
--
-- Ledger by ledger, with each one's tenant set: the update re-tags the rows whose budget item
-- changed (transactions_apply_auto_tags), and a tag is written under the current tenant.
DO $$
DECLARE
    ledger integer;
BEGIN
    FOR ledger IN SELECT DISTINCT t.tenant_id FROM public.transactions t WHERE t.type = 'savings move' ORDER BY 1 LOOP
        PERFORM set_config('app.current_tenant_id', ledger::text, true);
        UPDATE public.transactions
           SET type = 'transfer', budget_item_id = NULL
         WHERE tenant_id = ledger AND type = 'savings move';
    END LOOP;
    PERFORM set_config('app.current_tenant_id', '', true);
END;
$$;

DROP TRIGGER trigger_transactions_savings_move_paired_update ON public.transactions;

DROP TRIGGER trigger_transactions_savings_move_paired_insert ON public.transactions;

DROP FUNCTION public.check_savings_move_paired();

DROP FUNCTION public.assert_savings_move_paired(integer, boolean);

DROP TRIGGER trigger_transactions_savings_move_one_side ON public.transactions;

DROP FUNCTION public.check_savings_move_one_side();

DROP FUNCTION public.assert_savings_move_one_side(integer);

CREATE OR REPLACE FUNCTION public.calculate_actual_for_period_item(p_budget_period_item_id integer) RETURNS numeric
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
    actual_amount DECIMAL(12, 2) := 0.00;
    target_budget_item_id INTEGER;
    target_budget_period_id INTEGER;
    is_rollover_item BOOLEAN := false;
    first_budget_period_start_date DATE;
BEGIN
    -- Get the budget item ID, period ID, and rollover flag for this budget period item
    SELECT bpi.budget_item_id, bpi.budget_period_id, bi.rollover
    INTO target_budget_item_id, target_budget_period_id, is_rollover_item
    FROM budget_period_items bpi
    JOIN budget_items bi ON bpi.budget_item_id = bi.id
    WHERE bpi.id = p_budget_period_item_id;

    -- Get the first budget period start date 
    SELECT MIN(start_date) INTO first_budget_period_start_date FROM budget_period;

    -- For ALL items (envelope and monthly), show period-specific actual amounts only
    -- EXCLUDE split parent transactions (is_split_parent = true) to avoid double-counting
    -- Include child transactions (parent_transaction_id IS NOT NULL) in the sum
    SELECT COALESCE(SUM(amount), 0.00) INTO actual_amount
    FROM transactions
    WHERE budget_item_id = target_budget_item_id
      AND budget_period_id = target_budget_period_id  -- Period-specific
      AND type IN ('expense', 'income')
      AND transaction_date >= first_budget_period_start_date  -- Only transactions after envelope system started
      AND (is_split_parent IS NULL OR is_split_parent = false);  -- Exclude split parents

    RETURN actual_amount;
END;
$$;

CREATE OR REPLACE FUNCTION public.calculate_remaining_for_period_item(p_budget_period_item_id integer) RETURNS numeric
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
    budget_amount DECIMAL(12, 2) := 0.00;
    actual_amount DECIMAL(12, 2) := 0.00;
    remaining_amount DECIMAL(12, 2) := 0.00;
    target_budget_item_id INTEGER;
    target_start_date DATE;
    is_rollover_item BOOLEAN := false;
    is_income_item BOOLEAN := false;
    item_expense_type VARCHAR(50);
    first_budget_period_start_date DATE;
BEGIN
    -- Get the budget item, the period's first day, rollover flag, and expense_type for this budget period item
    SELECT bpi.budget_item_id, bp.start_date, bi.rollover, bi.expense_type
    INTO target_budget_item_id, target_start_date, is_rollover_item, item_expense_type
    FROM budget_period_items bpi
    JOIN budget_items bi ON bpi.budget_item_id = bi.id
    LEFT JOIN budget_period bp ON bp.id = bpi.budget_period_id
    WHERE bpi.id = p_budget_period_item_id;

    -- Determine if this is an income item based on budget item expense_type
    is_income_item := (item_expense_type = 'Income');

    -- Get the first budget period start date
    SELECT MIN(start_date) INTO first_budget_period_start_date FROM budget_period;

    IF is_rollover_item THEN
        -- For envelope items, calculate cumulative remaining:
        -- Sum all budget events (including starting_balance AND transfers) of the
        -- periods that start no later than this one (by date: ids follow creation order).
        -- An event's period is its period item's. The envelope's own period items
        -- give it for (nearly) every event; any other is looked up.
        WITH own_period_items AS (
            SELECT bpi.id, bp.start_date
              FROM budget_period_items bpi
              JOIN budget_period bp ON bp.id = bpi.budget_period_id
             WHERE bpi.budget_item_id = target_budget_item_id
        )
        SELECT COALESCE(SUM(
            CASE
                WHEN bpt.transaction_type IN ('add', 'move_in') THEN bpt.amount
                WHEN bpt.transaction_type IN ('remove', 'move_out') THEN -bpt.amount
                ELSE 0
            END
        ), 0.00) INTO budget_amount
        FROM budget_period_transactions bpt
        LEFT JOIN own_period_items own ON own.id = bpt.budget_period_item_id
        WHERE bpt.budget_item_id = target_budget_item_id
          AND bpt.type IN ('budget_update', 'starting_balance', 'transfer')  -- Include transfers
          AND COALESCE(own.start_date,
                       (SELECT bp.start_date
                          FROM budget_period_items bpi
                          JOIN budget_period bp ON bp.id = bpi.budget_period_id
                         WHERE bpi.id = bpt.budget_period_item_id)) <= target_start_date;

        -- For envelope items, sum all actual spending of the same periods
        SELECT COALESCE(SUM(t.amount), 0.00) INTO actual_amount
        FROM transactions t
        WHERE t.budget_item_id = target_budget_item_id
          AND t.type IN ('expense', 'income')
          AND t.transaction_date >= first_budget_period_start_date
          AND t.budget_period_id = ANY (ARRAY(
                SELECT bp.id FROM budget_period bp WHERE bp.start_date <= target_start_date));
    ELSE
        -- For monthly items, use period-specific amounts
        -- calculate_budget_for_period_item already includes the transfers
        budget_amount := calculate_budget_for_period_item(p_budget_period_item_id);
        actual_amount := calculate_actual_for_period_item(p_budget_period_item_id);
    END IF;

    -- Calculate remaining based on item type
    -- NOTE: We do NOT add transfers_amount separately because:
    -- - For monthly items: calculate_budget_for_period_item already includes transfers
    -- - For rollover items: budget_amount query above already includes transfers
    IF is_income_item THEN
        -- For income items: remaining = actual income - budgeted income
        remaining_amount := actual_amount - budget_amount;
    ELSE
        -- For expense items: remaining = budgeted amount + actual spending (negative)
        remaining_amount := budget_amount + actual_amount;
    END IF;

    RETURN remaining_amount;
END;
$$;

CREATE OR REPLACE FUNCTION public.calculate_remaining_for_period_items(p_budget_period_item_ids integer[]) RETURNS TABLE(budget_period_item_id integer, remaining numeric)
    LANGUAGE sql STABLE
    AS $$
    WITH targets AS MATERIALIZED (
        -- Each period item asked for: its item, its period's first day, and the item's kind.
        SELECT bpi.id, bpi.budget_item_id, bp.start_date, bi.rollover, bi.expense_type = 'Income' AS income
          FROM public.budget_period_items bpi
          JOIN public.budget_items bi ON bi.id = bpi.budget_item_id
          LEFT JOIN public.budget_period bp ON bp.id = bpi.budget_period_id
         WHERE bpi.id = ANY (p_budget_period_item_ids)
    ), envelopes AS MATERIALIZED (
        SELECT DISTINCT t.budget_item_id, t.income FROM targets t WHERE t.rollover
    ), event_sums AS MATERIALIZED (
        -- The envelopes' budget events, summed per period item they are filed under: one
        -- pass over their events, whatever the plan of what follows.
        SELECT bpt.budget_item_id, bpt.budget_period_item_id,
               SUM(CASE WHEN bpt.transaction_type IN ('add', 'move_in') THEN bpt.amount
                        WHEN bpt.transaction_type IN ('remove', 'move_out') THEN -bpt.amount
                        ELSE 0 END) AS amount
          FROM public.budget_period_transactions bpt
         WHERE bpt.budget_item_id = ANY (ARRAY(SELECT e.budget_item_id FROM envelopes e))
           AND bpt.type IN ('budget_update', 'starting_balance', 'transfer')
         GROUP BY bpt.budget_item_id, bpt.budget_period_item_id
    ), spending_sums AS MATERIALIZED (
        -- Their spending, summed per budget period, from the first period's start on: one
        -- pass over their transactions.
        SELECT t.budget_item_id, t.budget_period_id, SUM(t.amount) AS amount
          FROM public.transactions t
         WHERE t.budget_item_id = ANY (ARRAY(SELECT e.budget_item_id FROM envelopes e))
           AND t.type IN ('expense', 'income')
           AND t.transaction_date >= (SELECT min(fp.start_date) FROM public.budget_period fp)
         GROUP BY t.budget_item_id, t.budget_period_id
    ), entries AS (
        -- Each envelope's events by their period's first day (an event's period is its
        -- period item's), signed as they count toward its remaining ...
        SELECT es.budget_item_id, bp.start_date AS day,
               es.amount * CASE WHEN e.income THEN -1 ELSE 1 END AS amount,
               false AS is_target
          FROM event_sums es
          JOIN envelopes e ON e.budget_item_id = es.budget_item_id
          JOIN public.budget_period_items event_item ON event_item.id = es.budget_period_item_id
          JOIN public.budget_period bp ON bp.id = event_item.budget_period_id
        UNION ALL
        -- ... its spending by its period's first day ...
        SELECT ss.budget_item_id, bp.start_date, ss.amount, false
          FROM spending_sums ss
          JOIN public.budget_period bp ON bp.id = ss.budget_period_id
        UNION ALL
        -- ... and a row at each period item asked for, which adds nothing.
        SELECT t.budget_item_id, t.start_date, NULL, true
          FROM targets t
         WHERE t.rollover AND t.start_date IS NOT NULL
    ), running AS (
        -- The default RANGE frame takes a period item's row with every entry of its
        -- period's start day: everything of the periods starting no later than its own.
        SELECT DISTINCT e.budget_item_id, e.day,
               SUM(e.amount) OVER (PARTITION BY e.budget_item_id ORDER BY e.day) AS remaining,
               e.is_target
          FROM entries e
    )
    SELECT t.id,
           (CASE WHEN t.rollover IS NOT TRUE THEN public.calculate_remaining_for_period_item(t.id)
                 ELSE COALESCE(r.remaining, 0) END)::numeric(12, 2)
      FROM targets t
      LEFT JOIN running r ON r.is_target AND r.budget_item_id = t.budget_item_id AND r.day = t.start_date
$$;

DROP TRIGGER trigger_transactions_type_known ON public.transactions;

CREATE TRIGGER trigger_transactions_type_known BEFORE INSERT OR UPDATE OF type ON public.transactions FOR EACH ROW EXECUTE FUNCTION public.check_known_or_unchanged('type', 'income', 'expense', 'payment', 'transfer', 'starting balance', 'balance adjustment');
