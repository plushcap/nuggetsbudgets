-- Migration: goals out of the budget. A goal is its own record (goals), counting only the
-- balances of the accounts linked to it; nothing goal-type is left in budget_items
-- Created: 2026-11-23T22:39:42.000Z
--
-- Until now a savings goal was a budget item (expense_type 'Savings', type 'Goal') with a line
-- in every budget month: its budget counted in "Left this month", and it counted its linked
-- accounts' balances and its linked envelopes' remaining toward its target. Now:
--
--  - goals: one row per goal, with the goal's own fields (name, description, notes,
--    instructions, target_amount, target_date, monthly_amount, image_path, status). id is the
--    goal's former budget_items.id and uuid its former uuid, so links and URLs keep working. Its
--    ids come from budget_items_id_seq, the sequence its budget items had: a goal's id and a
--    budget item's never meet, so the rollback can give each goal its budget item row back by id.
--    An insert waits for a change of the tenant's time zone under way (wait_for_day_range_change),
--    as an account's does, since a goal's links are ranges of days.
--  - goal_accounts: budget_item_accounts renamed (its ids, uuids, created_at, day ranges, grants
--    and policy kept), its budget_item_id now goal_id, a key into goals. A link of an item that
--    isn't a goal (only data from before the goal pages can hold one) is archived and dropped.
--  - The goal-to-envelope links (goal_budget_items) are dropped: a goal counts only its accounts.
--  - attachments.goal_id: a goal's attachments move from budget_item_id to it.
--  - goal_history_archive: everything this deletes, a JSON row each with its kind, so the
--    rollback can restore it and a former filing can be looked up. A later release drops it.
--
-- Tenant by tenant, with the tenant set (set_config app.current_tenant_id): triggers that write
-- rows without a tenant_id need one (the transactions' auto tags), and every insert here names
-- tenant_id. For each tenant's goals, in this order (the foreign keys decide it):
--   1. the goals rows, from their budget items;
--   2. the archive: the budget items' rows, their period lines and budget events, the
--      transactions filed under them, their matching rules, alert tracking, usage history,
--      retirement spending rows, bill occurrences, notification links, tags and notes, the
--      envelope links, and the account links of items that aren't goals;
--   3. their transactions unfiled (budget_item_id cleared; the period stays): one in an account
--      linked to the goal on its date stays reviewed (the move into the goal's account is what
--      the goal now counts); any other in an open month, or in none, goes back to review (a
--      split child's parent does); one in a closed month stays reviewed;
--   4. their budget events deleted: of a budget move, only the goal's side, so the other item's
--      figures don't change (an event pointing at a deleted one loses only that pointer);
--   5. their period lines, matching rules, alert tracking, usage history, retirement spending
--      rows and bill occurrences deleted; their notifications keep no link to them;
--   6. their attachments moved to goal_id;
--   7. the account links of items that aren't goals dropped (the rest become goal_accounts);
--   8. the budget items deleted (delete_polymorphic_references then removes their tags and
--      notes, already archived), and the goal target and picture of an item that isn't a goal
--      (a goal changed to another kind kept them) archived, as the columns go;
--   9. a Savings item that isn't a goal becomes an Expense item of the same type, and a type
--      'Goal' item that isn't a Savings one becomes Monthly. Every month, closed ones included, is
--      counted again by the new kind: a Savings Envelope keeps its figures (both kinds take its
--      budget off "Left"); a Savings Monthly line is counted by its actual, not its budget (and,
--      with subtype Fixed, what it has left counts as a bill still to pay); a Savings item of any
--      other type (Fixed, none, ...) counts in no total, as an Expense of that type doesn't; a
--      'Goal'-type expense, which no total counted, is counted as a Monthly one.
-- Each tenant's counts go to the log (RAISE NOTICE, at debug), and a WARNING, which the backend
-- logs at warn, says for any tenant whose months or items it changed what it moved and what it
-- dropped or changed rather than moved (budget lines and events, tags, notes, envelope links, a
-- goal's auto tag, category or merchant, filings sent back to review, links and kinds of items
-- that aren't goals).
--
-- It never refuses or fails on data: restoring an older backup runs it again.
--
-- This restates closed months: their goal lines and goal budgets are deleted, so each closed
-- month's "Left this month" rises by what it budgeted to goals, and the kind changes of step 9
-- restate them as that step says. A closed month's saved close-out statement keeps the figures it
-- saved (its "since close" shows the difference). It is done once, here, deliberately, as the
-- owner; the services keep closed months read-only and an item's kind fixed once it has history.

-- What the old goals needed and nothing reads any more.
DROP TRIGGER trigger_budget_items_goal_waits_for_day_range_change ON public.budget_items;
DROP FUNCTION public.goal_waits_for_day_range_change();
-- A budget item has no day ranges now: only a goal's links and an account's hidden days do.
DROP TRIGGER trigger_budget_items_wait_for_day_range_change ON public.budget_items;
COMMENT ON FUNCTION public.wait_for_day_range_change() IS 'A new goal or account waits for a change of its tenant''s time zone under way, which then sees it.';

-- Goals ----------------------------------------------------------------------------------

CREATE TABLE public.goals (
    id integer DEFAULT nextval('public.budget_items_id_seq'::regclass) NOT NULL,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    notes text,
    instructions text,
    target_amount numeric(12,2),
    target_date date,
    monthly_amount numeric(12,2),
    image_path character varying(500),
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT goals_pkey PRIMARY KEY (id),
    CONSTRAINT goals_uuid_key UNIQUE (uuid),
    CONSTRAINT goals_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT goals_status_check CHECK (((status)::text = ANY (ARRAY[('active'::character varying)::text, ('completed'::character varying)::text, ('paused'::character varying)::text, ('archived'::character varying)::text]))),
    CONSTRAINT goals_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)
);

COMMENT ON TABLE public.goals IS 'A savings goal: a target the balances of the accounts linked to it (goal_accounts) grow toward. Not part of the budget.';
COMMENT ON COLUMN public.goals.id IS 'From budget_items_id_seq, so a goal''s id is never a budget item''s (a goal made before this table keeps its former budget item id).';
COMMENT ON COLUMN public.goals.instructions IS 'Free-form instructions/context for AI agents. Distinct from user-facing notes.';
COMMENT ON COLUMN public.goals.target_amount IS 'The amount to reach; NULL for a goal made without one.';
COMMENT ON COLUMN public.goals.target_date IS 'The day to reach it by; NULL for a goal made without one.';
COMMENT ON COLUMN public.goals.monthly_amount IS 'What the household plans to add each month, for the projection; NULL for no plan.';
COMMENT ON COLUMN public.goals.image_path IS 'The goal''s picture: an /api/images/<uuid> URL.';

ALTER TABLE public.goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goals FORCE ROW LEVEL SECURITY;
CREATE POLICY goals_tenant_isolation ON public.goals
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.goals TO nuggets_app;
CREATE TRIGGER update_goals_updated_at BEFORE UPDATE ON public.goals
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER trigger_goals_wait_for_day_range_change BEFORE INSERT ON public.goals
    FOR EACH ROW EXECUTE FUNCTION public.wait_for_day_range_change();

-- The archive ---------------------------------------------------------------------------

CREATE TABLE public.goal_history_archive (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    kind character varying(40) NOT NULL,
    goal_id integer,
    source_id integer,
    row_data jsonb NOT NULL,
    archived_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT goal_history_archive_uuid_key UNIQUE (uuid),
    CONSTRAINT goal_history_archive_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)
);

CREATE INDEX idx_goal_history_archive_kind ON public.goal_history_archive USING btree (tenant_id, kind, goal_id);

COMMENT ON TABLE public.goal_history_archive IS 'What moving goals out of the budget deleted or changed, a JSON row each, kept so a rollback can restore it. Written once by that migration; a later release drops it.';
COMMENT ON COLUMN public.goal_history_archive.kind IS 'What row_data is: goal_item (the goal''s budget item), period_line, event, event_link, filing, review_status, rule, rule_ref (another transaction''s pointer at a goal''s rule), usage_history, alert_tracking, notification, retirement_spending_item, bill_occurrence, bill_occurrence_transaction, tagging, annotation, envelope_link, account_link, attachment, item_kind (a budget item whose kind was changed) or item_goal_fields (the goal target and picture of a budget item that isn''t a goal).';
COMMENT ON COLUMN public.goal_history_archive.goal_id IS 'The goal the row belonged to (its former budget item id); NULL for one that belonged to no goal.';
COMMENT ON COLUMN public.goal_history_archive.source_id IS 'The id the row had in its own table.';

ALTER TABLE public.goal_history_archive ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goal_history_archive FORCE ROW LEVEL SECURITY;
CREATE POLICY goal_history_archive_tenant_isolation ON public.goal_history_archive
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.goal_history_archive TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.goal_history_archive_id_seq TO nuggets_app;

-- A goal's attachments ------------------------------------------------------------------

ALTER TABLE public.attachments ADD COLUMN goal_id integer;
ALTER TABLE public.attachments DROP CONSTRAINT attachments_has_relationship;
ALTER TABLE public.attachments ADD CONSTRAINT attachments_has_relationship CHECK (((budget_item_id IS NOT NULL) OR (transaction_id IS NOT NULL) OR (merchant_id IS NOT NULL) OR (holding_event_id IS NOT NULL) OR (paycheck_id IS NOT NULL) OR (goal_id IS NOT NULL)));
ALTER TABLE public.attachments
    ADD CONSTRAINT attachments_goal_id_fkey FOREIGN KEY (tenant_id, goal_id) REFERENCES public.goals(tenant_id, id) ON DELETE RESTRICT;
CREATE INDEX idx_attachments_goal_id ON public.attachments USING btree (goal_id);

-- The account links stop pointing at budget items: deleting a goal's budget item below must
-- not take its links with it (the key cascaded). They point at goals once the rows are moved.
ALTER TABLE public.budget_item_accounts DROP CONSTRAINT budget_item_accounts_budget_item_id_fkey;

-- The data, tenant by tenant ------------------------------------------------------------

DO $$
DECLARE
    tenant integer;
    goal_ids integer[];
    line_ids integer[];
    event_ids integer[];
    alert_ids integer[];
    bill_ids integer[];
    n_goals integer;
    n_account_links integer;
    n_account_links_dropped integer;
    n_envelope_links integer;
    n_envelope_links_open integer;
    n_filed integer;
    n_kept_reviewed integer;
    n_to_review integer;
    n_events integer;
    n_moves integer;
    n_event_links integer;
    n_lines integer;
    n_rules integer;
    n_alerts integer;
    n_usage integer;
    n_retirement integer;
    n_bills integer;
    n_notifications integer;
    n_attachments integer;
    n_tags integer;
    n_notes integer;
    n_auto_tag integer;
    n_category integer;
    n_merchant integer;
    n_savings_items integer;
    n_goal_type_items integer;
    n_item_goal_fields integer;
BEGIN
    FOR tenant IN SELECT id FROM public.tenants ORDER BY id LOOP
        PERFORM set_config('app.current_tenant_id', tenant::text, true);

        -- 1. The goals, from their budget items.
        INSERT INTO public.goals (id, uuid, tenant_id, name, description, notes, instructions, target_amount, target_date,
                                  monthly_amount, image_path, status, created_at, updated_at)
        SELECT bi.id, bi.uuid, bi.tenant_id, bi.name, bi.description, bi.notes, bi.instructions, bi.goal_target_amount,
               bi.goal_target_date, NULLIF(bi.default_budget_amount, 0), bi.image_path, COALESCE(bi.status, 'active'),
               bi.created_at, COALESCE(bi.updated_at, bi.created_at)
          FROM public.budget_items bi
         WHERE bi.tenant_id = tenant AND bi.expense_type = 'Savings' AND bi.type = 'Goal'
         ORDER BY bi.id;
        GET DIAGNOSTICS n_goals = ROW_COUNT;

        SELECT COALESCE(array_agg(g.id ORDER BY g.id), '{}') INTO goal_ids FROM public.goals g WHERE g.tenant_id = tenant;
        SELECT COALESCE(array_agg(bpi.id ORDER BY bpi.id), '{}') INTO line_ids
          FROM public.budget_period_items bpi WHERE bpi.tenant_id = tenant AND bpi.budget_item_id = ANY (goal_ids);
        SELECT COALESCE(array_agg(bpt.id ORDER BY bpt.id), '{}') INTO event_ids
          FROM public.budget_period_transactions bpt
         WHERE bpt.tenant_id = tenant AND (bpt.budget_item_id = ANY (goal_ids) OR bpt.budget_period_item_id = ANY (line_ids));
        SELECT COALESCE(array_agg(bat.id ORDER BY bat.id), '{}') INTO alert_ids
          FROM public.budget_alert_tracking bat
         WHERE bat.tenant_id = tenant AND (bat.budget_item_id = ANY (goal_ids) OR bat.budget_period_item_id = ANY (line_ids));
        SELECT COALESCE(array_agg(bo.id ORDER BY bo.id), '{}') INTO bill_ids
          FROM public.bill_occurrences bo WHERE bo.tenant_id = tenant AND bo.budget_item_id = ANY (goal_ids);

        -- 2. The archive.
        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'goal_item', bi.id, bi.id, to_jsonb(bi)
          FROM public.budget_items bi WHERE bi.tenant_id = tenant AND bi.id = ANY (goal_ids) ORDER BY bi.id;

        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'period_line', bpi.budget_item_id, bpi.id, to_jsonb(bpi)
          FROM public.budget_period_items bpi WHERE bpi.tenant_id = tenant AND bpi.id = ANY (line_ids) ORDER BY bpi.id;
        GET DIAGNOSTICS n_lines = ROW_COUNT;

        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'event', COALESCE(bpt.budget_item_id, bpi.budget_item_id), bpt.id, to_jsonb(bpt)
          FROM public.budget_period_transactions bpt
          LEFT JOIN public.budget_period_items bpi ON bpi.id = bpt.budget_period_item_id
         WHERE bpt.tenant_id = tenant AND bpt.id = ANY (event_ids) ORDER BY bpt.id;
        GET DIAGNOSTICS n_events = ROW_COUNT;
        SELECT count(*) INTO n_moves FROM public.budget_period_transactions bpt WHERE bpt.id = ANY (event_ids) AND bpt.type = 'transfer';

        -- Another item's event that points at a goal's (the other side of a budget move): only
        -- the pointer goes, and is kept here.
        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'event_link', NULL, bpt.id, jsonb_build_object('related_transaction_id', bpt.related_transaction_id)
          FROM public.budget_period_transactions bpt
         WHERE bpt.tenant_id = tenant AND bpt.related_transaction_id = ANY (event_ids) AND bpt.id <> ALL (event_ids)
         ORDER BY bpt.id;
        GET DIAGNOSTICS n_event_links = ROW_COUNT;

        -- The filings: each transaction filed under a goal, and whether it stays reviewed.
        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'filing', t.budget_item_id, t.id,
               jsonb_build_object(
                   'uuid', t.uuid,
                   'budget_item_id', t.budget_item_id,
                   'budget_period_id', t.budget_period_id,
                   'budget_period_item_id', t.budget_period_item_id,
                   'review_status', t.review_status,
                   'budget_matching_method', t.budget_matching_method,
                   'budget_matching_rule_id', t.budget_matching_rule_id,
                   'budget_matching_confidence', t.budget_matching_confidence,
                   'parent_transaction_id', t.parent_transaction_id,
                   'in_goal_account', EXISTS (
                       SELECT 1 FROM public.budget_item_accounts l
                        WHERE l.tenant_id = tenant AND l.budget_item_id = t.budget_item_id AND l.account_id = t.account_id
                          AND l.valid_from <= t.transaction_date AND (l.valid_to IS NULL OR t.transaction_date < l.valid_to)),
                   'in_closed_period', EXISTS (
                       SELECT 1 FROM public.budget_period p WHERE p.id = t.budget_period_id AND p.closed_at IS NOT NULL))
          FROM public.transactions t
         WHERE t.tenant_id = tenant AND t.budget_item_id = ANY (goal_ids)
         ORDER BY t.id;
        GET DIAGNOSTICS n_filed = ROW_COUNT;
        SELECT count(*) INTO n_kept_reviewed
          FROM public.goal_history_archive a
         WHERE a.tenant_id = tenant AND a.kind = 'filing'
           AND ((a.row_data ->> 'in_goal_account')::boolean OR (a.row_data ->> 'in_closed_period')::boolean);

        -- The rows that go back to review (a split child's parent), with the status each had.
        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'review_status', NULL, r.id, jsonb_build_object('review_status', r.review_status)
          FROM public.transactions r
         WHERE r.tenant_id = tenant AND r.review_status = 'reviewed'
           AND r.id IN (SELECT COALESCE((a.row_data ->> 'parent_transaction_id')::integer, a.source_id)
                          FROM public.goal_history_archive a
                         WHERE a.tenant_id = tenant AND a.kind = 'filing'
                           AND NOT (a.row_data ->> 'in_goal_account')::boolean
                           AND NOT (a.row_data ->> 'in_closed_period')::boolean)
         ORDER BY r.id;
        GET DIAGNOSTICS n_to_review = ROW_COUNT;

        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'rule', r.budget_item_id, r.id, to_jsonb(r)
          FROM public.budget_item_matching_rules r WHERE r.tenant_id = tenant AND r.budget_item_id = ANY (goal_ids) ORDER BY r.id;
        GET DIAGNOSTICS n_rules = ROW_COUNT;

        -- A transaction filed under another item that still names a goal's rule (re-filed after an
        -- import matched it): the key sets that to NULL when the rule goes.
        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'rule_ref', r.budget_item_id, t.id, jsonb_build_object('budget_matching_rule_id', t.budget_matching_rule_id)
          FROM public.transactions t
          JOIN public.budget_item_matching_rules r ON r.id = t.budget_matching_rule_id
         WHERE t.tenant_id = tenant AND r.budget_item_id = ANY (goal_ids)
           AND (t.budget_item_id IS NULL OR t.budget_item_id <> ALL (goal_ids))
         ORDER BY t.id;

        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'usage_history', u.budget_item_id, u.id, to_jsonb(u)
          FROM public.budget_item_usage_history u WHERE u.tenant_id = tenant AND u.budget_item_id = ANY (goal_ids) ORDER BY u.id;
        GET DIAGNOSTICS n_usage = ROW_COUNT;

        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'alert_tracking', bat.budget_item_id, bat.id, to_jsonb(bat)
          FROM public.budget_alert_tracking bat WHERE bat.tenant_id = tenant AND bat.id = ANY (alert_ids) ORDER BY bat.id;
        GET DIAGNOSTICS n_alerts = ROW_COUNT;

        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'notification', n.related_budget_item_id, n.id,
               jsonb_build_object('related_budget_item_id', n.related_budget_item_id, 'related_alert_tracking_id', n.related_alert_tracking_id)
          FROM public.notifications n
         WHERE n.tenant_id = tenant AND (n.related_budget_item_id = ANY (goal_ids) OR n.related_alert_tracking_id = ANY (alert_ids))
         ORDER BY n.id;
        GET DIAGNOSTICS n_notifications = ROW_COUNT;

        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'retirement_spending_item', rsi.budget_item_id, rsi.id, to_jsonb(rsi)
          FROM public.retirement_spending_items rsi WHERE rsi.tenant_id = tenant AND rsi.budget_item_id = ANY (goal_ids) ORDER BY rsi.id;
        GET DIAGNOSTICS n_retirement = ROW_COUNT;

        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'bill_occurrence', bo.budget_item_id, bo.id, to_jsonb(bo)
          FROM public.bill_occurrences bo WHERE bo.tenant_id = tenant AND bo.id = ANY (bill_ids) ORDER BY bo.id;
        GET DIAGNOSTICS n_bills = ROW_COUNT;
        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'bill_occurrence_transaction', bo.budget_item_id, bot.id, to_jsonb(bot)
          FROM public.bill_occurrence_transactions bot
          JOIN public.bill_occurrences bo ON bo.id = bot.bill_occurrence_id
         WHERE bot.tenant_id = tenant AND bot.bill_occurrence_id = ANY (bill_ids) ORDER BY bot.id;

        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'tagging', tg.taggable_id, tg.id, to_jsonb(tg)
          FROM public.taggings tg
         WHERE tg.tenant_id = tenant AND tg.taggable_type = 'budget_item' AND tg.taggable_id = ANY (goal_ids) ORDER BY tg.id;
        GET DIAGNOSTICS n_tags = ROW_COUNT;

        -- Notes on a goal or on one of its period lines, threads in id order (a reply after its parent).
        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'annotation',
               CASE WHEN an.subject_type = 'budget_item' THEN an.subject_id
                    ELSE (SELECT bpi.budget_item_id FROM public.budget_period_items bpi WHERE bpi.id = an.subject_id) END,
               an.id, to_jsonb(an)
          FROM public.annotations an
         WHERE an.tenant_id = tenant
           AND ((an.subject_type = 'budget_item' AND an.subject_id = ANY (goal_ids))
                OR (an.subject_type = 'budget_period_item' AND an.subject_id = ANY (line_ids)))
         ORDER BY an.id;
        GET DIAGNOSTICS n_notes = ROW_COUNT;

        -- Every envelope link goes: the table is dropped below.
        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'envelope_link', gbi.goal_id, gbi.id, to_jsonb(gbi)
          FROM public.goal_budget_items gbi WHERE gbi.tenant_id = tenant ORDER BY gbi.id;
        GET DIAGNOSTICS n_envelope_links = ROW_COUNT;
        SELECT count(*) INTO n_envelope_links_open FROM public.goal_budget_items gbi WHERE gbi.tenant_id = tenant AND gbi.valid_to IS NULL;

        -- An account link of an item that isn't a goal can't point at a goal: it goes.
        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'account_link', NULL, l.id, to_jsonb(l)
          FROM public.budget_item_accounts l WHERE l.tenant_id = tenant AND l.budget_item_id <> ALL (goal_ids) ORDER BY l.id;
        GET DIAGNOSTICS n_account_links_dropped = ROW_COUNT;
        SELECT count(*) INTO n_account_links FROM public.budget_item_accounts l WHERE l.tenant_id = tenant AND l.budget_item_id = ANY (goal_ids);

        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'attachment', at.budget_item_id, at.id, jsonb_build_object('budget_item_id', at.budget_item_id)
          FROM public.attachments at WHERE at.tenant_id = tenant AND at.budget_item_id = ANY (goal_ids) ORDER BY at.id;
        GET DIAGNOSTICS n_attachments = ROW_COUNT;

        SELECT count(*) FILTER (WHERE bi.transaction_auto_tag_id IS NOT NULL),
               count(*) FILTER (WHERE bi.category_id IS NOT NULL),
               count(*) FILTER (WHERE bi.merchant_id IS NOT NULL)
          INTO n_auto_tag, n_category, n_merchant
          FROM public.budget_items bi WHERE bi.tenant_id = tenant AND bi.id = ANY (goal_ids);

        -- 3. Their transactions unfiled; the ones that aren't moves into the goal's own
        --    accounts, or in a closed month, back to review.
        UPDATE public.transactions t
           SET review_status = 'needs review'
          FROM public.goal_history_archive a
         WHERE a.tenant_id = tenant AND a.kind = 'review_status' AND t.id = a.source_id AND t.tenant_id = tenant;
        UPDATE public.transactions t
           SET budget_item_id = NULL
         WHERE t.tenant_id = tenant AND t.budget_item_id = ANY (goal_ids);

        -- 4. Their budget events: an event of another item that points at one keeps only itself.
        UPDATE public.budget_period_transactions bpt
           SET related_transaction_id = NULL
         WHERE bpt.tenant_id = tenant AND bpt.related_transaction_id = ANY (event_ids) AND bpt.id <> ALL (event_ids);
        DELETE FROM public.budget_period_transactions bpt WHERE bpt.tenant_id = tenant AND bpt.id = ANY (event_ids);

        -- 5. Their period lines (their alert tracking with them), and what else names them.
        DELETE FROM public.budget_alert_tracking bat WHERE bat.tenant_id = tenant AND bat.id = ANY (alert_ids);
        DELETE FROM public.budget_period_items bpi WHERE bpi.tenant_id = tenant AND bpi.id = ANY (line_ids);
        DELETE FROM public.budget_item_matching_rules r WHERE r.tenant_id = tenant AND r.budget_item_id = ANY (goal_ids);
        DELETE FROM public.budget_item_usage_history u WHERE u.tenant_id = tenant AND u.budget_item_id = ANY (goal_ids);
        DELETE FROM public.retirement_spending_items rsi WHERE rsi.tenant_id = tenant AND rsi.budget_item_id = ANY (goal_ids);
        DELETE FROM public.bill_occurrences bo WHERE bo.tenant_id = tenant AND bo.id = ANY (bill_ids);
        UPDATE public.notifications n
           SET related_budget_item_id = NULL
         WHERE n.tenant_id = tenant AND n.related_budget_item_id = ANY (goal_ids);

        -- 6. Their attachments.
        UPDATE public.attachments at
           SET goal_id = at.budget_item_id, budget_item_id = NULL
         WHERE at.tenant_id = tenant AND at.budget_item_id = ANY (goal_ids);

        -- 7. The account links of items that aren't goals.
        DELETE FROM public.budget_item_accounts l WHERE l.tenant_id = tenant AND l.budget_item_id <> ALL (goal_ids);

        -- 8. The goals' budget items (and, by delete_polymorphic_references, their tags and notes).
        DELETE FROM public.budget_items bi WHERE bi.tenant_id = tenant AND bi.id = ANY (goal_ids);

        -- What only goals used, on an item that isn't one (a goal changed to another kind kept
        -- them): the columns are dropped below, so they are kept here.
        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'item_goal_fields', NULL, bi.id,
               jsonb_build_object('goal_target_amount', bi.goal_target_amount, 'goal_target_date', bi.goal_target_date,
                                  'image_path', bi.image_path)
          FROM public.budget_items bi
         WHERE bi.tenant_id = tenant
           AND (bi.goal_target_amount IS NOT NULL OR bi.goal_target_date IS NOT NULL OR bi.image_path IS NOT NULL)
         ORDER BY bi.id;
        GET DIAGNOSTICS n_item_goal_fields = ROW_COUNT;

        -- 9. The kinds that are gone: Savings, and a type 'Goal' on an item that isn't a goal.
        INSERT INTO public.goal_history_archive (tenant_id, kind, goal_id, source_id, row_data)
        SELECT tenant, 'item_kind', NULL, bi.id, jsonb_build_object('expense_type', bi.expense_type, 'type', bi.type)
          FROM public.budget_items bi
         WHERE bi.tenant_id = tenant AND (bi.expense_type = 'Savings' OR bi.type = 'Goal')
         ORDER BY bi.id;
        SELECT count(*) FILTER (WHERE bi.expense_type = 'Savings'), count(*) FILTER (WHERE bi.type = 'Goal')
          INTO n_savings_items, n_goal_type_items
          FROM public.budget_items bi WHERE bi.tenant_id = tenant AND (bi.expense_type = 'Savings' OR bi.type = 'Goal');
        UPDATE public.budget_items bi
           SET expense_type = CASE WHEN bi.expense_type = 'Savings' THEN 'Expense' ELSE bi.expense_type END,
               type = CASE WHEN bi.type = 'Goal' THEN 'Monthly' ELSE bi.type END
         WHERE bi.tenant_id = tenant AND (bi.expense_type = 'Savings' OR bi.type = 'Goal');

        IF n_goals + n_account_links_dropped + n_envelope_links + n_savings_items + n_goal_type_items + n_item_goal_fields > 0 THEN
            RAISE NOTICE 'Goals out of the budget, tenant %: % goal(s) moved with % account link(s); % budget event(s) deleted (% the goal''s side of a budget move, % other event(s) unlinked from one), % period line(s) deleted',
                tenant, n_goals, n_account_links, n_events, n_moves, n_event_links, n_lines;
            RAISE NOTICE 'Goals out of the budget, tenant %: % transaction(s) unfiled (% kept reviewed, % row(s) back to review); % matching rule(s), % alert(s), % usage row(s), % retirement spending row(s) and % bill occurrence(s) deleted; % notification(s) unlinked; % attachment(s) moved to the goal',
                tenant, n_filed, n_kept_reviewed, n_to_review, n_rules, n_alerts, n_usage, n_retirement, n_bills, n_notifications, n_attachments;
            RAISE NOTICE 'Goals out of the budget, tenant %: % envelope link(s) dropped (% open); % tag link(s) and % note(s) dropped; an auto tag dropped from % goal(s), a category from %, a merchant from %; % account link(s) and the goal fields of % item(s) that aren''t goals dropped; % Savings item(s) made Expense, % Goal-type item(s) made Monthly',
                tenant, n_envelope_links, n_envelope_links_open, n_tags, n_notes, n_auto_tag, n_category, n_merchant, n_account_links_dropped, n_item_goal_fields, n_savings_items, n_goal_type_items;
        END IF;
        IF n_goals + n_tags + n_notes + n_envelope_links + n_auto_tag + n_category + n_merchant + n_to_review + n_account_links_dropped
           + n_item_goal_fields + n_savings_items + n_goal_type_items > 0 THEN
            RAISE WARNING 'Goals out of the budget, tenant %: % goal(s) moved, with % budget line(s) and % budget event(s) deleted and % transaction(s) unfiled; dropped % tag link(s), % note(s) and % envelope link(s), an auto tag from % goal(s), a category from % and a merchant from %; sent % transaction(s) back to review; dropped % account link(s) and the goal fields of % item(s) that aren''t goals; changed % Savings item(s) to Expense and % Goal-type item(s) to Monthly. Each is kept in goal_history_archive.',
                tenant, n_goals, n_lines, n_events, n_filed, n_tags, n_notes, n_envelope_links, n_auto_tag, n_category, n_merchant, n_to_review,
                n_account_links_dropped, n_item_goal_fields, n_savings_items, n_goal_type_items;
        END IF;
    END LOOP;
    PERFORM set_config('app.current_tenant_id', '', true);
END;
$$;

-- Goal accounts: budget_item_accounts renamed, its key into goals -----------------------

DROP TABLE public.goal_budget_items;

ALTER TABLE public.budget_item_accounts RENAME TO goal_accounts;
ALTER TABLE public.goal_accounts RENAME COLUMN budget_item_id TO goal_id;
ALTER SEQUENCE public.budget_item_accounts_id_seq RENAME TO goal_accounts_id_seq;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT budget_item_accounts_pkey TO goal_accounts_pkey;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT budget_item_accounts_uuid_key TO goal_accounts_uuid_key;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT budget_item_accounts_valid_range_check TO goal_accounts_valid_range_check;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT budget_item_accounts_account_id_fkey TO goal_accounts_account_id_fkey;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT budget_item_accounts_tenant_fk TO goal_accounts_tenant_fk;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT budget_item_accounts_created_at_not_null TO goal_accounts_created_at_not_null;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT budget_item_accounts_tenant_id_not_null TO goal_accounts_tenant_id_not_null;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT budget_item_accounts_valid_from_not_null TO goal_accounts_valid_from_not_null;
ALTER INDEX public.idx_budget_item_accounts_account_id RENAME TO idx_goal_accounts_account_id;
-- The two indexes on the renamed column are made again: an index keeps the name a column had when
-- it was made, so a renamed one would differ from the same index made fresh (a restored backup's).
DROP INDEX public.budget_item_accounts_open_link_key;
DROP INDEX public.idx_budget_item_accounts_lookup;
CREATE UNIQUE INDEX goal_accounts_open_link_key ON public.goal_accounts USING btree (tenant_id, goal_id, account_id) WHERE (valid_to IS NULL);
CREATE INDEX idx_goal_accounts_lookup ON public.goal_accounts USING btree (goal_id, account_id);
ALTER POLICY budget_item_accounts_tenant_isolation ON public.goal_accounts RENAME TO goal_accounts_tenant_isolation;
ALTER TABLE public.goal_accounts
    ADD CONSTRAINT goal_accounts_goal_id_fkey FOREIGN KEY (tenant_id, goal_id) REFERENCES public.goals(tenant_id, id) ON DELETE CASCADE;

COMMENT ON TABLE public.goal_accounts IS 'The accounts a goal counts, each over a range of days: the goal''s progress is their balances.';
COMMENT ON COLUMN public.goal_accounts.created_at IS 'When the link was made (answered as associated_at).';

-- What only goals used on budget_items --------------------------------------------------

DROP INDEX public.idx_budget_items_expense_type_savings;
DROP INDEX public.idx_budget_items_goal_target_date;
ALTER TABLE public.budget_items DROP COLUMN goal_target_amount;
ALTER TABLE public.budget_items DROP COLUMN goal_target_date;
ALTER TABLE public.budget_items DROP COLUMN image_path;

DROP TRIGGER trigger_budget_items_expense_type_known ON public.budget_items;
CREATE TRIGGER trigger_budget_items_expense_type_known BEFORE INSERT OR UPDATE OF expense_type ON public.budget_items FOR EACH ROW EXECUTE FUNCTION public.check_known_or_unchanged('expense_type', 'Expense', 'Income', 'Transfer', 'Transfer: Payment');
COMMENT ON COLUMN public.budget_items.status IS 'active, completed, paused or archived';

-- === DOWN ===

-- Goals become budget items again (Savings, type Goal), each by its id and uuid, with the fields
-- its budget item had (the archive's copy) and the goal's own as they are now. What the archive
-- holds is put back, tenant by tenant: the period lines and budget events (a budget move's goal
-- side, and the pointer to it), the filings (on a transaction filed under nothing since; its
-- review status too, while it still needs review), the matching rules, alert tracking, usage
-- history, retirement spending rows, bill occurrences, notification links, tags, notes, the
-- envelope links and the account links of items that weren't goals; the attachments move back,
-- an item whose kind was changed gets it back while it still has the kind it was given, and an
-- item that wasn't a goal gets back its goal target and picture.
--
-- What can't come back: a goal's budget in a month made after the migration. A goal gets a $0.00
-- line, with no budget, in each open month it would have had one in (as reopening a month gives
-- an item made while it was closed): the months made since, and every open month for a goal made
-- since. A row that
-- can't be put back (what it names was deleted since, or its key is taken) is left out and
-- counted (a WARNING): an envelope link whose envelope was deleted since, say. The picture of an
-- item that wasn't a goal comes back as its path only: no page showed it, nothing kept it, and the
-- retention job deletes an image nothing names. The budget items' goal columns come back at the
-- end of the table, not where they were.

ALTER TABLE public.budget_items ADD COLUMN goal_target_amount numeric(12,2);
ALTER TABLE public.budget_items ADD COLUMN goal_target_date date;
ALTER TABLE public.budget_items ADD COLUMN image_path character varying(500);
COMMENT ON COLUMN public.budget_items.goal_target_amount IS 'For a Savings goal: the amount to reach';
COMMENT ON COLUMN public.budget_items.goal_target_date IS 'For a Savings goal: the date to reach it by';
COMMENT ON COLUMN public.budget_items.image_path IS 'Optional image shown for the item (mostly goals)';
CREATE INDEX idx_budget_items_expense_type_savings ON public.budget_items USING btree (expense_type) WHERE ((expense_type)::text = 'Savings'::text);
CREATE INDEX idx_budget_items_goal_target_date ON public.budget_items USING btree (goal_target_date) WHERE (goal_target_date IS NOT NULL);
COMMENT ON COLUMN public.budget_items.status IS 'active, completed, paused or archived (used mostly by goals)';

DROP TRIGGER trigger_budget_items_expense_type_known ON public.budget_items;
CREATE TRIGGER trigger_budget_items_expense_type_known BEFORE INSERT OR UPDATE OF expense_type ON public.budget_items FOR EACH ROW EXECUTE FUNCTION public.check_known_or_unchanged('expense_type', 'Expense', 'Income', 'Savings', 'Transfer', 'Transfer: Payment');

CREATE TRIGGER trigger_budget_items_wait_for_day_range_change BEFORE INSERT ON public.budget_items FOR EACH ROW EXECUTE FUNCTION public.wait_for_day_range_change();
COMMENT ON FUNCTION public.wait_for_day_range_change() IS 'A new budget item or account waits for a change of its tenant''s time zone under way, which then sees it.';

-- The envelope links' table, as it was.
CREATE TABLE public.goal_budget_items (
    id integer NOT NULL,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    goal_id integer NOT NULL,
    budget_item_id integer NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    valid_from date DEFAULT public.app_today() NOT NULL,
    valid_to date,
    CONSTRAINT goal_budget_items_valid_range_check CHECK (((valid_to IS NULL) OR (valid_to > valid_from)))
);
ALTER TABLE ONLY public.goal_budget_items FORCE ROW LEVEL SECURITY;
COMMENT ON TABLE public.goal_budget_items IS 'Junction table linking goal budget items to other envelope budget items for total tracking';
COMMENT ON COLUMN public.goal_budget_items.goal_id IS 'The goal: a budget_items row with expense_type = ''Savings''';
COMMENT ON COLUMN public.goal_budget_items.valid_from IS 'The first day (in the tenant''s time zone) the goal counts the envelope: the day it was linked.';
COMMENT ON COLUMN public.goal_budget_items.valid_to IS 'The day the link was removed, from which the goal no longer counts the envelope; NULL while it is linked.';
CREATE SEQUENCE public.goal_budget_items_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.goal_budget_items_id_seq OWNED BY public.goal_budget_items.id;
ALTER TABLE ONLY public.goal_budget_items ALTER COLUMN id SET DEFAULT nextval('public.goal_budget_items_id_seq'::regclass);
ALTER TABLE ONLY public.goal_budget_items ADD CONSTRAINT goal_budget_items_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.goal_budget_items ADD CONSTRAINT goal_budget_items_uuid_key UNIQUE (uuid);
CREATE UNIQUE INDEX goal_budget_items_open_link_key ON public.goal_budget_items USING btree (tenant_id, goal_id, budget_item_id) WHERE (valid_to IS NULL);
CREATE INDEX idx_goal_budget_items_budget_item_id ON public.goal_budget_items USING btree (budget_item_id);
CREATE INDEX idx_goal_budget_items_lookup ON public.goal_budget_items USING btree (goal_id, budget_item_id);
ALTER TABLE ONLY public.goal_budget_items
    ADD CONSTRAINT goal_budget_items_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);
ALTER TABLE public.goal_budget_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY goal_budget_items_tenant_isolation ON public.goal_budget_items USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, DELETE, UPDATE ON TABLE public.goal_budget_items TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.goal_budget_items_id_seq TO nuggets_app;
-- Its keys now, while it is empty: a link whose envelope (or goal) was deleted since is then
-- refused by its own insert below, left out and counted.
ALTER TABLE ONLY public.goal_budget_items
    ADD CONSTRAINT goal_budget_items_budget_item_id_fkey FOREIGN KEY (tenant_id, budget_item_id) REFERENCES public.budget_items(tenant_id, id) ON DELETE CASCADE;
ALTER TABLE ONLY public.goal_budget_items
    ADD CONSTRAINT goal_budget_items_goal_id_fkey FOREIGN KEY (tenant_id, goal_id) REFERENCES public.budget_items(tenant_id, id) ON DELETE CASCADE;

-- goal_accounts back to budget_item_accounts.
ALTER TABLE public.goal_accounts DROP CONSTRAINT goal_accounts_goal_id_fkey;
COMMENT ON COLUMN public.goal_accounts.created_at IS NULL;
ALTER POLICY goal_accounts_tenant_isolation ON public.goal_accounts RENAME TO budget_item_accounts_tenant_isolation;
DROP INDEX public.idx_goal_accounts_lookup;
DROP INDEX public.goal_accounts_open_link_key;
ALTER INDEX public.idx_goal_accounts_account_id RENAME TO idx_budget_item_accounts_account_id;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT goal_accounts_valid_from_not_null TO budget_item_accounts_valid_from_not_null;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT goal_accounts_tenant_id_not_null TO budget_item_accounts_tenant_id_not_null;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT goal_accounts_created_at_not_null TO budget_item_accounts_created_at_not_null;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT goal_accounts_tenant_fk TO budget_item_accounts_tenant_fk;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT goal_accounts_account_id_fkey TO budget_item_accounts_account_id_fkey;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT goal_accounts_valid_range_check TO budget_item_accounts_valid_range_check;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT goal_accounts_uuid_key TO budget_item_accounts_uuid_key;
ALTER TABLE public.goal_accounts RENAME CONSTRAINT goal_accounts_pkey TO budget_item_accounts_pkey;
ALTER SEQUENCE public.goal_accounts_id_seq RENAME TO budget_item_accounts_id_seq;
ALTER TABLE public.goal_accounts RENAME COLUMN goal_id TO budget_item_id;
ALTER TABLE public.goal_accounts RENAME TO budget_item_accounts;
COMMENT ON TABLE public.budget_item_accounts IS 'Junction table linking budget items (especially goals) to accounts for total tracking';
CREATE UNIQUE INDEX budget_item_accounts_open_link_key ON public.budget_item_accounts USING btree (tenant_id, budget_item_id, account_id) WHERE (valid_to IS NULL);
CREATE INDEX idx_budget_item_accounts_lookup ON public.budget_item_accounts USING btree (budget_item_id, account_id);

-- Put each archived row of `p_kind` back into `p_table`, each in a savepoint of its own: one that
-- can't go back (what it names is gone, or its key is taken) is left out and counted. The keys
-- in `p_strip` are left out of the row (set afterwards).
CREATE FUNCTION pg_temp.goals_out_restore(p_kind text, p_table regclass, p_strip text[] DEFAULT '{}') RETURNS integer
    LANGUAGE plpgsql
    AS $$
DECLARE
    r record;
    skipped integer := 0;
BEGIN
    FOR r IN SELECT a.row_data FROM public.goal_history_archive a
              WHERE a.kind = p_kind AND a.tenant_id = public.current_tenant_id() ORDER BY a.id LOOP
        BEGIN
            EXECUTE format('INSERT INTO %s SELECT (jsonb_populate_record(NULL::%s, $1)).*', p_table, p_table) USING r.row_data - p_strip;
        EXCEPTION WHEN integrity_constraint_violation THEN
            skipped := skipped + 1;
        END;
    END LOOP;
    RETURN skipped;
END;
$$;

DO $$
DECLARE
    tenant integer;
    skipped integer;
    skipped_links integer;
    n integer;
BEGIN
    FOR tenant IN SELECT id FROM public.tenants ORDER BY id LOOP
        PERFORM set_config('app.current_tenant_id', tenant::text, true);
        skipped := 0;

        -- The goals' budget items: the archived row (or, for a goal made since, a new goal's
        -- fields), with the goal's own fields as they are now; a category, merchant or auto
        -- tag deleted since is left off.
        INSERT INTO public.budget_items
        SELECT (jsonb_populate_record(NULL::public.budget_items,
                   COALESCE(a.row_data, jsonb_build_object(
                       'priority', 'Optional', 'subtype', 'Goal', 'rollover', false, 'isbill', false,
                       'recurring_payment', false, 'recurring_amount_varies', false, 'rollover_target_amount', 0,
                       'rollover_starting_balance', 0, 'recurring_payment_amount', 0, 'recurring_payment_frequency', 12,
                       'color', '#10B981', 'icon', 'Target'))
                   || CASE WHEN (a.row_data ->> 'category_id') IS NOT NULL
                                AND NOT EXISTS (SELECT 1 FROM public.categories c WHERE c.id = (a.row_data ->> 'category_id')::integer)
                           THEN jsonb_build_object('category_id', NULL) ELSE '{}'::jsonb END
                   || CASE WHEN (a.row_data ->> 'merchant_id') IS NOT NULL
                                AND NOT EXISTS (SELECT 1 FROM public.merchants m WHERE m.id = (a.row_data ->> 'merchant_id')::integer)
                           THEN jsonb_build_object('merchant_id', NULL) ELSE '{}'::jsonb END
                   || CASE WHEN (a.row_data ->> 'transaction_auto_tag_id') IS NOT NULL
                                AND NOT EXISTS (SELECT 1 FROM public.tags tg WHERE tg.id = (a.row_data ->> 'transaction_auto_tag_id')::integer)
                           THEN jsonb_build_object('transaction_auto_tag_id', NULL) ELSE '{}'::jsonb END
                   || jsonb_build_object(
                       'id', g.id, 'uuid', g.uuid, 'tenant_id', g.tenant_id, 'name', g.name, 'description', g.description,
                       'notes', g.notes, 'instructions', g.instructions, 'expense_type', 'Savings', 'type', 'Goal',
                       'goal_target_amount', g.target_amount, 'goal_target_date', g.target_date,
                       'image_path', g.image_path, 'created_at', g.created_at,
                       -- What UP filled in for a NULL (or a 0.00 it made NULL) goes back as it was,
                       -- while the goal still has what UP gave it.
                       'default_budget_amount', CASE WHEN g.monthly_amount IS NULL AND a.row_data IS NOT NULL
                                                          AND COALESCE((a.row_data ->> 'default_budget_amount')::numeric, 0) = 0
                                                     THEN a.row_data -> 'default_budget_amount'
                                                     ELSE to_jsonb(COALESCE(g.monthly_amount, 0)) END,
                       'status', CASE WHEN a.row_data IS NOT NULL AND a.row_data -> 'status' = 'null'::jsonb AND g.status = 'active'
                                      THEN NULL ELSE to_jsonb(g.status) END,
                       'updated_at', CASE WHEN a.row_data IS NOT NULL AND a.row_data -> 'updated_at' = 'null'::jsonb AND g.updated_at = g.created_at
                                          THEN NULL ELSE to_jsonb(g.updated_at) END))).*
          FROM public.goals g
          LEFT JOIN public.goal_history_archive a ON a.tenant_id = tenant AND a.kind = 'goal_item' AND a.source_id = g.id
         WHERE g.tenant_id = tenant
         ORDER BY g.id;

        skipped := skipped + pg_temp.goals_out_restore('period_line', 'public.budget_period_items');
        skipped := skipped + pg_temp.goals_out_restore('event', 'public.budget_period_transactions', ARRAY['related_transaction_id']);
        UPDATE public.budget_period_transactions bpt
           SET related_transaction_id = (a.row_data ->> 'related_transaction_id')::integer
          FROM public.goal_history_archive a
         WHERE a.tenant_id = tenant AND a.kind IN ('event', 'event_link') AND bpt.id = a.source_id
           AND (a.row_data ->> 'related_transaction_id') IS NOT NULL AND bpt.related_transaction_id IS NULL
           AND EXISTS (SELECT 1 FROM public.budget_period_transactions r WHERE r.id = (a.row_data ->> 'related_transaction_id')::integer);

        -- A filing goes back on a transaction filed under nothing since; a savings move's only
        -- while its other side has no budget item (one side at most).
        UPDATE public.transactions t
           SET budget_item_id = (a.row_data ->> 'budget_item_id')::integer,
               budget_matching_method = a.row_data ->> 'budget_matching_method',
               budget_matching_confidence = (a.row_data ->> 'budget_matching_confidence')::numeric
          FROM public.goal_history_archive a
         WHERE a.tenant_id = tenant AND a.kind = 'filing' AND t.id = a.source_id AND t.budget_item_id IS NULL
           AND EXISTS (SELECT 1 FROM public.budget_items bi WHERE bi.id = (a.row_data ->> 'budget_item_id')::integer)
           AND (t.type IS DISTINCT FROM 'savings move'
                OR EXISTS (SELECT 1 FROM public.transactions other
                            WHERE other.id = t.transfer_transaction_id AND other.budget_item_id IS NULL));
        UPDATE public.transactions t
           SET review_status = a.row_data ->> 'review_status'
          FROM public.goal_history_archive a
         WHERE a.tenant_id = tenant AND a.kind = 'review_status' AND t.id = a.source_id AND t.review_status = 'needs review';

        skipped := skipped + pg_temp.goals_out_restore('rule', 'public.budget_item_matching_rules');
        -- A restored filing's rule, once the rule is back.
        UPDATE public.transactions t
           SET budget_matching_rule_id = (a.row_data ->> 'budget_matching_rule_id')::integer
          FROM public.goal_history_archive a
         WHERE a.tenant_id = tenant AND a.kind = 'filing' AND t.id = a.source_id
           AND t.budget_item_id = (a.row_data ->> 'budget_item_id')::integer AND t.budget_matching_rule_id IS NULL
           AND EXISTS (SELECT 1 FROM public.budget_item_matching_rules r WHERE r.id = (a.row_data ->> 'budget_matching_rule_id')::integer);
        UPDATE public.transactions t
           SET budget_matching_rule_id = (a.row_data ->> 'budget_matching_rule_id')::integer
          FROM public.goal_history_archive a
         WHERE a.tenant_id = tenant AND a.kind = 'rule_ref' AND t.id = a.source_id AND t.budget_matching_rule_id IS NULL
           AND EXISTS (SELECT 1 FROM public.budget_item_matching_rules r WHERE r.id = (a.row_data ->> 'budget_matching_rule_id')::integer);
        skipped := skipped + pg_temp.goals_out_restore('usage_history', 'public.budget_item_usage_history');
        skipped := skipped + pg_temp.goals_out_restore('alert_tracking', 'public.budget_alert_tracking');
        UPDATE public.notifications n
           SET related_budget_item_id = CASE WHEN n.related_budget_item_id IS NULL
                                                  AND EXISTS (SELECT 1 FROM public.budget_items bi WHERE bi.id = (a.row_data ->> 'related_budget_item_id')::integer)
                                             THEN (a.row_data ->> 'related_budget_item_id')::integer ELSE n.related_budget_item_id END,
               related_alert_tracking_id = CASE WHEN n.related_alert_tracking_id IS NULL
                                                     AND EXISTS (SELECT 1 FROM public.budget_alert_tracking bat WHERE bat.id = (a.row_data ->> 'related_alert_tracking_id')::integer)
                                                THEN (a.row_data ->> 'related_alert_tracking_id')::integer ELSE n.related_alert_tracking_id END
          FROM public.goal_history_archive a
         WHERE a.tenant_id = tenant AND a.kind = 'notification' AND n.id = a.source_id;
        skipped := skipped + pg_temp.goals_out_restore('retirement_spending_item', 'public.retirement_spending_items');
        skipped := skipped + pg_temp.goals_out_restore('bill_occurrence', 'public.bill_occurrences');
        skipped := skipped + pg_temp.goals_out_restore('bill_occurrence_transaction', 'public.bill_occurrence_transactions');
        skipped := skipped + pg_temp.goals_out_restore('tagging', 'public.taggings');
        skipped := skipped + pg_temp.goals_out_restore('annotation', 'public.annotations');
        skipped := skipped + pg_temp.goals_out_restore('envelope_link', 'public.goal_budget_items');
        skipped := skipped + pg_temp.goals_out_restore('account_link', 'public.budget_item_accounts');

        UPDATE public.attachments at
           SET budget_item_id = at.goal_id, goal_id = NULL
         WHERE at.tenant_id = tenant AND at.goal_id IS NOT NULL;

        UPDATE public.budget_items bi
           SET expense_type = a.row_data ->> 'expense_type', type = a.row_data ->> 'type'
          FROM public.goal_history_archive a
         WHERE a.tenant_id = tenant AND a.kind = 'item_kind' AND bi.id = a.source_id
           AND bi.expense_type IS NOT DISTINCT FROM CASE WHEN a.row_data ->> 'expense_type' = 'Savings' THEN 'Expense' ELSE a.row_data ->> 'expense_type' END
           AND bi.type IS NOT DISTINCT FROM CASE WHEN a.row_data ->> 'type' = 'Goal' THEN 'Monthly' ELSE a.row_data ->> 'type' END;

        UPDATE public.budget_items bi
           SET goal_target_amount = (a.row_data ->> 'goal_target_amount')::numeric(12,2),
               goal_target_date = (a.row_data ->> 'goal_target_date')::date,
               image_path = a.row_data ->> 'image_path'
          FROM public.goal_history_archive a
         WHERE a.tenant_id = tenant AND a.kind = 'item_goal_fields' AND bi.id = a.source_id
           AND bi.goal_target_amount IS NULL AND bi.goal_target_date IS NULL AND bi.image_path IS NULL;

        -- A goal that isn't archived gets a line, with no budget, in each open month it would have
        -- had one in as a budget item: every open month for a goal made since, and the open months
        -- made since for a goal UP moved (its own lines from before are back, from the archive).
        INSERT INTO public.budget_period_items (tenant_id, budget_period_id, budget_item_id, starting)
        SELECT tenant, p.id, g.id, 0
          FROM public.goals g
          LEFT JOIN public.goal_history_archive a ON a.tenant_id = tenant AND a.kind = 'goal_item' AND a.source_id = g.id
          JOIN public.budget_period p ON p.tenant_id = tenant AND p.closed_at IS NULL AND (a.id IS NULL OR p.created_at > a.archived_at)
         WHERE g.tenant_id = tenant AND g.status <> 'archived'
        ON CONFLICT ON CONSTRAINT budget_period_items_budget_period_id_budget_item_id_key DO NOTHING;
        GET DIAGNOSTICS n = ROW_COUNT;

        -- An account link whose item is gone (one of an item that wasn't a goal, deleted since)
        -- can't go back either.
        DELETE FROM public.budget_item_accounts l
         WHERE l.tenant_id = tenant AND NOT EXISTS (SELECT 1 FROM public.budget_items bi WHERE bi.id = l.budget_item_id);
        GET DIAGNOSTICS skipped_links = ROW_COUNT;
        skipped := skipped + skipped_links;

        IF skipped > 0 THEN
            RAISE WARNING 'Goals back in the budget, tenant %: % archived row(s) could not be put back (what they named is gone, or their key is taken)', tenant, skipped;
        END IF;
        IF n > 0 THEN
            RAISE NOTICE 'Goals back in the budget, tenant %: % goal line(s) with no budget added to open months', tenant, n;
        END IF;
    END LOOP;
    PERFORM set_config('app.current_tenant_id', '', true);
END;
$$;

DROP FUNCTION pg_temp.goals_out_restore(text, regclass, text[]);
-- The envelope links came back with their own ids, and the table's sequence is new: it goes on
-- after them, so the next link made gets an id of its own.
SELECT setval('public.goal_budget_items_id_seq', COALESCE(max(id), 1), max(id) IS NOT NULL) FROM public.goal_budget_items;

ALTER TABLE ONLY public.budget_item_accounts
    ADD CONSTRAINT budget_item_accounts_budget_item_id_fkey FOREIGN KEY (tenant_id, budget_item_id) REFERENCES public.budget_items(tenant_id, id) ON DELETE CASCADE;

DROP INDEX public.idx_attachments_goal_id;
ALTER TABLE public.attachments DROP CONSTRAINT attachments_goal_id_fkey;
ALTER TABLE public.attachments DROP CONSTRAINT attachments_has_relationship;
ALTER TABLE public.attachments DROP COLUMN goal_id;
ALTER TABLE public.attachments ADD CONSTRAINT attachments_has_relationship CHECK (((budget_item_id IS NOT NULL) OR (transaction_id IS NOT NULL) OR (merchant_id IS NOT NULL) OR (holding_event_id IS NOT NULL) OR (paycheck_id IS NOT NULL)));

DROP TABLE public.goal_history_archive;
DROP TABLE public.goals;

CREATE FUNCTION public.goal_waits_for_day_range_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.budget_item_accounts WHERE budget_item_id = NEW.id)
       AND NOT EXISTS (SELECT 1 FROM public.goal_budget_items WHERE goal_id = NEW.id) THEN
        PERFORM pg_advisory_xact_lock_shared(1145133394, NEW.tenant_id);
    END IF;
    RETURN NEW;
END;
$$;
COMMENT ON FUNCTION public.goal_waits_for_day_range_change() IS 'A budget item becoming a goal waits for a change of its tenant''s time zone under way, which then locks it with the goals.';
GRANT ALL ON FUNCTION public.goal_waits_for_day_range_change() TO nuggets_app;
CREATE TRIGGER trigger_budget_items_goal_waits_for_day_range_change BEFORE UPDATE OF expense_type, type ON public.budget_items FOR EACH ROW WHEN ((((new.expense_type)::text = 'Savings'::text) AND ((new.type)::text = 'Goal'::text) AND (((old.expense_type)::text IS DISTINCT FROM 'Savings'::text) OR ((old.type)::text IS DISTINCT FROM 'Goal'::text)))) EXECUTE FUNCTION public.goal_waits_for_day_range_change();
