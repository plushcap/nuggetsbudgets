-- Migration: a budget period item's figures together
-- Created: 2026-12-03T06:34:41.108Z
--
-- The Budget page, the notifications' budget facts and a budget item's history read each period
-- item's budget, actual and remaining. A monthly item's remaining is its budget and its actual
-- combined, so each of its lines worked both out twice: once for the page, and again inside
-- calculate_remaining_for_period_item. calculate_figures_for_period_items answers the three
-- together, each worked out once.
--
-- The remaining keeps one definition. How a budget and an actual make a remaining (an income's
-- is what came in less what was budgeted, an expense's what was budgeted plus what was spent,
-- which is negative) is period_item_remaining, which every remaining now combines with:
-- calculate_remaining_for_period_item for both kinds of item, calculate_remaining_for_period_items
-- for an envelope's running budget and spending, and calculate_figures_for_period_items for a
-- monthly item's budget and actual. The figures are what they were: only where the combining is
-- written changes, and the set function's envelope sums are kept apart as budget and spending,
-- where it signed each budget event by the item's kind and added them up as one.
--
-- Functions only: no table is touched.

CREATE FUNCTION public.period_item_remaining(p_budget numeric, p_actual numeric, p_income boolean) RETURNS numeric
    LANGUAGE sql IMMUTABLE
    AS $$
    SELECT (CASE WHEN p_income THEN p_actual - p_budget ELSE p_budget + p_actual END)::numeric(12, 2)
$$;

COMMENT ON FUNCTION public.period_item_remaining(numeric, numeric, boolean) IS 'A budget period item''s remaining from its budget and its actual: an income item''s (p_income) is its actual less its budget, any other''s its budget plus its actual (spending is negative). The one place the two are combined: calculate_remaining_for_period_item, calculate_remaining_for_period_items and calculate_figures_for_period_items all call it.';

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

    -- Calculate remaining based on item type (period_item_remaining)
    -- NOTE: We do NOT add transfers_amount separately because:
    -- - For monthly items: calculate_budget_for_period_item already includes transfers
    -- - For rollover items: budget_amount query above already includes transfers
    remaining_amount := public.period_item_remaining(budget_amount, actual_amount, is_income_item);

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
        SELECT DISTINCT t.budget_item_id FROM targets t WHERE t.rollover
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
        -- Each envelope's budget events by their period's first day (an event's period is its
        -- period item's) ...
        SELECT es.budget_item_id, bp.start_date AS day, es.amount AS budget, NULL::numeric AS actual,
               false AS is_target
          FROM event_sums es
          JOIN public.budget_period_items event_item ON event_item.id = es.budget_period_item_id
          JOIN public.budget_period bp ON bp.id = event_item.budget_period_id
        UNION ALL
        -- ... its spending by its period's first day ...
        SELECT ss.budget_item_id, bp.start_date, NULL, ss.amount, false
          FROM spending_sums ss
          JOIN public.budget_period bp ON bp.id = ss.budget_period_id
        UNION ALL
        -- ... and a row at each period item asked for, which adds nothing.
        SELECT t.budget_item_id, t.start_date, NULL, NULL, true
          FROM targets t
         WHERE t.rollover AND t.start_date IS NOT NULL
    ), running AS MATERIALIZED (
        -- The default RANGE frame takes a period item's row with every entry of its
        -- period's start day: everything of the periods starting no later than its own.
        -- Worked out once: with too few rows estimated for the targets (statistics taken while
        -- the tables were nearly empty), the join below became a nested loop that sorted and
        -- summed it again for every period item.
        SELECT DISTINCT e.budget_item_id, e.day,
               SUM(e.budget) OVER (PARTITION BY e.budget_item_id ORDER BY e.day) AS budget,
               SUM(e.actual) OVER (PARTITION BY e.budget_item_id ORDER BY e.day) AS actual,
               e.is_target
          FROM entries e
    )
    SELECT t.id,
           (CASE WHEN t.rollover IS NOT TRUE THEN public.calculate_remaining_for_period_item(t.id)
                 ELSE public.period_item_remaining(COALESCE(r.budget, 0), COALESCE(r.actual, 0), t.income) END)::numeric(12, 2)
      FROM targets t
      LEFT JOIN running r ON r.is_target AND r.budget_item_id = t.budget_item_id AND r.day = t.start_date
$$;

CREATE FUNCTION public.calculate_figures_for_period_items(p_budget_period_item_ids integer[]) RETURNS TABLE(budget_period_item_id integer, budget numeric, actual numeric, remaining numeric)
    LANGUAGE sql STABLE
    AS $$
    WITH items AS MATERIALIZED (
        -- Each period item asked for, with its budget and its actual, each worked out once.
        SELECT bpi.id, bi.rollover, bi.expense_type = 'Income' AS income,
               public.calculate_budget_for_period_item(bpi.id) AS budget,
               public.calculate_actual_for_period_item(bpi.id) AS actual
          FROM public.budget_period_items bpi
          JOIN public.budget_items bi ON bi.id = bpi.budget_item_id
         WHERE bpi.id = ANY (p_budget_period_item_ids)
    ), envelopes AS MATERIALIZED (
        -- An envelope's remaining runs on from its every period before: its whole history,
        -- summed in one pass for all of them.
        SELECT r.budget_period_item_id, r.remaining
          FROM public.calculate_remaining_for_period_items(ARRAY(SELECT i.id FROM items i WHERE i.rollover)) r
    )
    SELECT i.id, i.budget, i.actual,
           CASE WHEN i.rollover THEN (SELECT e.remaining FROM envelopes e WHERE e.budget_period_item_id = i.id)
                -- Any other item's is its own period's budget and actual, as
                -- calculate_remaining_for_period_item combines them.
                ELSE public.period_item_remaining(i.budget, i.actual, i.income) END
      FROM items i
$$;

COMMENT ON FUNCTION public.calculate_figures_for_period_items(integer[]) IS 'Each budget period item''s budget (calculate_budget_for_period_item), actual (calculate_actual_for_period_item) and remaining, the three worked out together: an envelope''s remaining from calculate_remaining_for_period_items, any other item''s from the budget and actual here (period_item_remaining), so each equals calculate_remaining_for_period_item. One row for each id that names a period item.';

-- === DOWN ===

-- The definitions of 20261123161712_savings_move.sql, which combined the budget and the actual in
-- each function; the figures are the same either way.

DROP FUNCTION public.calculate_figures_for_period_items(integer[]);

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

DROP FUNCTION public.period_item_remaining(numeric, numeric, boolean);
