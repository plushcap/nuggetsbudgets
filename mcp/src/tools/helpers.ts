import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z, type ZodRawShape } from 'zod';
import { QueryStringError } from '@nuggets/shared';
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
 */
type ToolEffect = { readOnly: true; destructive?: undefined } | { readOnly?: false; destructive: boolean };

export type ToolDefinition<Shape extends ZodRawShape> = ToolEffect & {
  name: string;
  title: string;
  description: string;
  inputSchema: Shape;
  /**
   * Fields of this tool's result, besides UNTRUSTED_FIELDS, whose text people outside the
   * household can write (a merchant's `name`, which a bank's payee can create).
   */
  untrustedFields?: readonly string[];
  handler: ToolHandler<ToolArgs<Shape>>;
};

/**
 * Result fields whose text can come from outside the household: a bank's or card network's
 * transaction text (description, payee, memo, which lands in `notes`, and the raw import
 * fields), the merchant names made from it, annotation bodies, and the name of the category rule
 * that gave a transaction its category (a tag rule's name, as the tag rule tools mark it: one made
 * from a merchant's automatic tag is named after the merchant). A tool's result carries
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
];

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

function jsonContent(value: unknown) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return { content: [{ type: 'text' as const, text }] };
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
  if (key === 'uuid' || key.endsWith('_uuid') || key.endsWith('_uuids')) return UUID_SHAPE;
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

export function registerTool<Shape extends ZodRawShape>(
  server: McpServer,
  ctx: ToolContext,
  def: ToolDefinition<Shape>
): void {
  const annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint?: boolean;
  } = { title: def.title, readOnlyHint: def.readOnly === true };
  if (def.readOnly !== true) annotations.destructiveHint = def.destructive;
  const untrusted = new Set([...UNTRUSTED_FIELDS, ...(def.untrustedFields ?? [])]);

  // The SDK types the callback by a conditional on the schema's type, which TypeScript
  // can't resolve for a generic Shape. Registered with the plain shape type instead, the
  // SDK passes the arguments it parsed with def.inputSchema: the handler's ToolArgs.
  const inputSchema: ZodRawShape = def.inputSchema;
  server.registerTool(
    def.name,
    {
      title: def.title,
      description: def.description,
      inputSchema,
      annotations,
    },
    async (args) => {
      try {
        const result = await def.handler(args as ToolArgs<Shape>, ctx);
        return jsonContent(markUntrusted(result ?? { ok: true }, untrusted));
      } catch (err) {
        // The API's own answers (a 404, a 403 for a read-only token) are the caller's to
        // read; anything else (the API unreachable, a refused path, a bug) is the operator's.
        if (!(err instanceof NuggetsApiError) && !(err instanceof QueryStringError)) {
          ctx.logger?.warn({ err, tool: def.name, requestId: ctx.requestId }, 'MCP tool call failed');
        }
        return errorContent(err);
      }
    }
  );
}
