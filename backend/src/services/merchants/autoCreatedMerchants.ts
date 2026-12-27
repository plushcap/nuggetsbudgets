import { sql, type RawBuilder } from 'kysely';
import { getDb } from '../../db/withTenant.js';

/**
 * Merchants the bank import created, untouched since: what a new rule may take transactions
 * from and merge away (takeRuleMatches.ts), where every other merchant's transactions are only
 * warned about.
 *
 * When no rule matches an imported transaction, the import creates a merchant named after its
 * payee (MerchantMatcher), with `created_by_import` set and {@link AUTO_CREATED_MERCHANT_NOTE} as
 * its note. The flag is cleared for good, so a merchant someone touched is never one again: by
 * the database on any write of a field a person sets (merchants_clear_created_by_import) and on
 * anything a person points at it, inserted or moved to it (a matching rule, budget item,
 * recurring item, budget-item rule, attachment or note: merchants_referenced_clear_created_by_import),
 * and in code when it is merged into, replaces a deleted merchant, or takes a rule's matches
 * (markChosenByPerson, MerchantService.ts).
 *
 * The flag alone isn't trusted. A merchant is auto-created only while nothing a person did
 * points at it either: no website, account id, image, instructions or auto-tag, no note but the
 * import's, no matching rules, and no budget item, recurring item, budget-item rule, attachment,
 * tag rule, tag, note (annotation), message in Agent Chat or balance-adjustment setting naming it. Each of those inserts locks the
 * merchant's row (a foreign key, or the polymorphic references' trigger), so under the take's
 * FOR UPDATE none can start meanwhile.
 */

/** The note the import gives a merchant it creates. */
export const AUTO_CREATED_MERCHANT_NOTE = 'Auto-created from import';

/** On a merchants row `alias`: it is one the import created and nobody has touched. */
export function autoCreatedMerchant(alias: string): RawBuilder<boolean> {
  const m = (column: string) => sql.ref(`${alias}.${column}`);
  return sql<boolean>`(
    ${m('created_by_import')}
    AND ${m('merchant_website')} IS NULL
    AND ${m('merchant_accountid')} IS NULL
    AND ${m('merchant_image')} IS NULL
    AND ${m('instructions')} IS NULL
    AND (${m('notes')} IS NULL OR ${m('notes')} = ${AUTO_CREATED_MERCHANT_NOTE})
    AND NOT EXISTS (SELECT 1 FROM merchant_matching_rules mr WHERE mr.merchant_id = ${m('id')})
    AND NOT EXISTS (SELECT 1 FROM budget_items bi WHERE bi.merchant_id = ${m('id')})
    AND NOT EXISTS (SELECT 1 FROM recurring r WHERE r.merchant_id = ${m('id')})
    AND NOT EXISTS (SELECT 1 FROM budget_item_matching_rules bir WHERE bir.merchant_id = ${m('id')})
    AND NOT EXISTS (SELECT 1 FROM attachment_links at WHERE at.merchant_id = ${m('id')})
    AND NOT EXISTS (SELECT 1 FROM tag_rule_references tr WHERE tr.merchant_id = ${m('id')})
    AND NOT EXISTS (SELECT 1 FROM taggings tg WHERE tg.taggable_type = 'merchant' AND tg.taggable_id = ${m('id')})
    AND NOT EXISTS (SELECT 1 FROM annotations an WHERE an.subject_type = 'merchant' AND an.subject_id = ${m('id')})
    AND NOT EXISTS (SELECT 1 FROM conversation_message_links cl WHERE cl.merchant_id = ${m('id')})
    AND NOT EXISTS (SELECT 1 FROM agent_run_items ri WHERE ri.merchant_id = ${m('id')})
    AND NOT EXISTS (SELECT 1 FROM tenants tn WHERE tn.id = current_tenant_id() AND tn.balance_adjustment_merchant_id = ${m('id')})
  )`;
}

/** The ids of the active ledger's auto-created merchants, as a subquery. */
export function autoCreatedMerchantIds() {
  return getDb().selectFrom('merchants as am').select('am.id').where(autoCreatedMerchant('am'));
}
