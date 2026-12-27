import {
  chatRecordPath,
  joinNames,
  mentionSpans,
  recordOfUrl,
  urlSpans,
  type AgentRunItem,
  type ChatLink,
  type ChatMessage,
  type ChatParty,
  type ChatRun,
  type ConversationSummary,
} from '@nuggets/shared';
import { formatInstantDate, shortInstant } from '../../utils/dateUtils';

/** How Agent Chat words and addresses things. */

/** The page's address with a conversation open. */
export const conversationPath = (uuid: string): string => `/agent-chat?chat=${uuid}`;

/** The page's tabs; the first is its plain address. */
export const CHAT_TABS = [
  { value: 'discussions', label: 'Discussions' },
  { value: 'activity', label: 'Activity' },
] as const;

/** The Activity tab's address with an agent's run open. */
export const runPath = (uuid: string): string => `/agent-chat?tab=activity&run=${uuid}`;

/** Whose an agent is: "on behalf of Josh Kay"; null for anyone else. */
export const onBehalfOf = (party: ChatParty): string | null => (party.type === 'agent' && party.on_behalf_of ? `on behalf of ${party.on_behalf_of}` : null);

/** Whose an agent is, as its owner's: "Josh Kay's agent". */
export const ownersAgent = (owner: string | null): string => (owner ? `${owner}’s agent` : 'No one’s agent');

/** What a message is, said beside its author; nothing for plain words. */
export const KIND_LABELS: Record<string, string | undefined> = { question: 'Question', summary: 'Summary', heads_up: 'Heads up' };

/** When a message was sent: "9:41 AM" today, then with the day ("Yesterday 9:41 AM", "Dec 3, 9:41 AM"). */
export const messageTime = (instant: string): string => shortInstant(instant).replace(/^Today /, '');

/** A day's month and day, with the year only when it isn't this one. */
const monthDayOf = (instant: string): Intl.DateTimeFormatOptions => ({
  month: 'short',
  day: 'numeric',
  ...(new Date(instant).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
});

/** A day, as a heading over it says it: "Today", "Yesterday", "Friday, Dec 25", with the year only when it isn't this one. */
export function dayHeading(instant: string): string {
  const [first] = shortInstant(instant).split(' ');
  if (first === 'Today' || first === 'Yesterday') return first;
  return formatInstantDate(instant, undefined, { weekday: 'long', ...monthDayOf(instant) });
}

/** An agent's run in one line: "Daily classification, Dec 25". */
export const runName = ({ title, created_at: at }: ChatRun): string => `${title}, ${formatInstantDate(at, undefined, monthDayOf(at))}`;

/** Who ran it: "Penny, Sam Doe’s agent". */
export const runBy = ({ name, on_behalf_of: owner }: ChatParty): string => (owner ? `${name}, ${ownersAgent(owner)}` : name);

/** Where a transaction a run filed is now, when that is elsewhere. */
export const movedWords = ({ moved, now_under: now }: AgentRunItem): string | null => (!moved ? null : now === null ? 'In no budget item now' : `Now in ${now}`);

/** The records a run lists, as a message's links: an address of one in its text reads as its name. */
export const itemLinks = (items: readonly AgentRunItem[]): ChatLink[] => items.map((item) => ({ type: item.type, uuid: item.record_uuid, label: item.label }));

/** Whether an agent asked this in the run it names, or someone started it about that run. */
export const raisedInRun = ({ author, kind }: ChatMessage): boolean => author.type === 'agent' && kind !== 'summary';

/** The whole day and time, for a tooltip. */
export const messageMoment = (instant: string): string => new Date(instant).toLocaleString();

/** The emoji offered first, and the rest of the picker's. */
export const QUICK_EMOJI = ['👍', '👎', '✅'] as const;
export const MORE_EMOJI = ['👍', '👎', '✅', '❌', '👀', '🎉', '❤️', '😂', '😮', '😢', '🤔', '🙏', '👏', '🔥', '💯', '💰', '🧾', '🛒', '⏳', '❓', '🚀', '⭐', '👋', '🙌'] as const;

/** A piece of a message's text. */
export type TextPart = { kind: 'text' | 'bold' | 'mention'; text: string } | { kind: 'link'; text: string; href: string };

const BOLD = /\*\*(?=\S)[^*\n]*[^*\s]\*\*/g;

/**
 * A message's text in pieces: the names it mentions, as it was written, its web addresses (one of a record the
 * message links to is shown by that record's name and opens it here, whatever host the address
 * names), `**bold**`, and the rest as typed.
 */
export function textParts(body: string, mentions: ChatMessage['mentions'], links: ChatMessage['links']): TextPart[] {
  const named = mentions.flatMap((party) => (party.uuid === null ? [] : [{ uuid: party.uuid, name: party.written_as }]));
  const spans: { start: number; end: number; part: TextPart }[] = urlSpans(body).map(({ start, end, url }) => {
    const record = recordOfUrl(url);
    const link = record && links.find((each) => each.type === record.type && each.uuid === record.uuid);
    return { start, end, part: link ? { kind: 'link', href: chatRecordPath(link.type, link.uuid ?? ''), text: link.label } : { kind: 'link', href: url, text: url } };
  });
  for (const { start, end } of mentionSpans(body, named)) {
    spans.push({ start, end, part: { kind: 'mention', text: body.slice(start, end) } });
  }
  spans.sort((a, b) => a.start - b.start);
  // Bold around a name or an address loses its `**` too, unless they are part of the address.
  const bolds = [...body.matchAll(BOLD)]
    .map((match) => ({ start: match.index, end: match.index + match[0].length }))
    .filter((bold) => !spans.some(({ start, end }) => (start < bold.start + 2 && end > bold.start) || (start < bold.end && end > bold.end - 2)));
  const parts: TextPart[] = [];
  const plain = (from: number, to: number) => {
    const add = (kind: 'text' | 'bold', start: number, end: number) => {
      if (end > start) parts.push({ kind, text: body.slice(start, end) });
    };
    let done = from;
    for (const bold of bolds) {
      if (bold.end <= done || bold.start >= to) continue;
      add('text', done, bold.start);
      add('bold', Math.max(done, bold.start + 2), Math.min(to, bold.end - 2));
      done = Math.min(to, bold.end);
    }
    add('text', done, to);
  };
  let at = 0;
  for (const { start, end, part } of spans) {
    plain(at, start);
    parts.push(part);
    at = end;
  }
  plain(at, body.length);
  return parts;
}

/** Where a message's record opens; null once it is deleted. */
export const linkHref = (link: ChatLink): string | null => (link.uuid === null ? null : chatRecordPath(link.type, link.uuid));

/** A message in one run of plain words, as a row or a banner shows it: a linked record by its name. */
export const plainText = (message: Pick<ChatMessage, 'body' | 'mentions' | 'links'>): string =>
  textParts(message.body, message.mentions, message.links)
    .map((part) => part.text)
    .join('');

/** Who a conversation waits on, in words ("Waiting on you", "Waiting on Receipts"); null when on nobody. */
export function waitingWords({ waiting, waiting_on_me }: Pick<ConversationSummary, 'waiting' | 'waiting_on_me'>): string | null {
  if (waiting_on_me) return 'Waiting on you';
  if (waiting.length === 0) return null;
  const names = [...new Set(waiting.map((wait) => wait.party?.name ?? 'anyone'))];
  return `Waiting on ${joinNames(names)}`;
}

/** What a conversation is called: its topic, else its first message's first line. */
export const conversationTitle = (topic: string | null, first: ChatMessage | undefined): string =>
  topic ?? (first ? (plainText(first).split('\n').find((line) => line.trim()) ?? '').trim() : '');
