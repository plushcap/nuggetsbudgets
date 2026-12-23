import { AGENT_HOURLY_PROMPT } from '@nuggets/shared';
import { describe, expect, it } from 'vitest';
import { AGENT_GUIDE, AGENT_SKILL, AGENT_SKILL_NAME, agentSkills } from '../src/skill.js';
import { ALL_TOOLS } from '../src/tools/index.js';
import { CHAT_INBOX } from './chatFixture.js';
import { callTool, makeFetchStub, resultJson } from './harness.js';

describe('the skill that ships with the app', () => {
  it('is one valid skill, named as its folder, with a description a client can choose it by', () => {
    expect(agentSkills.entries).toHaveLength(1);
    const front = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(AGENT_SKILL);
    expect(front?.[1]).toBe(AGENT_SKILL_NAME);
    expect(front?.[2]?.length).toBeLessThanOrEqual(1024);
  });

  it('is short enough to read at the start of every run', () => {
    expect(AGENT_SKILL.length).toBeLessThan(6_000);
  });

  it.each([['the skill', AGENT_SKILL], ['the hourly prompt', AGENT_HOURLY_PROMPT]])('names only tools there are: %s', (_, text) => {
    const tools = new Set(ALL_TOOLS.map((tool) => tool.name));
    const named = text.match(/\b(?:get|list|start|reply|react|mark|close)_[a-z_]+\b/g) ?? [];
    expect(named).toContain('get_chat_inbox');
    expect(named.filter((name) => !tools.has(name))).toEqual([]);
  });

  it('comes from get_agent_guide with who the agent is, in any client', async () => {
    const result = resultJson(await callTool(makeFetchStub(CHAT_INBOX).fetchImpl, 'get_agent_guide', {}));
    expect(result).toEqual({
      agent: { name: 'Receipts agent', purpose: 'Splits orders', on_behalf_of: 'Josh Kohl', is_default: true },
      access_level: null,
      waiting_on_you: 2,
      guide: AGENT_GUIDE,
    });
    expect(AGENT_GUIDE.startsWith('# Working as a Nuggets agent')).toBe(true);
  });
});
