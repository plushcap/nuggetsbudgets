import type { AgentRunDetail, ChatInbox, ConversationDetail } from '@nuggets/shared';

/** Agent Chat's answers, as the API gives them: a member's request, then an agent's order. */
const U = (n: number) => `019a3b2c-1d2e-7f00-8a00-${n.toString(16).padStart(12, '0')}`;
const JOSH = { type: 'person', uuid: U(101), name: 'Josh Kay', icon: null, on_behalf_of: null } as const;
const RECEIPTS = { type: 'agent', uuid: U(102), name: 'Receipts agent', icon: '🧾', on_behalf_of: 'Josh Kay' } as const;
const AT = '2026-12-23T15:00:00.000Z';

export const CHAT_CONVERSATION = {
  uuid: U(100),
  topic: 'Costco order',
  run: null,
  last_seq: 2,
  last_activity_at: AT,
  created_at: AT,
  closed_at: null,
  closed_by: null,
  waiting: [{ party: JOSH, reason: 'question', since: AT }],
  waiting_on_me: false,
  messages: [
    { uuid: U(103), seq: 1, kind: 'message', author: JOSH, typed_by_member: true, mine: false, body: 'Please split the Costco order.', cards: [], links: [], mentions: [], reactions: [], created_at: AT },
    {
      uuid: U(104), seq: 2, kind: 'question', author: RECEIPTS, typed_by_member: false, mine: true, body: '@Josh Kay Household or Groceries?',
      cards: [{ title: 'Costco order', items: [{ name: 'Paper towels' }] }],
      links: [{ type: 'transaction', uuid: U(6), label: 'COSTCO WHSE #1' }],
      mentions: [{ ...JOSH, written_as: JOSH.name }], reactions: [], created_at: AT,
    },
  ],
} satisfies ConversationDetail;

export const CHAT_INBOX = {
  agent: { uuid: RECEIPTS.uuid, name: RECEIPTS.name, icon: RECEIPTS.icon, purpose: 'Splits orders', on_behalf_of: 'Josh Kay', is_default: true, connected: true, last_used_at: AT, can_edit: true },
  inbox: [{ ...CHAT_CONVERSATION, reason: 'mention', since: AT, earlier_messages: 0 }],
  more: 1,
} satisfies ChatInbox;

const { messages: [first], ...CONVERSATION } = CHAT_CONVERSATION;
const RUN = { uuid: U(110), title: 'Daily classification', created_at: AT };
export const AGENT_RUN = {
  ...RUN,
  agent: RECEIPTS,
  summary: 'Filed 1 of 2 new transactions.',
  left_alone: 'One pending charge.',
  worth_knowing: null,
  items: [
    { uuid: U(111), type: 'transaction', record_uuid: U(6), label: 'COSTCO WHSE #1', date: '2026-12-22', amount: -84.12, filed_under: 'Groceries', moved: true, now_under: 'Household', note: 'No receipt' },
  ],
  questions: [{ ...CONVERSATION, run: { ...RUN, raised: true }, first_message: first, reply_count: 1 }],
  discussions: [],
} satisfies AgentRunDetail;
