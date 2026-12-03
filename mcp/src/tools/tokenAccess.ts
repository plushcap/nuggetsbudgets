import { mcpAccessLevelName } from '@nuggets/shared';
import { defineTools } from './helpers.js';

/**
 * The calling token's own access: what the API read for this request (ToolContext.access), so it
 * calls no route. The token's owner sets it in the app; no tool changes it.
 */
export const TOKEN_ACCESS_TOOLS = defineTools({ untrustedFields: [] }, (tool) => {
  tool({
    name: 'get_token_access',
    title: 'Get this token’s access level',
    description:
      'Return the access level of the token you are using now: level (1 to 4; an Off token is refused, with token_level 0) and its name, ' +
      'and while its owner has raised it for a while, raisedUntil (when the raise ends) and fallbackLevel (the level it goes back to then); both are null otherwise. ' +
      'Each tool’s description ends with the level it needs. Only the user changes the level, in Settings → MCP Access; no tool does.',
    inputSchema: {},
    readOnly: true,
    routes: [],
    handler: async (_args, { access }) => {
      if (access === undefined) return { level: null, levelName: 'Unknown: this server didn’t say', raisedUntil: null, fallbackLevel: null };
      return {
        level: access.level,
        levelName: mcpAccessLevelName(access.level),
        raisedUntil: access.raisedUntil,
        fallbackLevel: access.fallbackLevel,
      };
    },
  });
});
