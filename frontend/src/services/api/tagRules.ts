/**
 * Tag rules, and category rules (the tag rules that give a category): the ledger's ordered list
 * (all of them, those giving tags or categories, or those naming one account, merchant, budget
 * item, category or tag), one rule, writing them, their order, and what a draft rule's
 * conditions match now. Every write runs the rules again over the ledger before it answers, so
 * an answer's `tagged` counts are what the rule tags. Each answer is read with its
 * `@nuggets/shared` response schema.
 */
import {
  queryString,
  tagDoneResponseSchema,
  tagRuleListQuery,
  tagRuleListResponseSchema,
  tagRuleResponseSchema,
  tagRuleTestResponseSchema,
  type TagRuleGives,
  type TagRuleListQuery,
  type TagRuleResponse,
  type TagRuleTestInput,
  type TagRuleTestResponse,
  type TagRuleWriteInput,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPost, apiPut } from './base';
import { parseAnswer } from './parseAnswer';

export type TagRule = TagRuleResponse;
export type TagRuleFilter = TagRuleListQuery;
export type TagRuleTestResult = TagRuleTestResponse;

/** The ledger's rules in their order: every one, or those `filter` names (what they give, a row they name, or their tag). */
export const getTagRules = async (filter: TagRuleFilter = {}): Promise<TagRule[]> =>
  parseAnswer(
    tagRuleListResponseSchema,
    await apiGet<unknown>(
      `/tag-rules${queryString(tagRuleListQuery, {
        gives: filter.gives,
        account_uuid: filter.account_uuid,
        merchant_uuid: filter.merchant_uuid,
        budget_item_uuid: filter.budget_item_uuid,
        category_uuid: filter.category_uuid,
        tag_uuid: filter.tag_uuid,
      })}`,
    ),
    'tag rules',
  ).rules;

/** One rule, with the rows its conditions name (deleted ones as nulls) and what it tags now. */
export const getTagRule = async (uuid: string): Promise<TagRule> =>
  parseAnswer(tagRuleResponseSchema, await apiGet<unknown>(`/tag-rules/${encodeURIComponent(uuid)}`), 'tag rule');

/** A new rule, last in the order. */
export const createTagRule = async (rule: TagRuleWriteInput): Promise<TagRule> =>
  parseAnswer(tagRuleResponseSchema, await apiPost<unknown>('/tag-rules', rule), 'tag rule');

/** The whole rule written again (its name, tag, kind, mode, on or off, and conditions). */
export const updateTagRule = async (uuid: string, rule: TagRuleWriteInput): Promise<TagRule> =>
  parseAnswer(tagRuleResponseSchema, await apiPut<unknown>(`/tag-rules/${encodeURIComponent(uuid)}`, rule), 'tag rule');

/** Delete a rule: the tags it gave (two-way) come off. */
export const deleteTagRule = async (uuid: string): Promise<void> => {
  parseAnswer(tagDoneResponseSchema, await apiDelete<unknown>(`/tag-rules/${encodeURIComponent(uuid)}`), 'deleted tag rule');
};

/**
 * Put the rules in the order `uuids` names (first tried first): every rule of the ledger, or with
 * `gives` every rule of that kind, which take the places they hold between them (the other
 * kind's stay where they are). Answers the rules it named.
 */
export const reorderTagRules = async (uuids: readonly string[], gives?: TagRuleGives): Promise<TagRule[]> =>
  parseAnswer(tagRuleListResponseSchema, await apiPut<unknown>('/tag-rules/order', gives ? { uuids, gives } : { uuids }), 'tag rule order').rules;

/** What a draft rule's conditions match now: the counts, the latest transactions and the budget items. */
export const testTagRule = async (draft: TagRuleTestInput): Promise<TagRuleTestResult> =>
  parseAnswer(tagRuleTestResponseSchema, await apiPost<unknown>('/tag-rules/test', draft), 'tag rule test');
