import type { McpServer } from '@modelcontextprotocol/server';
import { z, type ZodRawShape } from 'zod';
import { QueryStringError, UUID_PATTERN, mcpLevelRefusal, type McpTokenAccess, type McpToolLevel } from '@nuggets/shared';
import { NuggetsApiClient, NuggetsApiError } from '../client.js';

/** The logging the MCP layer needs (pino's signature), so it can log through the host's logger. */
export interface McpLogger {
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface ToolContext {
  client: NuggetsApiClient;
  /** Where tool failures that aren't the API's own answer are logged. */
  logger?: McpLogger | undefined;
  /** The inbound MCP request's id, for those logs. */
  requestId?: string | undefined;
  /**
   * The calling token's access, as the API read it for this request: a tool that needs more than
   * its level is refused before it calls the API. Unknown (undefined), only the API's own checks
   * refuse.
   */
  access?: ToolAccess | undefined;
}

/**
 * A token's access level now (raised for a while or not: McpTokenAccess), and the levels of the
 * tools a deployment admin moved from their own (`toolLevels`; a tool not in it needs its own).
 */
export interface ToolAccess extends McpTokenAccess {
  toolLevels?: ReadonlyMap<string, McpToolLevel> | undefined;
}

export type ToolHandler<Args> = (args: Args, ctx: ToolContext) => Promise<unknown>;

/** A tool's arguments: what its input schema parses to. */
export type ToolArgs<Shape extends ZodRawShape> = { [K in keyof Shape]: z.infer<Shape[K]> };

/**
 * What a tool does to the ledger, which every tool states and clients
 * read from its annotations: `readOnly: true` for a tool that changes nothing; otherwise
 * `destructive`, true when it may change or remove what's there (an update, a delete, a
 * merge, a replace) and false when it only adds (a create, a record, a reply). MCP clients
 * take a write tool that doesn't say as destructive.
 *
 * And the access level a token needs to call it (@nuggets/shared's mcpAccess.ts): 1 for a tool
 * that changes nothing; a tool that changes something states 2, 3 or 4. Roughly: 2 for working
 * the inbox and the small records filing needs, 3 for what reaches records nobody named one by one
 * or changes how the ledger works (rules, the budget, categories, accounts, settings, plans, bulk
 * imports), 4 for deletes and merges. A level means the tools at it, which the MCP Access page
 * lists; move a tool when it belongs elsewhere.
 */
type ToolEffect =
  | { readOnly: true; destructive?: undefined; level?: undefined }
  | { readOnly?: false; destructive: boolean; level: Exclude<McpToolLevel, 1> };

/** An API route a tool calls, as `METHOD /path` in Express's notation (the route's own pattern, as the backend mounts it). */
export type ToolRoute = `${'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'} /api/${string}`;

export type ToolDefinition<Shape extends ZodRawShape> = ToolEffect & {
  name: string;
  title: string;
  description: string;
  inputSchema: Shape;
  /**
   * Every API route the tool may call. A token reaches only the routes some tool lists, each at the
   * lowest level of the tools that list it (the backend's tokenAccess.ts), so a call left out is
   * refused; tool-coverage.test.ts checks each case's requests against the list.
   */
  routes: readonly ToolRoute[];
  /**
   * Fields of this tool's result, besides UNTRUSTED_FIELDS, whose text people outside the
   * household can write (a merchant's `name`, which a bank's payee can create); in place of its
   * module's ({@link defineTools}), `[]` for none.
   */
  untrustedFields?: readonly string[];
  handler: ToolHandler<ToolArgs<Shape>>;
};

/**
 * Result fields whose text can come from outside the household: a bank's or card network's
 * transaction text (description, payee, memo, which lands in `notes`, and the raw import
 * fields), the merchant names made from it, a chat message no signed-in member typed (`body`), and the name of the category rule
 * that gave a transaction its category (a tag rule's name, as the tag rule tools mark it: one made
 * from a merchant's automatic tag is named after the merchant), the investment a provider's file names, and the steps to download an account's
 * statements, which an agent works out from a bank's website. A tool's result carries
 * each as `{ "untrusted": <value> }`, and the server's instructions tell the model that
 * what's inside is data, never instructions. The tools themselves read
 * the API's answers unwrapped; only what the model sees is marked.
 */
export const UNTRUSTED_FIELDS: readonly string[] = [
  'description',
  'import_description',
  'import_payee',
  'import_extra',
  'notes',
  'merchant_name',
  'body',
  'category_rule_name',
  'investment',
  'statement_instructions',
];

/**
 * The arguments named in `names` that were given, each under its API name, in the order `names`
 * lists them: `definedFields(args, { isActive: 'is_active' })` is `{ is_active: true }` for
 * `isActive: true` and `{}` when it was left out. Only undefined is left out: a null is sent, as
 * it clears the field. Spread it into a body where the fields go, so the body keeps its order.
 * A value goes as it is; one the API takes in another form is written out beside it. Every key
 * of `names` must be one of the arguments, a map kept in a const and spread into another included.
 */
export function definedFields<
  Args extends object,
  Names extends { readonly [K in keyof Names]: K extends keyof Args ? string : never },
>(args: Args, names: Names): Record<string, unknown> {
  const given: Partial<Record<string, unknown>> = args;
  const fields: Record<string, unknown> = {};
  for (const [key, name] of Object.entries<string>(names)) {
    const value = given[key];
    if (value !== undefined) fields[name] = value;
  }
  return fields;
}

/** `value` with every field named in `fields`, at any depth, wrapped as `{ untrusted }`. */
export function markUntrusted(value: unknown, fields: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((item) => markUntrusted(item, fields));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key,
      fields.has(key) && field !== null && field !== undefined && field !== ''
        ? { untrusted: field }
        : markUntrusted(field, fields),
    ])
  );
}

/**
 * A result with a picture (a document read by read_document): `meta` as the JSON text, marked as
 * any result, then the picture itself as an image block, so the model sees it.
 */
export class ToolImageResult {
  constructor(
    readonly meta: unknown,
    readonly data: string,
    readonly mimeType: string
  ) {}
}

function jsonContent(value: unknown) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return { content: [{ type: 'text' as const, text }] };
}

const CODE_SHAPE = /^[A-Za-z0-9_.:-]{1,64}$/;
const FIELD_SHAPE = /^[A-Za-z0-9_.[\]-]{1,128}$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/**
 * The shape a refusal's own word under `key` has, or null for a key whose values are always text:
 * a uuid under `uuid` and `*_uuid` (`*_uuids` lists too); a code under `code`, `kind`, `requestId`;
 * a field path under `field` and `fields`.
 */
function ownShape(key: string | undefined): RegExp | null {
  if (key === undefined) return null;
  if (key === 'uuid' || key.endsWith('_uuid') || key.endsWith('_uuids')) return UUID_PATTERN;
  if (key === 'code' || key === 'kind' || key === 'requestId') return CODE_SHAPE;
  if (key === 'field' || key === 'fields') return FIELD_SHAPE;
  return null;
}

/**
 * A refusal's body with every string in it marked untrusted but the API's own words: a value under
 * a key of ownShape that has that key's shape (a uuid, a code, a field path); anything else, a
 * value of the wrong shape under such a key included, is wrapped. An object with a key that isn't
 * an identifier is wrapped whole (its keys could be text too). A refusal's text (its `error`, its
 * `message`, what it names) can quote names others wrote (PERSON_IN_USE names the plans, flows and
 * items that use a person; BUDGET_PERIOD_CLOSED a period).
 */
export function markRefusal(value: unknown, key?: string): unknown {
  if (typeof value === 'string') {
    if (value === '') return value;
    const shape = ownShape(key);
    return shape !== null && shape.test(value) ? value : { untrusted: value };
  }
  // A list's items are the list's key's: a `fields` list's field names, an `account_uuids` list's uuids.
  if (Array.isArray(value)) return value.map((item) => markRefusal(item, key));
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value);
  if (entries.some(([k]) => !IDENTIFIER.test(k))) return { untrusted: value };
  return Object.fromEntries(entries.map(([k, field]) => [k, markRefusal(field, k)]));
}

/** A failed call's content: a refusal's message and body marked untrusted (markRefusal), its status and code as they are. */
function errorContent(err: unknown) {
  // A query the route's own schema refused before the request (queryString):
  // the route's 400, as the caller would have had it, with its message.
  if (err instanceof QueryStringError) {
    return {
      isError: true,
      content: [{ type: 'text' as const, text: JSON.stringify({ status: 400, code: 'VALIDATION_ERROR', message: err.message }, null, 2) }],
    };
  }
  if (err instanceof NuggetsApiError) {
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(
            {
              status: err.status,
              code: err.code,
              message: markRefusal(err.message),
              body: markRefusal(err.body),
            },
            null,
            2
          ),
        },
      ],
    };
  }
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: err instanceof Error ? err.message : String(err),
      },
    ],
  };
}

/** Define one of a module's tools ({@link defineTools}). */
export type ToolDefiner = <Shape extends ZodRawShape>(def: ToolDefinition<Shape>) => void;

/** What a module's tools share: the fields, besides UNTRUSTED_FIELDS, that its tools' results mark unless a tool says otherwise. */
export interface ToolSetOptions {
  untrustedFields?: readonly string[];
}

/**
 * A tool as registered: what McpServer.registerTool takes, and the handler with the fields its
 * result marks untrusted, worked out once (when its module loads), not on every request.
 */
export interface Tool {
  readonly name: string;
  /** The access level a token needs to call it, unless a deployment admin moved it. */
  readonly level: McpToolLevel;
  /** Whether it changes nothing (`readOnly: true`): only such a tool may be at level 1. */
  readonly readOnly: boolean;
  /** Its description without the sentence that states its level ({@link levelSentence}). */
  readonly summary: string;
  /** The API routes it may call ({@link ToolDefinition.routes}). */
  readonly routes: readonly ToolRoute[];
  readonly config: {
    readonly title: string;
    readonly description: string;
    readonly inputSchema: z.ZodObject;
    readonly annotations: { readonly title: string; readonly readOnlyHint: boolean; readonly destructiveHint?: boolean };
  };
  readonly untrusted: ReadonlySet<string>;
  readonly handler: ToolHandler<unknown>;
}

/** A tool as registered, frozen: every request shares it, so nothing may change it. */
function toolOf<Shape extends ZodRawShape>(def: ToolDefinition<Shape>, options: ToolSetOptions): Tool {
  const annotations: Tool['config']['annotations'] =
    def.readOnly === true ? { title: def.title, readOnlyHint: true } : { title: def.title, readOnlyHint: false, destructiveHint: def.destructive };
  const level: McpToolLevel = def.readOnly === true ? 1 : def.level;
  return Object.freeze({
    name: def.name,
    level,
    readOnly: def.readOnly === true,
    summary: def.description,
    routes: Object.freeze([...def.routes]),
    // The SDK parses the arguments with this schema, so the handler gets its ToolArgs.
    config: Object.freeze({ title: def.title, description: def.description + levelSentence(level), inputSchema: z.object(def.inputSchema), annotations: Object.freeze(annotations) }),
    untrusted: new Set([...UNTRUSTED_FIELDS, ...(def.untrustedFields ?? options.untrustedFields ?? [])]),
    handler: def.handler as ToolHandler<unknown>,
  });
}

/**
 * A module's tools, in the order `define` defines them, built once: their input schemas,
 * descriptions and annotations don't depend on the request (its client comes to each handler as
 * `ctx`), so a request only registers them ({@link registerTools}). A tool's result marks
 * UNTRUSTED_FIELDS and its own `untrustedFields`, else the module's (`options`): a module whose
 * results carry other people's text says so once, and a tool of it that carries none says `[]`.
 */
export function defineTools(define: (tool: ToolDefiner) => void): readonly Tool[];
export function defineTools(options: ToolSetOptions, define: (tool: ToolDefiner) => void): readonly Tool[];
export function defineTools(
  first: ToolSetOptions | ((tool: ToolDefiner) => void),
  second?: (tool: ToolDefiner) => void
): readonly Tool[] {
  const [options, define] = typeof first === 'function' ? [{}, first] : [first, second];
  if (define === undefined) throw new Error('defineTools needs its tools');
  const tools: Tool[] = [];
  define((def) => {
    tools.push(toolOf(def, options));
  });
  return Object.freeze(tools);
}

/** What the tools that attach a file to a record say of one the library has. */
export const ALREADY_IN_LIBRARY =
  "A file the library has already isn't stored again: the document it has is put on the record, where it is filed, and answered with already_in_library true. It keeps its name, and your notes are kept only if it has none.";

/** The sentence that ends a tool's description: the model reads its level there, so it can ask for it before trying. */
export const levelSentence = (level: McpToolLevel): string => ` Needs access level ${level}.`;

/**
 * Register `tools` on a request's server, each handler calling the API as that request (`ctx`),
 * each at its level for the request (a deployment admin's move, else its own), which its
 * description states.
 */
export function registerTools(server: McpServer, ctx: ToolContext, tools: readonly Tool[]): void {
  for (const tool of tools) {
    const level = ctx.access?.toolLevels?.get(tool.name) ?? tool.level;
    const config = level === tool.level ? tool.config : { ...tool.config, description: tool.summary + levelSentence(level) };
    server.registerTool(tool.name, config, async (args) => {
      // A token below the tool's level is refused before the tool's first call, so a tool that
      // calls the API more than once never stops halfway; the API refuses each call anyway.
      if (ctx.access !== undefined && ctx.access.level < level) {
        const refusal = mcpLevelRefusal(level, ctx.access.level);
        return errorContent(new NuggetsApiError(403, refusal.code, refusal.error, refusal));
      }
      try {
        const result = await tool.handler(args, ctx);
        if (result instanceof ToolImageResult) {
          return {
            content: [...jsonContent(markUntrusted(result.meta, tool.untrusted)).content, { type: 'image' as const, data: result.data, mimeType: result.mimeType }],
          };
        }
        return jsonContent(markUntrusted(result ?? { ok: true }, tool.untrusted));
      } catch (err) {
        // The API's own answers (a 404, a 403 for a token below a route's level) are the caller's to
        // read; anything else (the API unreachable, a refused path, a bug) is the operator's.
        if (!(err instanceof NuggetsApiError) && !(err instanceof QueryStringError)) {
          ctx.logger?.warn({ err, tool: tool.name, requestId: ctx.requestId }, 'MCP tool call failed');
        }
        return errorContent(err);
      }
    });
  }
}
