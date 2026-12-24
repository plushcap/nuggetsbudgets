import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';

const SKILLS = new URL('../skills/', import.meta.url);

/**
 * Every skill that ships with Nuggets, a folder each in skills/ beside src and dist, as skills over
 * MCP: how to use the tools for one job, for any household's agent. A client that takes skills
 * lists them and loads one when its description fits. Read once, at startup; one instance serves
 * every request's server.
 */
export const skills: SkillCatalog = await loadSkills(fileURLToPath(SKILLS), { strict: true });

/**
 * The one that says what is expected of an agent in Agent Chat. It is served two more ways: by the
 * get_agent_guide tool (any client), and as a download in Settings → MCP Access.
 */
export const AGENT_SKILL_NAME = 'nuggets-agent';

/** The skill's file, as it is downloaded: front matter and text. */
export const AGENT_SKILL = readFileSync(new URL(`${AGENT_SKILL_NAME}/SKILL.md`, SKILLS), 'utf8');

/** Its text without the front matter, for a tool's answer. */
export const AGENT_GUIDE = AGENT_SKILL.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
