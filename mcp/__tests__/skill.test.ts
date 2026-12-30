import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_HOURLY_PROMPT } from '@nuggets/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AGENT_GUIDE, AGENT_SKILL, AGENT_SKILL_NAME, skills } from '../src/skill.js';
import { ALL_TOOLS } from '../src/tools/index.js';
import { CHAT_INBOX } from './chatFixture.js';
import { callTool, makeFetchStub, resultJson } from './harness.js';

const FOLDER = fileURLToPath(new URL('../skills/', import.meta.url));
const FILES = globSync('**/*.md', { cwd: FOLDER }).map((path) => ({ path: path.replaceAll('\\', '/'), text: readFileSync(join(FOLDER, path), 'utf8') }));
/** Every word of the tools' definitions: their names, arguments, and what their descriptions name. */
const DEFINED = new Set(
  JSON.stringify(
    ALL_TOOLS.map(({ name, config: { description, inputSchema } }) => [
      name,
      description,
      z.toJSONSchema(inputSchema instanceof z.ZodType ? inputSchema : z.object(inputSchema), { unrepresentable: 'any', io: 'input' }),
    ])
  ).match(/\w+/g)
);
/** What the skills name that no definition does: the API's own fields and codes, each looked up in its code. */
const FROM_THE_API = new Set(
  `CONTRIBUTION_CAPPED NO_ACTIVE_TENANT SPENDING_UNDERSTATED assigned_to budget_matching_confidence budget_matching_method budget_period_id
  calculated_balance calculated_remaining close_first external_link external_transaction_id federal_rules_year holdings_value import_balance
  import_balance_date import_last_error_code import_last_sync imported_balance is_envelope_account is_held is_split_parent market_value netWorthPct never_recorded
  parent_transaction_id portfolioPct price_age_days record_ recurring_amount_varies require_zero_balance rolloverEnabled
  rollover_target_ startingAmount state_rules_year unpriced_securities`.split(/\s+/)
);

describe('the skills that ship with the app', () => {
  it('are each served, with a description a client can choose it by', () => {
    expect(skills.entries.map((entry) => entry.frontmatter.name).sort()).toEqual([
      'check-w2-against-paystubs',
      'classify-transactions',
      'clean-up-merchants',
      'explain-budget-numbers',
      'file-documents',
      'import-paycheck',
      'ledger-basics',
      'manage-bills-and-envelopes',
      'nuggets-agent',
      'plan-retirement',
      'prepare-month-close',
      'prepare-tax-filing',
      'reconcile-account',
      'record-investments',
      'record-stock-grants',
      'review-investments',
      'save-store-orders',
      'track-dividends',
      'track-investment-activity',
    ]);
    for (const { frontmatter } of skills.entries) {
      expect(frontmatter.description.length, frontmatter.name).toBeLessThanOrEqual(1024);
      expect(frontmatter.description, frontmatter.name).toMatch(/\bUse (when|at|before|for)\b/);
    }
  });

  it('are Markdown throughout, which is all get_skill returns', () => {
    const files = globSync('**/*', { cwd: FOLDER, withFileTypes: true }).filter((entry) => entry.isFile());
    expect(files.map(({ name }) => name).filter((name) => !name.endsWith('.md'))).toEqual([]);
    expect(files).toHaveLength(FILES.length);
  });

  it.each(FILES)('name only tools, arguments and fields there are: $path', ({ text }) => {
    const code = [...text.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]!).join(' ');
    const named = code.match(/[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]*)+|[a-z]+[A-Z][A-Za-z]*/g) ?? [];
    expect(named.filter((name) => !DEFINED.has(name) && !FROM_THE_API.has(name))).toEqual([]);
  });

  it.each(FILES)('link only files there are: $path', ({ path, text }) => {
    const links = [...text.matchAll(/\]\(([^)#]+)\)/g)].map((match) => match[1]!);
    expect(links.filter((link) => !existsSync(join(FOLDER, dirname(path), link)))).toEqual([]);
  });
});

describe('the skills as tools, for a client that takes none over MCP', () => {
  const api = makeFetchStub().fetchImpl;
  const front = /^---\n[\s\S]*?\n---\n/;
  // get_agent_guide gives the agent's own.
  const jobs = skills.entries.map((entry) => entry.frontmatter).filter(({ name }) => name !== AGENT_SKILL_NAME);

  it('list every other skill served, with when to use it in plain text', async () => {
    expect(resultJson(await callTool(api, 'list_skills', {}))).toEqual({
      skills: jobs.map(({ name, description }) => ({ name, when_to_use: description })),
    });
  });

  it.each(jobs.map(({ name }) => name))('give the whole text and files of %s', async (name) => {
    const own = FILES.filter(({ path }) => path.startsWith(`${name}/`)).map(({ path, text }) => ({ path: path.slice(name.length + 1), text }));
    expect(resultJson(await callTool(api, 'get_skill', { name }))).toEqual({
      name,
      text: own.find(({ path }) => path === 'SKILL.md')!.text.replace(front, '').trim(),
      files: own.filter(({ path }) => path !== 'SKILL.md'),
    });
  });

  it('give the file classify-transactions links to', async () => {
    const { files } = resultJson(await callTool(api, 'get_skill', { name: 'classify-transactions' })) as { files: { path: string }[] };
    expect(files.map(({ path }) => path)).toEqual(['references/special-cases.md']);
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
