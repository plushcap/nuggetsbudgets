import { sql } from 'kysely';
import { regexRuleProblem, type BudgetRuleBulkActiveResult } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { DomainError } from '../domainErrors.js';
import { regexRuleRoom, tooManyRegexRulesError } from '../regexRuleCap.js';
import { refuseIfBusy } from '../../utils/apiError.js';
import { BudgetItemMatchingRuleError } from './BudgetItemMatchingRules.js';

const logger = createLogger({ service: 'BudgetItemRuleBulk' });

/**
 * Several budget matching rules paused or resumed at once (the Budget matching page's
 * selection), all or none, in the request's tenant transaction (getDb(), RLS).
 *
 * Every uuid must name a rule of this ledger: one that doesn't (no such rule, or another
 * ledger's, which answer alike under RLS) is a 400 INVALID_REFERENCE before anything is
 * written. The rules are locked in id order, FOR NO KEY UPDATE (the lock the UPDATE of
 * is_active takes), so a save of one of them, or a reorder of their item's rules
 * (BudgetItemRuleOrder: the same mode, the same order), waits for this request or this one for
 * it, never a deadlock; a bank sync holding the rules it matched (KEY SHARE) doesn't hold it up.
 * A rule already as asked is left alone (not even its updated_at), so the same request again
 * changes nothing.
 *
 * Resuming makes the checks saving an active rule makes (BudgetItemMatchingRules): a regex
 * rule whose pattern could stall the server is refused (400 INVALID_PATTERN, naming it), and
 * the regex rules switched on must fit the ledger's cap (400 TOO_MANY_REGEX_RULES). The cap's
 * lock is taken before the rules', the order a single save takes them in. Pausing needs neither.
 */
export async function setRulesActive(ruleUuids: readonly string[], isActive: boolean): Promise<BudgetRuleBulkActiveResult> {
  const wanted = [...new Set(ruleUuids.map((uuid) => uuid.toLowerCase()))];
  return refuseIfBusy(
    async () => {
      const room = isActive ? await regexRuleRoom('budget_item_matching_rules') : Infinity;
      const rows = await getDb()
        .selectFrom('budget_item_matching_rules')
        .select(['id', 'uuid', 'method', 'matching_text', 'is_active'])
        .where('uuid', 'in', wanted)
        .orderBy('id')
        .forNoKeyUpdate()
        .execute();
      if (rows.length !== wanted.length) {
        throw new BudgetItemMatchingRuleError(400, 'INVALID_REFERENCE', 'rule_uuids must name matching rules of this tenant', { field: 'rule_uuids' });
      }

      const toChange = rows.filter((row) => row.is_active !== isActive);
      if (isActive) {
        const regex = toChange.filter((row) => row.method === 'regex');
        for (const row of regex) {
          const problem = regexRuleProblem(row.matching_text ?? '');
          if (problem) {
            throw new BudgetItemMatchingRuleError(400, 'INVALID_PATTERN', problem, { rule_uuid: row.uuid }, { heading: 'Invalid pattern' });
          }
        }
        if (regex.length > room) {
          const answer = tooManyRegexRulesError('budget_item_matching_rules');
          throw new BudgetItemMatchingRuleError(400, answer.code, answer.message, {}, { heading: answer.error });
        }
      }

      if (toChange.length > 0) {
        await getDb()
          .updateTable('budget_item_matching_rules')
          .set({ is_active: isActive, updated_at: sql<Date>`CURRENT_TIMESTAMP` })
          .where('id', 'in', toChange.map((row) => row.id))
          .execute();
      }
      return { changed: toChange.length, unchanged: rows.length - toChange.length };
    },
    () => new DomainError(409, 'RECORD_BUSY', 'One of these rules was being saved at the same time, so nothing was changed. Try again.'),
    { logger, message: 'Could not lock the matching rules in time', fields: { rules: wanted.length } }
  );
}
