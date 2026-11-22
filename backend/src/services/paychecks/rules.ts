import { sql } from 'kysely';
import {
  paycheckMatchText,
  type PaycheckCategoryRuleCreateBody,
  type PaycheckCategoryRuleListQuery,
  type PaycheckCategoryRuleResponse,
  type PaycheckCategoryRuleUpdateBody,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { categoryRef, categoryRefColumns, categoryRefJoins, resolveCategory, type CategoryRefColumns, type FiledCategory } from './categories.js';
import { employerIdByUuid } from './employers.js';
import { invalidReference, refusingTextTooLong, ruleExists, ruleNotFound } from './PaycheckError.js';

/**
 * An employer's category rules (/api/paycheck-category-rules): the paycheck category a line
 * description, as printed on its stubs, is filed under. Compared as paycheckMatchText makes it
 * (lower case, spaces collapsed, trimmed). A rule is made the first time a description is filed
 * for the employer ({@link rememberRules}, by the paycheck writes) and changes only when someone
 * changes it: a line filed differently later doesn't rewrite it. The pages and the agent read the
 * rules to file an import's lines; the server never files a line on its own.
 */

const RULE_SELECT = sql`
  SELECT r.id, r.uuid, e.uuid AS employer_uuid, e.name AS employer_name, r.match_text, r.created_at, r.updated_at, ${categoryRefColumns('r')}
    FROM paycheck_category_rules r
    JOIN employers e ON e.id = r.employer_id
    ${categoryRefJoins('r')}`;

interface RuleRow extends CategoryRefColumns {
  id: number;
  uuid: string;
  employer_uuid: string;
  employer_name: string;
  match_text: string;
  created_at: Date;
  updated_at: Date;
}

const ruleAnswer = (row: RuleRow): PaycheckCategoryRuleResponse => ({
  uuid: row.uuid,
  employer: { uuid: row.employer_uuid, name: row.employer_name },
  match_text: row.match_text,
  category: categoryRef(row),
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});

async function ruleById(id: number): Promise<PaycheckCategoryRuleResponse> {
  const result = await sql<RuleRow>`${RULE_SELECT} WHERE r.id = ${id}`.execute(getDb());
  const row = result.rows[0];
  if (!row) throw ruleNotFound();
  return ruleAnswer(row);
}

/** GET /api/paycheck-category-rules: an employer's rules (every employer's without one), by employer and description. */
export async function listRules(query: PaycheckCategoryRuleListQuery): Promise<{ rules: PaycheckCategoryRuleResponse[] }> {
  const result = await sql<RuleRow>`
    ${RULE_SELECT}
     WHERE ${query.employer === undefined ? sql`true` : sql`r.employer_id IN (SELECT id FROM employers WHERE uuid = ${query.employer})`}
     ORDER BY e.name_key, e.id, r.match_text, r.id
  `.execute(getDb());
  return { rules: result.rows.map(ruleAnswer) };
}

/** POST /api/paycheck-category-rules: one per employer and description (409 RULE_EXISTS, with the rule's uuid). */
export async function createRule(body: PaycheckCategoryRuleCreateBody, userId: number): Promise<PaycheckCategoryRuleResponse> {
  const employerId = await employerIdByUuid(body.employer_uuid);
  if (employerId === undefined) throw invalidReference('employer_uuid', 'employer');
  const filed = await resolveCategory(body);
  const matchText = paycheckMatchText(body.description);
  const inserted = await refusingTextTooLong(() =>
    getDb()
      .insertInto('paycheck_category_rules')
      .values({
        employer_id: employerId,
        match_text: matchText,
        builtin_type: filed.builtin_type,
        category_id: filed.category_id,
        created_by_user_id: userId,
        updated_by_user_id: userId,
      })
      .onConflict((oc) => oc.columns(['tenant_id', 'employer_id', 'match_text']).doNothing())
      .returning('id')
      .executeTakeFirst(),
  );
  if (!inserted) {
    const existing = await getDb()
      .selectFrom('paycheck_category_rules')
      .select('uuid')
      .where('employer_id', '=', employerId)
      .where('match_text', '=', matchText)
      .executeTakeFirstOrThrow();
    throw ruleExists(existing.uuid);
  }
  return ruleById(inserted.id);
}

/** PUT /api/paycheck-category-rules/:uuid: file the description under another category. */
export async function updateRule(uuid: string, body: PaycheckCategoryRuleUpdateBody, userId: number): Promise<PaycheckCategoryRuleResponse> {
  const row = await getDb().selectFrom('paycheck_category_rules').select('id').where('uuid', '=', uuid).forUpdate().executeTakeFirst();
  if (!row) throw ruleNotFound();
  const filed = await resolveCategory(body);
  await getDb()
    .updateTable('paycheck_category_rules')
    .set({ builtin_type: filed.builtin_type, category_id: filed.category_id, updated_by_user_id: userId })
    .where('id', '=', row.id)
    .execute();
  return ruleById(row.id);
}

export async function deleteRule(uuid: string): Promise<void> {
  const deleted = await getDb().deleteFrom('paycheck_category_rules').where('uuid', '=', uuid).returning('id').executeTakeFirst();
  if (!deleted) throw ruleNotFound();
}

/**
 * The rules a paycheck's lines make for its employer: one for each description filed for the
 * first time (the first line's category, when two lines of the paycheck share a description), and
 * none where a rule is there already, whatever it says.
 */
export async function rememberRules(employerId: number, lines: readonly { description: string; filed: FiledCategory }[], userId: number): Promise<void> {
  const seen = new Set<string>();
  const rows = [];
  for (const line of lines) {
    const matchText = paycheckMatchText(line.description);
    if (matchText === '' || seen.has(matchText)) continue;
    seen.add(matchText);
    rows.push({
      employer_id: employerId,
      match_text: matchText,
      builtin_type: line.filed.builtin_type,
      category_id: line.filed.category_id,
      created_by_user_id: userId,
      updated_by_user_id: userId,
    });
  }
  if (rows.length === 0) return;
  await getDb()
    .insertInto('paycheck_category_rules')
    .values(rows)
    .onConflict((oc) => oc.columns(['tenant_id', 'employer_id', 'match_text']).doNothing())
    .execute();
}
