import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';

const SKILLS = fileURLToPath(new URL('../skills/', import.meta.url));

/**
 * Every skill that ships with Nuggets, a folder each in skills/ beside src and dist, as skills over
 * MCP: how to use the tools for one job, for any household's agent. A client that takes skills
 * lists them and loads one when its description fits. Read once, at startup; one instance serves
 * every request's server.
 */
export const skills: SkillCatalog = await loadSkills(SKILLS, { strict: true });

/**
 * The one that says what is expected of an agent in Agent Chat. It is served two more ways: by the
 * get_agent_guide tool (any client), and as a download in Settings → MCP Access.
 */
export const AGENT_SKILL_NAME = 'nuggets-agent';

/** The skill's file, as it is downloaded: front matter and text. */
export const AGENT_SKILL = readFileSync(join(SKILLS, AGENT_SKILL_NAME, 'SKILL.md'), 'utf8');

const withoutFrontMatter = (text: string) => text.replace(/^---\n[\s\S]*?\n---\n/, '').trim();

/** Its text without the front matter, for a tool's answer. */
export const AGENT_GUIDE = withoutFrontMatter(AGENT_SKILL);

export interface SkillText {
  readonly name: string;
  readonly description: string;
  /** SKILL.md without its front matter. */
  readonly text: string;
  /** The skill's other files, which its text links to by these paths. */
  readonly files: readonly { readonly path: string; readonly text: string }[];
}

const JOB_SKILLS = skills.entries.filter(({ frontmatter }) => frontmatter.name !== AGENT_SKILL_NAME);

/**
 * The other skills as text, for the tools that give them to a client that takes no skills over MCP.
 * The agent's own is left out: get_agent_guide gives it, and a listing would have it read twice.
 */
export const SKILL_TEXTS: readonly SkillText[] = JOB_SKILLS.map(({ frontmatter: { name, description } }) => ({
  name,
  description,
  text: withoutFrontMatter(readFileSync(join(SKILLS, name, 'SKILL.md'), 'utf8')),
  files: globSync('**/*.md', { cwd: join(SKILLS, name) })
    .filter((path) => path !== 'SKILL.md')
    .sort()
    .map((path) => ({ path: path.replaceAll('\\', '/'), text: readFileSync(join(SKILLS, name, path), 'utf8') })),
}));
