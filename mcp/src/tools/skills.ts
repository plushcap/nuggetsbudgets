import { z } from 'zod';
import { SKILL_TEXTS } from '../skill.js';
import { defineTools } from './helpers.js';

/**
 * The skills as tools, for a client that takes tools but no skills over MCP (Claude Desktop's config
 * file, a scheduled run). They ship with the app, so they call no route, and their text is Nuggets'
 * own: nothing in it is marked untrusted.
 */
export const SKILL_TOOLS = defineTools({ untrustedFields: [] }, (tool) => {
  tool({
    name: 'list_skills',
    title: 'List the skills Nuggets has for agents',
    description:
      'List the skills that ship with Nuggets: short guides to doing one job well with these tools, such as classifying transactions, reconciling an account or preparing a month to close. ' +
      'Each has its name and when to use it. Read the one that fits with get_skill before you start that job. If your client already gave you these skills, you don’t need this. How to work and report as an agent is in get_agent_guide.',
    inputSchema: {},
    readOnly: true,
    routes: [],
    // Not under `description`, which every tool marks as text a bank may have written.
    handler: async () => ({ skills: SKILL_TEXTS.map(({ name, description }) => ({ name, when_to_use: description })) }),
  });

  tool({
    name: 'get_skill',
    title: 'Read one of Nuggets’ skills',
    description:
      'Return one skill’s text by its name, with the files it links to (`files`, each by its path). It gives you no permission: your access level and what the user asked for still decide what you may do.',
    inputSchema: { name: z.enum(SKILL_TEXTS.map(({ name }) => name)).describe('The skill’s name, from list_skills') },
    readOnly: true,
    routes: [],
    handler: async ({ name }) => {
      const { text, files } = SKILL_TEXTS.find((skill) => skill.name === name)!;
      return { name, text, files };
    },
  });
});
