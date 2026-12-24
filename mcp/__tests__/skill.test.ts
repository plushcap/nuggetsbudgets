import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_HOURLY_PROMPT } from '@nuggets/shared';
import { describe, expect, it } from 'vitest';
import { AGENT_GUIDE, AGENT_SKILL, AGENT_SKILL_NAME, skills } from '../src/skill.js';
import { ALL_TOOLS } from '../src/tools/index.js';
import { CHAT_INBOX } from './chatFixture.js';
import { callTool, makeFetchStub, resultJson } from './harness.js';

const FOLDER = fileURLToPath(new URL('../skills/', import.meta.url));
const FILES = globSync('**/*.md', { cwd: FOLDER }).map((path) => ({ path: path.replaceAll('\\', '/'), text: readFileSync(join(FOLDER, path), 'utf8') }));
const TOOLS = new Set(ALL_TOOLS.map((tool) => tool.name));

describe('the skills that ship with the app', () => {
  it('are each served, with a description a client can choose it by', () => {
    const folders = FILES.filter(({ path }) => path.endsWith('/SKILL.md')).map(({ path }) => dirname(path));
    expect(skills.entries.map((entry) => entry.frontmatter.name).sort()).toEqual(folders.sort());
    for (const { frontmatter } of skills.entries) {
      expect(frontmatter.description.length, frontmatter.name).toBeLessThanOrEqual(1024);
      expect(frontmatter.description, frontmatter.name).toMatch(/\bUse (when|at|before|for)\b/);
    }
  });

  it.each(FILES)('name only tools there are: $path', ({ text }) => {
    // A name in backticks that starts as a tool's does, but for the fields and codes that do too.
    const verbs = new Set([...TOOLS].map((name) => name.split('_')[0]));
    const fields = new Set(['close_first', 'record_', 'review_status']);
    const named = [...text.matchAll(/`([a-z][a-z0-9]*_[a-z0-9_]*)/g)].map((match) => match[1]!);
    expect(named.filter((name) => verbs.has(name.split('_')[0]!) && !TOOLS.has(name) && !fields.has(name))).toEqual([]);
  });

  it.each(FILES)('link only files there are: $path', ({ path, text }) => {
    const links = [...text.matchAll(/\]\(([^)#]+)\)/g)].map((match) => match[1]!);
    expect(links.filter((link) => !existsSync(join(FOLDER, dirname(path), link)))).toEqual([]);
  });
});

describe('the skill that says how to work as an agent', () => {
  it('is named as its folder, with a description a client can choose it by', () => {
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
      agent: { name: 'Receipts agent', purpose: 'Splits orders', on_behalf_of: 'Josh Kay', is_default: true },
      access_level: null,
      waiting_on_you: 2,
      guide: AGENT_GUIDE,
    });
    expect(AGENT_GUIDE.startsWith('# Working as a Nuggets agent')).toBe(true);
  });
});
