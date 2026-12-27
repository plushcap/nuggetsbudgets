import { z } from 'zod';
import { CHAT_RECORD_TYPES, CHAT_TOPIC_MAX, chatPartySchema, chatRecordType, chatRunSchema, conversationSummarySchema, wholeText } from './conversations.js';
import { queryBoolean, queryEnum, queryPage, queryUuid, uniqueUuids } from './primitives.js';
import { nullableDayText, nullableResponseAmount } from './responses.js';

/**
 * Agent Chat's Activity: what each agent did in a run, logged once when the run ends. A run is read,
 * never answered: it waits on nobody and there is nothing to close. What the agent asked is a
 * conversation of its own that names the run, as is what someone starts about it.
 */

export const RUN_SUMMARY_MAX = 1000;
export const RUN_TEXT_MAX = 2000;
export const RUN_NOTE_MAX = 300;
/** The most records a run lists, and the most conversations it raised. */
export const RUN_ITEMS_MAX = 500;
export const RUN_QUESTIONS_MAX = 100;

const text = (name: string, max: number) => wholeText.pipe(z.string().trim().max(max, `${name} is up to ${max} characters`));
const optional = (name: string, max: number) => text(name, max).transform((value) => value || undefined).optional();
const required = (name: string, max: number) => text(name, max).pipe(z.string().min(1, `${name} is required`));

/** POST /api/agent-runs: a run, by the agent whose token it comes with. */
export const agentRunCreateSchema = z.strictObject({
  title: required('title', CHAT_TOPIC_MAX),
  summary: required('summary', RUN_SUMMARY_MAX),
  /** The records it worked on. The server reads their day, amount and budget item itself. */
  records: z
    .array(z.object({ type: chatRecordType, uuid: z.uuid(), note: optional('note', RUN_NOTE_MAX) }))
    .max(RUN_ITEMS_MAX, `A run lists up to ${RUN_ITEMS_MAX} records`)
    .refine((records) => new Set(records.map(({ type, uuid }) => `${type}:${uuid.toLowerCase()}`)).size === records.length, 'Each record goes in records once: put what you did to it in one note')
    .default([]),
  /** The conversations the agent started during the run. */
  conversations: z.array(z.uuid()).max(RUN_QUESTIONS_MAX, `A run names up to ${RUN_QUESTIONS_MAX} conversations`).transform(uniqueUuids).default([]),
  left_alone: optional('left_alone', RUN_TEXT_MAX),
  worth_knowing: optional('worth_knowing', RUN_TEXT_MAX),
  /** The agent's own key for the run: sent again, it answers the run already logged. */
  idempotency_key: z.string().trim().min(1).max(100).optional(),
});
export type AgentRunCreateInput = z.infer<typeof agentRunCreateSchema>;

/** GET /api/agent-runs: the latest first. `open_questions`: only runs with one still open; `record_type` with `record_uuid`: only those that list this record. */
export const agentRunListQuery = z
  .object({
    ...queryPage({ defaultLimit: 25, maxLimit: 100 }),
    open_questions: queryBoolean({ default: false }),
    record_type: queryEnum(CHAT_RECORD_TYPES),
    record_uuid: queryUuid({ message: 'record_uuid must be a uuid' }),
  })
  .refine((query) => (query.record_type === undefined) === (query.record_uuid === undefined), { message: 'record_type and record_uuid go together', path: ['record_uuid'] });
export type AgentRunListQuery = z.infer<typeof agentRunListQuery>;

const runFields = {
  ...chatRunSchema.shape,
  /** The agent, and whom it acted for then. */
  agent: chatPartySchema,
  summary: z.string(),
};

/** A run in the list: how many records it lists, how many conversations it raised, and how many of those are open. */
export const agentRunSummarySchema = z.object({ ...runFields, record_count: z.number().int(), question_count: z.number().int(), open_questions: z.number().int() });
export type AgentRunSummary = z.infer<typeof agentRunSummarySchema>;
export const agentRunListResponseSchema = z.object({ runs: z.array(agentRunSummarySchema), total: z.number().int() });
export type AgentRunList = z.infer<typeof agentRunListResponseSchema>;

/** A record a run lists, as it stood when the run was logged; `uuid` null once it is deleted. */
export const agentRunItemSchema = z.object({
  uuid: z.uuid(),
  type: chatRecordType,
  record_uuid: z.uuid().nullable(),
  label: z.string(),
  date: nullableDayText,
  amount: nullableResponseAmount,
  /** The budget item a transaction was filed under then. */
  filed_under: z.string().nullable(),
  /** Whether it is under another now, and that one's name (null for none). */
  moved: z.boolean(),
  now_under: z.string().nullable(),
  note: z.string().nullable(),
});
export type AgentRunItem = z.infer<typeof agentRunItemSchema>;

export const agentRunDetailSchema = z.object({
  ...runFields,
  left_alone: z.string().nullable(),
  worth_knowing: z.string().nullable(),
  items: z.array(agentRunItemSchema),
  /** The conversations the agent raised in it, and those started about it since. */
  questions: z.array(conversationSummarySchema),
  discussions: z.array(conversationSummarySchema),
});
export type AgentRunDetail = z.infer<typeof agentRunDetailSchema>;
