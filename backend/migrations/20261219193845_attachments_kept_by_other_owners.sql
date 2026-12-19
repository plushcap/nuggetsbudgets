-- Migration: an attachment goes with its last owner
-- Created: 2026-12-19T19:38:45.124Z
--
-- An attachment can name several owners at once (a transaction and a merchant, say:
-- attachments_has_relationship). Its keys to transactions, holding_events, paychecks and w2s are
-- ON DELETE CASCADE on the whole row, so deleting one owner deleted the attachment the others
-- still had, and they lost their document without a word.
--
-- Now a row of those four tables takes itself off the attachments that are on something else too,
-- just before it is deleted (detach_shared_attachments), and the cascade deletes the ones that
-- were only its own, as before. In the database rather than in each delete's code, since most of
-- these rows go by a cascade themselves: a transaction's splits, an account's holding events.
-- ON DELETE SET NULL can't do it: an attachment with no other owner would break
-- attachments_has_relationship, and the delete with it. Budget items, merchants and goals keep ON
-- DELETE RESTRICT: they aren't deleted while an attachment names them.
--
-- attachment_is_shared is the one definition of "on something else too", which the services read
-- as well. A column naming a new kind of owner goes in it, and a table whose rows take their
-- attachments with them gets the trigger (attachmentOwners.db.test.ts checks both).
--
-- Functions, triggers and comments only: no row is changed.

CREATE FUNCTION public.attachment_is_shared(a public.attachments) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $$
    SELECT num_nonnulls(a.transaction_id, a.budget_item_id, a.merchant_id, a.holding_event_id, a.paycheck_id, a.goal_id, a.w2_id) > 1
$$;

COMMENT ON FUNCTION public.attachment_is_shared(public.attachments) IS 'Whether an attachment is on more than one thing (a transaction, budget item, merchant, holding event, paycheck, goal or W-2): deleting one of them, or its attachments, then only takes the attachment off it.';

CREATE FUNCTION public.detach_shared_attachments() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    CASE TG_TABLE_NAME
        WHEN 'transactions' THEN
            UPDATE public.attachments a SET transaction_id = NULL
             WHERE a.tenant_id = OLD.tenant_id AND a.transaction_id = OLD.id AND public.attachment_is_shared(a);
        WHEN 'holding_events' THEN
            UPDATE public.attachments a SET holding_event_id = NULL
             WHERE a.tenant_id = OLD.tenant_id AND a.holding_event_id = OLD.id AND public.attachment_is_shared(a);
        WHEN 'paychecks' THEN
            UPDATE public.attachments a SET paycheck_id = NULL
             WHERE a.tenant_id = OLD.tenant_id AND a.paycheck_id = OLD.id AND public.attachment_is_shared(a);
        WHEN 'w2s' THEN
            UPDATE public.attachments a SET w2_id = NULL
             WHERE a.tenant_id = OLD.tenant_id AND a.w2_id = OLD.id AND public.attachment_is_shared(a);
    END CASE;
    RETURN OLD;
END;
$$;

COMMENT ON FUNCTION public.detach_shared_attachments() IS 'Row trigger on the tables whose rows take their attachments with them (ON DELETE CASCADE): before one is deleted, it comes off the attachments that are on something else too, so only its own go.';

CREATE TRIGGER trigger_transactions_detach_shared_attachments BEFORE DELETE ON public.transactions
    FOR EACH ROW EXECUTE FUNCTION public.detach_shared_attachments();

CREATE TRIGGER trigger_holding_events_detach_shared_attachments BEFORE DELETE ON public.holding_events
    FOR EACH ROW EXECUTE FUNCTION public.detach_shared_attachments();

CREATE TRIGGER trigger_paychecks_detach_shared_attachments BEFORE DELETE ON public.paychecks
    FOR EACH ROW EXECUTE FUNCTION public.detach_shared_attachments();

CREATE TRIGGER trigger_w2s_detach_shared_attachments BEFORE DELETE ON public.w2s
    FOR EACH ROW EXECUTE FUNCTION public.detach_shared_attachments();

COMMENT ON COLUMN public.attachments.paycheck_id IS 'The paycheck a document (its paystub) is attached to; deleted with it, unless it is on something else too.';
COMMENT ON COLUMN public.attachments.w2_id IS 'The W-2 a document (the form, or its W-2c) is attached to; deleted with it, unless it is on something else too.';

-- === DOWN ===

COMMENT ON COLUMN public.attachments.w2_id IS 'The W-2 a document (the form, or its W-2c) is attached to; deleted with it.';
COMMENT ON COLUMN public.attachments.paycheck_id IS 'The paycheck a document (its paystub) is attached to; deleted with it.';

DROP TRIGGER trigger_w2s_detach_shared_attachments ON public.w2s;
DROP TRIGGER trigger_paychecks_detach_shared_attachments ON public.paychecks;
DROP TRIGGER trigger_holding_events_detach_shared_attachments ON public.holding_events;
DROP TRIGGER trigger_transactions_detach_shared_attachments ON public.transactions;

DROP FUNCTION public.detach_shared_attachments();
DROP FUNCTION public.attachment_is_shared(public.attachments);
