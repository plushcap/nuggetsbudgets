import { z } from 'zod';
import { calendarDay, decimalInput, emptyAsUndefined, queryEnum, queryPage, queryUuid } from './primitives.js';
import { instant, nullableInstant, storedValue } from './responses.js';
import { websiteUrlProblem } from './urls.js';

/**
 * Agent Chat: conversations between a ledger's people and its named agents (its MCP connections).
 *
 * Every member sees and may write in every conversation. A name after an `@` says who a message is
 * for, never who may see it. The server keeps who each conversation waits on (`waiting`): a person,
 * an agent, or anyone; the rows of an agent are its inbox.
 */

/** The most characters a message has; a card's text and a topic are shorter. */
export const CHAT_BODY_MAX = 10_000;
export const CHAT_TOPIC_MAX = 200;
export const CHAT_CARD_TEXT_MAX = 300;
export const CHAT_CARDS_MAX = 5;
export const CHAT_CARD_FIELDS_MAX = 20;
export const CHAT_CARD_ITEMS_MAX = 100;
export const CHAT_CARD_TOTALS_MAX = 10;
export const CHAT_LINKS_MAX = 20;
export const AGENT_NAME_MAX = 60;
export const AGENT_PURPOSE_MAX = 500;
/** How many messages agents may post in a row, with no person writing, before the server makes them wait for one. */
export const AGENT_TURNS_MAX = 6;

/** The codes the conversation and agent routes refuse with. */
export const CHAT_CODES = {
  /** 409: agents posted AGENT_TURNS_MAX messages in a row; a person writes next. */
  agentsPaused: 'AGENTS_PAUSED',
  /** 409: an agent may not close a conversation that still waits on a person for someone else. */
  waitingOnPerson: 'CONVERSATION_WAITING',
  /** 409: something came for the caller since they last read what they are closing. */
  movedOn: 'CONVERSATION_MOVED_ON',
  /** 409: the idempotency key was used for another conversation's message. */
  keyReused: 'IDEMPOTENCY_KEY_REUSED',
  /** 403: only a token, which posts as an agent, has an inbox. */
  agentOnly: 'AGENT_ONLY',
  /** 409: the token belongs to no agent, or to one that was retired. */
  noAgent: 'TOKEN_HAS_NO_AGENT',
  /** 409: another agent of the ledger, or a person in it, has the name. */
  nameTaken: 'AGENT_NAME_TAKEN',
  /** 409: an agent with a token that still works can't be retired. */
  hasTokens: 'AGENT_HAS_TOKENS',
  /** 400: a run names a conversation its agent didn't start. */
  notRaised: 'CONVERSATION_NOT_RAISED',
} as const;

/** What a message is: words, something asked, a report of work done, or something worth knowing. */
export const CHAT_MESSAGE_KINDS = ['message', 'question', 'summary', 'heads_up'] as const;
export const chatMessageKind = z.enum(CHAT_MESSAGE_KINDS);
export type ChatMessageKind = z.infer<typeof chatMessageKind>;
/** What a conversation may start with: what a run did is logged (agentRuns.ts), not posted. */
export const CHAT_START_KINDS = ['message', 'question', 'heads_up'] as const satisfies readonly ChatMessageKind[];
export const START_KIND_PROBLEM = 'kind is message, question or heads_up. A run’s summary is no conversation: log it with log_run';

/** The records a message links to. A bill is a budget item. */
export const CHAT_RECORD_TYPES = ['transaction', 'account', 'merchant', 'budget_item', 'paycheck', 'document'] as const;
export const chatRecordType = z.enum(CHAT_RECORD_TYPES);
export type ChatRecordType = z.infer<typeof chatRecordType>;

/** Why a conversation waits on someone. */
export const CHAT_WAIT_REASONS = ['mention', 'question', 'message', 'reaction'] as const;
/** Or agents have had their turns there, so a person writes next. */
export const chatWaitReason = z.enum([...CHAT_WAIT_REASONS, 'agents_paused']);
export type ChatWaitReason = z.infer<typeof chatWaitReason>;

/** The lists the database checks too, by `table.column`. */
export const CHAT_VOCABULARIES = {
  'conversation_messages.kind': CHAT_MESSAGE_KINDS,
  'conversation_waits.reason': CHAT_WAIT_REASONS,
} as const satisfies Record<string, readonly string[]>;

const HAS_EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;
const ONLY_EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component})+$/u;
/** One emoji as people type it (a family, a flag and a skin tone are several characters), never a word. */
export const isEmoji = (text: string): boolean => text.length <= 32 && ONLY_EMOJI.test(text) && HAS_EMOJI.test(text);
const emoji = z.string({ error: 'emoji must be an emoji' }).trim().refine(isEmoji, 'emoji must be an emoji');

/** Half an emoji, as text cut in the middle leaves: the database takes none. */
const whole = (text: string) => text.replace(/\p{Surrogate}/gu, '\uFFFD');
/** Text the database takes: with no half characters. */
export const wholeText = z.string().transform(whole);

const cardText = (name: string) => wholeText.pipe(z.string().trim().min(1, `${name} can’t be empty`).max(CHAT_CARD_TEXT_MAX, `${name} is up to ${CHAT_CARD_TEXT_MAX} characters`));
const cardWebsite = z.string().transform((text, ctx) => {
  const result = websiteUrlProblem(text);
  if (result.url === null) {
    ctx.addIssue({ code: 'custom', message: result.problem });
    return z.NEVER;
  }
  return result.url;
});

/**
 * A detail card on a message: an order, a receipt, a list of what was done. Its amounts are only
 * shown: no balance or budget reads them. `transaction_uuid` on an item opens that transaction.
 */
export const chatCardSchema = z.object({
  title: cardText('title'),
  subtitle: cardText('subtitle').optional(),
  date: calendarDay.optional(),
  url: cardWebsite.optional(),
  fields: z.array(z.object({ label: cardText('label'), value: cardText('value') })).max(CHAT_CARD_FIELDS_MAX).optional(),
  items: z
    .array(
      z.object({
        name: cardText('name'),
        quantity: z.number().positive().max(1_000_000).optional(),
        amount: decimalInput(2, 'amount must be a money amount', { precision: 12 }).optional(),
        note: cardText('note').optional(),
        transaction_uuid: z.uuid().optional(),
      })
    )
    .max(CHAT_CARD_ITEMS_MAX, `A card has up to ${CHAT_CARD_ITEMS_MAX} items`)
    .optional(),
  totals: z.array(z.object({ label: cardText('label'), amount: decimalInput(2, 'amount must be a money amount', { precision: 12 }) })).max(CHAT_CARD_TOTALS_MAX).optional(),
});
export type ChatCard = z.infer<typeof chatCardSchema>;

const messageFields = {
  // Composed, so a name typed as letters and accents is the name (mentionSpans).
  body: z.string({ error: 'body is required' }).transform(whole).pipe(z.string().normalize('NFC').trim().min(1, 'body is required').max(CHAT_BODY_MAX, `A message is up to ${CHAT_BODY_MAX} characters`)),
  kind: chatMessageKind.default('message'),
  links: z.array(z.object({ type: chatRecordType, uuid: z.uuid() })).max(CHAT_LINKS_MAX, `A message links up to ${CHAT_LINKS_MAX} records`).optional(),
  cards: z.array(chatCardSchema).max(CHAT_CARDS_MAX, `A message has up to ${CHAT_CARDS_MAX} cards`).optional(),
  /** An agent's own key for the message: sent again, it answers the message already posted. */
  idempotency_key: z.string().trim().min(1).max(100).optional(),
};

/** POST /api/conversations: a conversation, started by its first message. */
export const conversationCreateSchema = z.strictObject({
  topic: z.string().trim().max(CHAT_TOPIC_MAX, `A topic is up to ${CHAT_TOPIC_MAX} characters`).transform((topic) => topic || undefined).optional(),
  ...messageFields,
  kind: z.enum(CHAT_START_KINDS, { error: START_KIND_PROBLEM }).default('message'),
  /** The agent's run it is about. */
  run_uuid: z.uuid().optional(),
});
export type ConversationCreateInput = z.infer<typeof conversationCreateSchema>;

/**
 * How far the caller has read (`seq`, the conversation's `last_seq` it saw). What came after isn't
 * answered by this call, so the conversation still waits on them for it.
 */
const seenSeq = z.number().int().min(0).max(2_147_483_647).optional();

/** POST /api/conversations/:uuid/messages: a reply. */
export const conversationReplySchema = z.strictObject({ ...messageFields, seen_seq: seenSeq });
export type ConversationReplyInput = z.infer<typeof conversationReplySchema>;

/** POST /api/conversations/:uuid/reactions: put an emoji on one of its messages, or take yours off (`remove`). */
export const conversationReactionSchema = z.strictObject({ message_uuid: z.uuid(), emoji, remove: z.boolean().default(false) });
export type ConversationReactionInput = z.infer<typeof conversationReactionSchema>;

/** POST /api/conversations/:uuid/handled: it no longer waits on the caller, with nothing to say. */
export const conversationHandledSchema = z.strictObject({ seen_seq: seenSeq });
export type ConversationHandledInput = z.infer<typeof conversationHandledSchema>;

/** PUT /api/conversations/:uuid/closed: close it, or open it again. */
export const conversationClosedSchema = z.strictObject({ closed: z.boolean(), seen_seq: seenSeq });
export type ConversationClosedInput = z.infer<typeof conversationClosedSchema>;

export const CONVERSATION_VIEWS = ['waiting', 'open', 'closed', 'all'] as const;
export type ConversationView = (typeof CONVERSATION_VIEWS)[number];

/**
 * GET /api/conversations: the latest first. `view` (open when not given): waiting on the caller,
 * open, closed or all. `with` names a person or an agent who wrote in it or is named in it;
 * `record_type` with `record_uuid` a record it links to; `search` its topic or a message's words.
 */
export const conversationListQuery = z
  .object({
    ...queryPage({ defaultLimit: 25, maxLimit: 100 }),
    view: queryEnum(CONVERSATION_VIEWS),
    with: queryUuid({ message: 'with must be the uuid of a person or an agent' }),
    record_type: queryEnum(CHAT_RECORD_TYPES),
    record_uuid: queryUuid({ message: 'record_uuid must be a uuid' }),
    search: emptyAsUndefined(z.string({ error: 'search must be sent once' }).trim().max(200)),
  })
  .refine((query) => (query.record_type === undefined) === (query.record_uuid === undefined), {
    message: 'record_type and record_uuid go together',
    path: ['record_uuid'],
  });
export type ConversationListQuery = z.infer<typeof conversationListQuery>;

/** GET /api/conversations/linked: which records of a kind the open conversations link to. */
export const linkedRecordsQuery = z.object({ record_type: queryEnum(CHAT_RECORD_TYPES, { default: 'transaction' }) });

// Answers ----------------------------------------------------------------------------------

/** Who wrote, reacted, or is named: a person, an agent (with whose it is), or Nuggets itself. */
export const chatPartySchema = z.object({
  type: z.enum(['person', 'agent', 'system']),
  /** null for Nuggets itself, for someone gone, and for an agent from before agents had names. */
  uuid: z.uuid().nullable(),
  name: z.string(),
  /** An agent's emoji. */
  icon: z.string().nullable(),
  /** For an agent, the person it acts for ("Josh's agent"). */
  on_behalf_of: z.string().nullable(),
});
export type ChatParty = z.infer<typeof chatPartySchema>;

/** A record a message links to: `uuid` null once the record is deleted, `label` its name when linked. */
export const chatLinkSchema = z.object({ type: chatRecordType, uuid: z.uuid().nullable(), label: z.string() });
export type ChatLink = z.infer<typeof chatLinkSchema>;

export const chatReactionSchema = z.object({ emoji: z.string(), by: z.array(chatPartySchema), mine: z.boolean() });
export type ChatReaction = z.infer<typeof chatReactionSchema>;

export const chatMessageSchema = z.object({
  uuid: z.uuid(),
  seq: z.number().int(),
  kind: storedValue(CHAT_MESSAGE_KINDS),
  author: chatPartySchema,
  /** Whether a member of the ledger typed it, signed in: the only words an agent may take as a request. */
  typed_by_member: z.boolean(),
  mine: z.boolean(),
  body: z.string(),
  cards: z.array(chatCardSchema),
  links: z.array(chatLinkSchema),
  /** Whom it names, by their name now, and the words after the `@` it named them with. */
  mentions: z.array(chatPartySchema.extend({ written_as: z.string() })),
  reactions: z.array(chatReactionSchema),
  created_at: instant,
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

/** Someone a conversation waits on; `party` null for anyone in the ledger. */
export const chatWaitSchema = z.object({ party: chatPartySchema.nullable(), reason: chatWaitReason, since: instant });
export type ChatWait = z.infer<typeof chatWaitSchema>;

/** An agent's run by its name (agentRuns.ts). */
export const chatRunSchema = z.object({ uuid: z.uuid(), title: z.string(), created_at: instant });
export type ChatRun = z.infer<typeof chatRunSchema>;

const conversationFields = {
  uuid: z.uuid(),
  topic: z.string().nullable(),
  /** The agent's run it came from (`raised`: that agent started it there), or is about. */
  run: chatRunSchema.extend({ raised: z.boolean() }).nullable(),
  last_seq: z.number().int(),
  last_activity_at: instant,
  created_at: instant,
  closed_at: nullableInstant,
  closed_by: chatPartySchema.nullable(),
  waiting: z.array(chatWaitSchema),
  /** Whether it waits on the caller: a person, for them or anyone; an agent, for it, unless agents have had their turns. */
  waiting_on_me: z.boolean(),
};

/** A conversation in the list: its first message, and how many followed. */
export const conversationSummarySchema = z.object({
  ...conversationFields,
  first_message: chatMessageSchema,
  reply_count: z.number().int(),
});
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;

export const conversationListResponseSchema = z.object({ conversations: z.array(conversationSummarySchema), total: z.number().int() });
export type ConversationList = z.infer<typeof conversationListResponseSchema>;

/** One conversation, with every message, oldest first. */
export const conversationDetailSchema = z.object({ ...conversationFields, messages: z.array(chatMessageSchema) });
export type ConversationDetail = z.infer<typeof conversationDetailSchema>;

/** GET /api/conversations/counts: the open ones, and those that wait on the caller. */
export const conversationCountsSchema = z.object({ open: z.number().int(), waiting: z.number().int() });
export type ConversationCounts = z.infer<typeof conversationCountsSchema>;

/** A record open conversations link to: the latest of them, how many, and whether an agent wrote in one. */
export const linkedRecordSchema = z.object({ record_uuid: z.uuid(), conversation_uuid: z.uuid(), open: z.number().int(), from_agent: z.boolean() });
export type LinkedRecord = z.infer<typeof linkedRecordSchema>;
export const linkedRecordsResponseSchema = z.object({ linked: z.array(linkedRecordSchema) });

/** An agent of the ledger. `connected`: it has a token that still works. */
export const agentSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  icon: z.string(),
  purpose: z.string().nullable(),
  on_behalf_of: z.string().nullable(),
  is_default: z.boolean(),
  connected: z.boolean(),
  last_used_at: nullableInstant,
  /** Whether the caller may change it: whose it is, or a tenant admin. */
  can_edit: z.boolean(),
});
export type Agent = z.infer<typeof agentSchema>;

/** GET /api/conversations/people: whom an `@` may name. */
export const chatDirectorySchema = z.object({
  people: z.array(z.object({ uuid: z.uuid(), name: z.string(), me: z.boolean() })),
  agents: z.array(agentSchema),
});
export type ChatDirectory = z.infer<typeof chatDirectorySchema>;

/** One conversation in the calling agent's inbox: why, and the messages since it last wrote there (the first one always). */
export const chatInboxItemSchema = z.object({
  ...conversationFields,
  reason: chatWaitReason,
  since: instant,
  messages: z.array(chatMessageSchema),
  earlier_messages: z.number().int(),
});
export type ChatInboxItem = z.infer<typeof chatInboxItemSchema>;
export const chatInboxResponseSchema = z.object({ agent: agentSchema, inbox: z.array(chatInboxItemSchema), more: z.number().int() });
export type ChatInbox = z.infer<typeof chatInboxResponseSchema>;

/** PUT /api/agents/:uuid: the fields sent. */
export const agentUpdateSchema = z
  .strictObject({
    name: z.string().trim().min(1, 'Give the agent a name.').max(AGENT_NAME_MAX, `A name is up to ${AGENT_NAME_MAX} characters.`).transform((name) => name.replace(/\s+/g, ' ')),
    icon: emoji,
    purpose: z.string().trim().max(AGENT_PURPOSE_MAX, `A purpose is up to ${AGENT_PURPOSE_MAX} characters.`).transform((text) => text || null).nullable(),
    is_default: z.boolean(),
  })
  .partial();
export type AgentUpdateInput = z.infer<typeof agentUpdateSchema>;

// Names and links in a message's text ----------------------------------------------------------

/** Someone an `@` may name. */
export interface Mentionable {
  uuid: string;
  name: string;
}

const LETTER = /[\p{L}\p{M}\p{N}]/u;
/** What an email address may have just before its `@` besides letters: not a full stop, which ends a sentence. */
const EMAIL_MARK = /[_%+~-]/;
/** A web address typed without its `https://`, up to a page's `/`. */
const BARE_PAGE = /\.[^\s@]*\/$/;
/**
 * Whether the `@` at `at` may name someone: not one in an email address, where a letter comes before
 * it (marks alone, as in `_@Ana_`, are only marks), or in a web address (`urls`, or one without its scheme).
 */
function mayName(text: string, at: number, urls: readonly { start: number; end: number }[]): boolean {
  if (urls.some((url) => at > url.start && at < url.end)) return false;
  if (BARE_PAGE.test(text.slice(Math.max(0, at - 100), at))) return false;
  let before = at - 1;
  while (before >= 0 && EMAIL_MARK.test(text.charAt(before))) before--;
  return before < 0 || !LETTER.test(text.charAt(before));
}
const NAME_BEING = new RegExp(`@([^@\\n]{0,${AGENT_NAME_MAX}})$`);
/** The name goes on: letters after it, but not the `_` that ends `_@Ana_`. */
const NAME_AFTER = /^_*[\p{L}\p{M}\p{N}]/u;

/** In lower case, each character by itself and in its place: one whose lower case is longer (`İ`) stays as it is. */
const folded = (text: string): string =>
  text.replace(/\P{ASCII}|[A-Z]/gu, (char) => {
    const lower = char.toLowerCase();
    return lower.length === char.length ? lower : char;
  });

/**
 * Where `text` names someone with an `@`: the longest name that fits, else a first name only one of
 * them has. Of two with one name it is the first in `parties`, which so lists people before agents. An `@` in
 * an email or a web address names nobody.
 */
export function mentionSpans<T extends Mentionable>(text: string, parties: readonly T[]): { start: number; end: number; party: T }[] {
  const handles = new Map<string, T | null>();
  for (const party of parties) {
    const name = folded(party.name.normalize('NFC'));
    if (!handles.has(name)) handles.set(name, party);
  }
  const firsts = new Map<string, T | null>();
  for (const party of parties) {
    const name = folded(party.name.normalize('NFC'));
    const first = name.split(/\s+/)[0] ?? '';
    if (first && first !== name) firsts.set(first, firsts.has(first) ? null : party);
  }
  for (const [first, party] of firsts) if (!handles.has(first)) handles.set(first, party);
  const byLength = [...handles].sort(([a], [b]) => b.length - a.length);

  const spans: { start: number; end: number; party: T }[] = [];
  const lower = folded(text);
  const urls = urlSpans(text);
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    if (at < (spans.at(-1)?.end ?? 0) || !mayName(text, at, urls)) continue;
    const found = byLength.find(([handle]) => lower.startsWith(handle, at + 1) && !NAME_AFTER.test(text.slice(at + 1 + handle.length, at + 9 + handle.length)));
    if (found?.[1]) spans.push({ start: at, end: at + 1 + found[0].length, party: found[1] });
  }
  return spans;
}

/** The name being typed after an `@` just before `caret`: where it starts, and its letters so far, in lower case. */
export function mentionBeing(text: string, caret: number): { start: number; query: string } | null {
  const query = NAME_BEING.exec(text.slice(0, caret))?.[1];
  return query === undefined || !mayName(text, caret - query.length - 1, urlSpans(text)) ? null : { start: caret - query.length - 1, query: query.toLowerCase() };
}

/** Each kind of record's pages: `before` its uuid, `view` after it for the page that shows it, and `also` the others. */
const RECORD_PAGES: Record<ChatRecordType, { before: string; view?: string; also?: readonly string[] }> = {
  transaction: { before: '/transactions/' },
  account: { before: '/accounts/' },
  merchant: { before: '/settings/merchants/', view: '/view', also: ['/edit'] },
  budget_item: { before: '/budget-items/', view: '/view', also: ['/edit', '/rules'] },
  paycheck: { before: '/paychecks/', also: ['/edit'] },
  // A document has no page of its own: this is its file, on the API.
  document: { before: '/api/attachments/file/' },
};

/** Where a record opens. */
export const chatRecordPath = (type: ChatRecordType, uuid: string): string => `${RECORD_PAGES[type].before}${uuid}${RECORD_PAGES[type].view ?? ''}`;

const UUID = '[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}';
const PATHS = CHAT_RECORD_TYPES.map((type): [ChatRecordType, RegExp] => {
  const { before, view, also = [] } = RECORD_PAGES[type];
  return [type, new RegExp(`^${before}(${UUID})(?:${['', ...(view ? [view] : []), ...also].join('|')})$`)];
});

/** `text` without the characters of `marks` at its end: a loop, since a regex would look again from each of them. */
function withoutEnding(text: string, marks: string): string {
  let end = text.length;
  while (end > 0 && marks.includes(text.charAt(end - 1))) end--;
  return text.slice(0, end);
}

/** The record a link to one of the app's pages opens, whatever host it names, or null. */
export function recordOfUrl(link: string): { type: ChatRecordType; uuid: string } | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const path = withoutEnding(url.pathname, '/');
  for (const [type, pattern] of PATHS) {
    const uuid = pattern.exec(path)?.[1];
    if (uuid) return { type, uuid: uuid.toLowerCase() };
  }
  return null;
}

/** Every web address in `text`, without the punctuation that ends a sentence. */
export function urlSpans(text: string): { start: number; end: number; url: string }[] {
  return [...text.matchAll(/https?:\/\/[^\s<>"]+/gi)].map((match) => {
    const url = withoutEnding(match[0], '.,;:!?)]}\'”’');
    return { start: match.index, end: match.index + url.length, url };
  });
}

/** What an hourly run of an agent is told (Settings → MCP Access). The skill holds the rest, and the server hands it to every client. */
export const AGENT_HOURLY_PROMPT = `You are my Nuggets agent. Use the Nuggets tools.
1. Call get_agent_guide and follow it.
2. Call get_chat_inbox and handle everything in it, oldest first.
3. If you changed anything, log the run once with log_run when you are done.
If the inbox is empty and there is nothing to do, stop.`;
