import { describe, it, expect, afterEach, vi } from 'vitest';
import { mockApi, apiError } from '../../../test/apiServer';
import { tagRule, tagRuleTestAnswer, uuidFor } from '../../../test/fixtures';
import { createTagRule, deleteTagRule, getTagRule, getTagRules, reorderTagRules, testTagRule, updateTagRule } from '../tagRules';
import { AnswerContractError } from '../parseAnswer';
import type { TagRuleWriteInput } from '@nuggets/shared';

const merchant = uuidFor(33, 1);
const write: TagRuleWriteInput = {
  name: 'Costco',
  tag_uuid: uuidFor(34, 1),
  applies_to: 'transactions',
  mode: 'two_way',
  is_active: true,
  conditions: { field: 'group', not: false, match: 'all', conditions: [{ field: 'merchant', not: false, uuids: [merchant], subcategories: true }] },
};

afterEach(() => vi.unstubAllGlobals());

describe('the tag rules API client', () => {
  it('lists every rule, or those naming one row, with the filter in the query', async () => {
    const api = mockApi({ 'GET /tag-rules': { rules: [tagRule(1), tagRule(2)] } });
    const all = await getTagRules();
    expect(all.map((rule) => rule.name)).toEqual(['Rule 1', 'Rule 2']);
    // A count comes back as a number, whichever way the server wrote it.
    expect(all[0]?.tagged.transactions).toBe(3);
    await getTagRules({ merchant_uuid: merchant });
    const [first, second] = api.calls('GET /tag-rules');
    expect(first?.query.toString()).toBe('');
    expect(second?.query.get('merchant_uuid')).toBe(merchant);
  });

  it('reads one rule by its uuid', async () => {
    const rule = tagRule(4);
    const api = mockApi({ 'GET /tag-rules/:uuid': rule });
    expect((await getTagRule(rule.uuid)).uuid).toBe(rule.uuid);
    expect(api.calls('GET /tag-rules/:uuid')[0]?.params.uuid).toBe(rule.uuid);
  });

  it('creates, updates and deletes a rule with the whole rule as the body', async () => {
    const rule = tagRule(5);
    const api = mockApi({
      'POST /tag-rules': { status: 201, body: rule },
      'PUT /tag-rules/:uuid': rule,
      'DELETE /tag-rules/:uuid': { success: true, message: 'Tag rule deleted' },
    });
    await createTagRule(write);
    await updateTagRule(rule.uuid, { ...write, is_active: false });
    await deleteTagRule(rule.uuid);
    expect(api.calls('POST /tag-rules')[0]?.body).toEqual(write);
    expect(api.calls('PUT /tag-rules/:uuid')[0]?.body).toEqual({ ...write, is_active: false });
    expect(api.calls('DELETE /tag-rules/:uuid')[0]?.params.uuid).toBe(rule.uuid);
  });

  it('puts the rules in a new order: every uuid, first tried first', async () => {
    const api = mockApi({ 'PUT /tag-rules/order': { rules: [tagRule(2), tagRule(1)] } });
    const rules = await reorderTagRules([tagRule(2).uuid, tagRule(1).uuid]);
    expect(rules.map((rule) => rule.name)).toEqual(['Rule 2', 'Rule 1']);
    expect(api.calls('PUT /tag-rules/order')[0]?.body).toEqual({ uuids: [tagRule(2).uuid, tagRule(1).uuid] });
  });

  it('tests a draft’s conditions', async () => {
    const answer = tagRuleTestAnswer({ matches: { transactions: '12', budget_items: 0 } as never });
    const api = mockApi({ 'POST /tag-rules/test': answer });
    const result = await testTagRule({ applies_to: 'transactions', conditions: write.conditions });
    expect(result.matches.transactions).toBe(12);
    expect(api.calls('POST /tag-rules/test')[0]?.body).toEqual({ applies_to: 'transactions', conditions: write.conditions });
  });

  it('rejects with the server’s refusal, and with the contract error for an answer its schema refuses', async () => {
    mockApi({
      'POST /tag-rules': apiError(409, 'A ledger has at most 500 tag rules', 'TOO_MANY_TAG_RULES'),
      'GET /tag-rules': { rules: [{ ...tagRule(1), mode: 'sideways' }] },
    });
    await expect(createTagRule(write)).rejects.toMatchObject({ status: 409, code: 'TOO_MANY_TAG_RULES' });
    await expect(getTagRules()).rejects.toBeInstanceOf(AnswerContractError);
  });
});
