import {
  chatRecordPath,
  joinNames,
  mentionSpans,
  recordOfUrl,
  urlSpans,
  type ChatLink,
  type ChatMessage,
  type ChatParty,
  type ConversationSummary,
  type ConversationView,
} from '@nuggets/shared';
import { shortInstant } from '../../utils/dateUtils';

/** How Agent Chat words and addresses things. */

/** The page's address with a conversation open, and the view its list shows. */
export function conversationPath(uuid: string, view?: ConversationView): string {
  return `/agent-chat?${view ? `view=${view}&` : ''}chat=${uuid}`;
}

/** Whose an agent is: "on behalf of Josh Kay"; null for anyone else. */
export const onBehalfOf = (party: ChatParty): string | null => (party.type === 'agent' && party.on_behalf_of ? `on behalf of ${party.on_behalf_of}` : null);

/** Whose an agent is, as its owner's: "Josh Kay's agent". */
export const ownersAgent = (owner: string | null): string => (owner ? `${owner}’s agent` : 'No one’s agent');

/** What a message is, said beside its author; nothing for plain words. */
export const KIND_LABELS: Record<string, string | undefined> = { question: 'Question', summary: 'Summary', heads_up: 'Heads up' };

/** When a message was sent: "9:41 AM" today, then with the day ("Yesterday 9:41 AM", "Dec 3, 9:41 AM"). */
export const messageTime = (instant: string): string => shortInstant(instant).replace(/^Today /, '');

/** The whole day and time, for a tooltip. */
export const messageMoment = (instant: string): string => new Date(instant).toLocaleString();

/** The emoji offered first, and the rest of the picker's. */
export const QUICK_EMOJI = ['👍', '👎', '✅'] as const;
export const MORE_EMOJI = ['👍', '👎', '✅', '❌', '👀', '🎉', '❤️', '😂', '😮', '😢', '🤔', '🙏', '👏', '🔥', '💯', '💰', '🧾', '🛒', '⏳', '❓', '🚀', '⭐', '👋', '🙌'] as const;

/** A piece of a message's text. */
export type TextPart = { kind: 'text' | 'bold' | 'mention'; text: string } | { kind: 'link'; text: string; href: string };

const boldParts = (text: string): TextPart[] =>
  text
    .split(/(\*\*[^*\n]+\*\*)/)
    .filter(Boolean)
    .map((piece) => (/^\*\*[^*\n]+\*\*$/.test(piece) ? { kind: 'bold', text: piece.slice(2, -2) } : { kind: 'text', text: piece }));

/**
 * A message's text in pieces: the names it mentions, its web addresses (one of a record the
 * message links to is shown by that record's name), `**bold**`, and the rest as typed.
 */
export function textParts(body: string, mentions: ChatMessage['mentions'], links: ChatMessage['links']): TextPart[] {
  const named = mentions.flatMap((party) => (party.uuid === null ? [] : [{ uuid: party.uuid, name: party.name }]));
  const urls = urlSpans(body);
  const spans: { start: number; end: number; part: TextPart }[] = urls.map(({ start, end, url }) => {
    const record = recordOfUrl(url);
    const link = record && links.find((each) => each.type === record.type && each.uuid === record.uuid);
    return { start, end, part: { kind: 'link', href: url, text: link ? link.label : url } };
  });
  for (const { start, end } of mentionSpans(body, named)) {
    if (!urls.some((url) => start < url.end && end > url.start)) spans.push({ start, end, part: { kind: 'mention', text: body.slice(start, end) } });
  }
  spans.sort((a, b) => a.start - b.start);
  const parts: TextPart[] = [];
  let at = 0;
  for (const { start, end, part } of spans) {
    if (start > at) parts.push(...boldParts(body.slice(at, start)));
    parts.push(part);
    at = end;
  }
  if (at < body.length) parts.push(...boldParts(body.slice(at)));
  return parts;
}

/** Where a message's record opens; null once it is deleted. */
export const linkHref = (link: ChatLink): string | null => (link.uuid === null ? null : chatRecordPath(link.type, link.uuid));

/** The name being typed after an `@` just before `caret`: where it starts, and its letters so far. */
export function mentionBeing(text: string, caret: number): { start: number; query: string } | null {
  const match = /(?:^|[\s([{"'“‘,;:/])@([^@\n]{0,40})$/.exec(text.slice(0, caret));
  return match ? { start: caret - (match[1] ?? '').length - 1, query: (match[1] ?? '').toLowerCase() } : null;
}

/** A message in one run of plain words, as a row or a banner shows it: a linked record by its name. */
export const plainText = (message: ChatMessage): string =>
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
