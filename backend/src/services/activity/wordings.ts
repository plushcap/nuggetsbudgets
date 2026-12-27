import { activityKind, activityWordingKey, type ActivityKind } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';

/** What a person said the rows of an account with the same wording are (activity_wordings). */

export interface StoredActivity {
  kind: ActivityKind;
  /** The household's own type under the kind (investment_activity_types.id). */
  typeId: number | null;
}

const ruleKey = (accountId: number, key: string, moneyIn: boolean): string => `${accountId}|${moneyIn}|${key}`;

/** The wordings settled in the accounts, to look a row's up in. */
export async function activityWordings(accountIds: readonly number[]): Promise<{ of(accountId: number, text: string, cents: number): StoredActivity | null }> {
  const rows = accountIds.length === 0 ? [] : await getDb().selectFrom('activity_wordings').select(['account_id', 'wording_key', 'money_in', 'kind', 'activity_type_id']).where('account_id', 'in', [...accountIds]).execute();
  const rules = new Map(rows.map((row) => [ruleKey(row.account_id, row.wording_key, row.money_in), { kind: activityKind.parse(row.kind), typeId: row.activity_type_id }]));
  const accounts = new Set(rows.map((row) => row.account_id));
  // A bank repeats the same few texts for years.
  const keys = new Map<string, string>();
  const keyOf = (text: string): string => {
    const key = keys.get(text) ?? activityWordingKey(text);
    keys.set(text, key);
    return key;
  };
  return {
    of: (accountId, text, cents) => (accounts.has(accountId) && cents !== 0 ? (rules.get(ruleKey(accountId, keyOf(text), cents > 0)) ?? null) : null),
  };
}
