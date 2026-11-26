import { describe, it, expect } from 'vitest';
import { callToolValidated, describeCall, makeFetchStub } from './harness.js';

const U = (n: number) => `019a3b2c-1d2e-7f00-8a00-${n.toString(16).padStart(12, '0')}`;

describe('a tag rule\'s description text through the MCP tools', () => {
  it('sends a description condition as typed (a space at either end is part of it)', async () => {
    const stub = makeFetchStub({});
    await callToolValidated(stub.fetchImpl, 'update_tag_rule', {
      uuid: U(1), name: 'Inc', tagUuid: U(2), appliesTo: 'transactions', mode: 'two_way', isActive: true,
      conditions: { field: 'group', not: false, match: 'all', conditions: [{ field: 'description', not: false, method: 'ends_with', text: { untrusted: ' INC' } }] },
    });
    const body = (describeCall(stub.calls[0]!) as { body: any }).body;
    console.log('sent', JSON.stringify(body.conditions));
    expect(body.conditions.conditions[0].text).toBe(' INC');
  });
});
