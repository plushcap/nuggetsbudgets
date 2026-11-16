-- Migration: merchants created by the bank import
-- Created: 2026-11-15T23:31:00.000Z
--
-- When no rule matches an imported transaction, the import creates a merchant named after its
-- payee (MerchantMatcher). A rule suggestion may offer to move such a merchant's transactions to
-- the merchant a person made and merge it away, so the merchant has to say it was made that way
-- and never touched since: created_by_import. The import sets it on the merchants it creates; it
-- is false for every other.
--
-- Any write of a field a person sets (the name, website, account id, image, notes, instructions
-- or auto-tag) clears it, whether or not the value changed: a person who saved the merchant has
-- seen it, and it is theirs. The trigger clears it for every writer (the edit route, an image
-- upload, MCP's update_merchant, a deleted auto-tag), so no code path has to remember to. So does
-- anything a person points at the merchant, for good, even once it is gone again: a matching
-- rule, a budget item, a recurring item, a budget-item rule, an attachment or a note
-- (annotation), each inserted, or moved to it (a merge moves them). A merge into the merchant
-- clears it in code (MerchantService), as it may move only transactions.
--
-- Existing merchants: marked only when they still look exactly as the import left them. The note
-- the import writes ("Auto-created from import"), nothing a person sets (website, account id,
-- image, instructions, auto-tag), no matching rules and nothing else a person points at it with
-- (a budget item, recurring item, budget-item rule, attachment, note or the balance-adjustment
-- setting, which the triggers below can't see from before), never updated since it was inserted
-- (updated_at, which every update moves, is still created_at: a merchant saved, even unchanged,
-- or written by a merge's references isn't), and a name that is, as written, the trimmed payee
-- (else the bank's description) of one of its own imported transactions: one renamed since isn't.
-- A merchant whose updated_at was moved by earlier maintenance is left unmarked: only those the
-- import creates from now on are taken. The backfill leaves updated_at alone.
--
-- A boolean with a constant default doesn't rewrite the table.

ALTER TABLE public.merchants
    ADD COLUMN created_by_import boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.merchants.created_by_import IS 'Created by the bank import (no rule matched its payee) and not edited since: cleared by any write of a field a person sets.';

ALTER TABLE public.merchants DISABLE TRIGGER update_merchants_updated_at;

UPDATE public.merchants m
   SET created_by_import = true
 WHERE m.notes = 'Auto-created from import'
   AND m.merchant_website IS NULL
   AND m.merchant_accountid IS NULL
   AND m.merchant_image IS NULL
   AND m.instructions IS NULL
   AND m.transaction_auto_tag_id IS NULL
   AND m.updated_at IS NOT DISTINCT FROM m.created_at
   AND NOT EXISTS (SELECT 1 FROM public.merchant_matching_rules r WHERE r.tenant_id = m.tenant_id AND r.merchant_id = m.id)
   AND NOT EXISTS (SELECT 1 FROM public.budget_items bi WHERE bi.tenant_id = m.tenant_id AND bi.merchant_id = m.id)
   AND NOT EXISTS (SELECT 1 FROM public.recurring rc WHERE rc.tenant_id = m.tenant_id AND rc.merchant_id = m.id)
   AND NOT EXISTS (SELECT 1 FROM public.budget_item_matching_rules br WHERE br.tenant_id = m.tenant_id AND br.merchant_id = m.id)
   AND NOT EXISTS (SELECT 1 FROM public.attachments at WHERE at.tenant_id = m.tenant_id AND at.merchant_id = m.id)
   AND NOT EXISTS (SELECT 1 FROM public.annotations an WHERE an.tenant_id = m.tenant_id AND an.subject_type = 'merchant' AND an.subject_id = m.id)
   AND NOT EXISTS (SELECT 1 FROM public.tenants tn WHERE tn.id = m.tenant_id AND tn.balance_adjustment_merchant_id = m.id)
   AND EXISTS (
       SELECT 1
         FROM public.transactions t
        WHERE t.tenant_id = m.tenant_id
          AND t.merchant_id = m.id
          AND t.is_import
          AND m.name = COALESCE(
                NULLIF(btrim(t.import_payee, E' \t\n\r\f\u000b\u00a0\ufeff'), ''),
                btrim(COALESCE(t.import_description, t.description), E' \t\n\r\f\u000b\u00a0\ufeff')));

ALTER TABLE public.merchants ENABLE TRIGGER update_merchants_updated_at;

CREATE FUNCTION public.merchants_clear_created_by_import() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW.created_by_import := false;
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.merchants_clear_created_by_import() IS 'Row trigger on merchants: a write of a field a person sets makes a merchant the import created an ordinary one (created_by_import false).';

CREATE TRIGGER merchants_clear_created_by_import
    BEFORE UPDATE OF name, merchant_website, merchant_accountid, merchant_image, notes, instructions, transaction_auto_tag_id
    ON public.merchants
    FOR EACH ROW
    WHEN (OLD.created_by_import)
    EXECUTE FUNCTION public.merchants_clear_created_by_import();

-- The merchant a row of another table points at (its column TG_ARGV[0]) is a person's now.
CREATE FUNCTION public.merchants_referenced_clear_created_by_import() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    merchant integer := (to_jsonb(NEW) ->> TG_ARGV[0])::integer;
BEGIN
    IF merchant IS NOT NULL THEN
        UPDATE public.merchants
           SET created_by_import = false
         WHERE tenant_id = NEW.tenant_id
           AND id = merchant
           AND created_by_import;
    END IF;
    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.merchants_referenced_clear_created_by_import() IS 'Row trigger on the tables a person points at a merchant with (matching rules, budget items, recurring items, budget-item rules, attachments, notes): the merchant named by the column TG_ARGV[0] is no longer one the import created (created_by_import false).';

CREATE TRIGGER merchant_matching_rules_clear_created_by_import
    AFTER INSERT OR UPDATE OF merchant_id ON public.merchant_matching_rules
    FOR EACH ROW EXECUTE FUNCTION public.merchants_referenced_clear_created_by_import('merchant_id');

CREATE TRIGGER budget_items_clear_created_by_import
    AFTER INSERT OR UPDATE OF merchant_id ON public.budget_items
    FOR EACH ROW WHEN (NEW.merchant_id IS NOT NULL)
    EXECUTE FUNCTION public.merchants_referenced_clear_created_by_import('merchant_id');

CREATE TRIGGER recurring_clear_created_by_import
    AFTER INSERT OR UPDATE OF merchant_id ON public.recurring
    FOR EACH ROW WHEN (NEW.merchant_id IS NOT NULL)
    EXECUTE FUNCTION public.merchants_referenced_clear_created_by_import('merchant_id');

CREATE TRIGGER budget_item_matching_rules_clear_created_by_import
    AFTER INSERT OR UPDATE OF merchant_id ON public.budget_item_matching_rules
    FOR EACH ROW WHEN (NEW.merchant_id IS NOT NULL)
    EXECUTE FUNCTION public.merchants_referenced_clear_created_by_import('merchant_id');

CREATE TRIGGER attachments_clear_created_by_import
    AFTER INSERT OR UPDATE OF merchant_id ON public.attachments
    FOR EACH ROW WHEN (NEW.merchant_id IS NOT NULL)
    EXECUTE FUNCTION public.merchants_referenced_clear_created_by_import('merchant_id');

CREATE TRIGGER annotations_clear_created_by_import
    AFTER INSERT OR UPDATE OF subject_type, subject_id ON public.annotations
    FOR EACH ROW WHEN (NEW.subject_type = 'merchant')
    EXECUTE FUNCTION public.merchants_referenced_clear_created_by_import('subject_id');

-- === DOWN ===

DROP TRIGGER annotations_clear_created_by_import ON public.annotations;

DROP TRIGGER attachments_clear_created_by_import ON public.attachments;

DROP TRIGGER budget_item_matching_rules_clear_created_by_import ON public.budget_item_matching_rules;

DROP TRIGGER recurring_clear_created_by_import ON public.recurring;

DROP TRIGGER budget_items_clear_created_by_import ON public.budget_items;

DROP TRIGGER merchant_matching_rules_clear_created_by_import ON public.merchant_matching_rules;

DROP FUNCTION public.merchants_referenced_clear_created_by_import();

DROP TRIGGER merchants_clear_created_by_import ON public.merchants;

DROP FUNCTION public.merchants_clear_created_by_import();

ALTER TABLE public.merchants
    DROP COLUMN created_by_import;
