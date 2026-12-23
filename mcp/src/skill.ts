import { readFileSync } from 'node:fs';
import { SkillsExtension, memorySkillFiles } from '@modelcontextprotocol/server/ext/skills';

/**
 * The skill that ships with Nuggets: what is expected of an agent in Agent Chat. One file,
 * skills/nuggets-agent/SKILL.md beside src and dist, served three ways: by the get_agent_guide tool
 * (any client), as a skill over MCP (clients that take them), and as a download in Settings → MCP
 * Access.
 */
export const AGENT_SKILL_NAME = 'nuggets-agent';

/** The skill's file, as it is downloaded: front matter and text. */
export const AGENT_SKILL = readFileSync(new URL(`../skills/${AGENT_SKILL_NAME}/SKILL.md`, import.meta.url), 'utf8');

/** Its text without the front matter, for a tool's answer. */
export const AGENT_GUIDE = AGENT_SKILL.replace(/^---\n[\s\S]*?\n---\n/, '').trim();

/** The skill as a skill over MCP; one instance serves every request's server. */
export const agentSkills = await SkillsExtension.load(memorySkillFiles({ [`${AGENT_SKILL_NAME}/SKILL.md`]: AGENT_SKILL }), { strict: true });
