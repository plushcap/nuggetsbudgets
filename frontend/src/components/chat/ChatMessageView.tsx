import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Badge, Box, Button, Flex, Grid, IconButton, Link, Popover, Text } from '@radix-ui/themes';
import { ExternalLink, SmilePlus } from 'lucide-react';
import { chatRecordPath, type ChatCard, type ChatLink, type ChatMessage } from '@nuggets/shared';
import { websiteHref } from '../../utils/safeUrls';
import { localMediumDate } from '../../utils/dateUtils';
import { Money } from '../LedgerMoneyFormat';
import { SMALL_TEXT, cx } from '../templateStyles';
import ChatAvatar from './ChatAvatar';
import { KIND_LABELS, MORE_EMOJI, QUICK_EMOJI, linkHref, messageMoment, messageTime, onBehalfOf, textParts } from './chatDisplay';

export const NEW_TAB = { target: '_blank', rel: 'noopener noreferrer' } as const;
/** Read after a link's words: where it opens. */
export const NewTabMark: React.FC = () => <ExternalLink size={12} role="img" aria-label="(opens in a new tab)" className="inline shrink-0" />;

/** Who wrote and when, on one line: name, whose agent it is, the time, and what kind of message. */
export const MessageHead: React.FC<{ message: ChatMessage }> = ({ message }) => {
  const behalf = onBehalfOf(message.author);
  const kind = KIND_LABELS[message.kind];
  return (
    <Flex align="baseline" gap="2" wrap="wrap">
      <Text size="2" weight="bold" className="break-words">
        {message.author.name}
      </Text>
      <Text color="gray" className={SMALL_TEXT} title={messageMoment(message.created_at)}>
        {behalf ? `${behalf} · ` : ''}
        {messageTime(message.created_at)}
      </Text>
      {kind && (
        <Badge size="1" color={message.kind === 'summary' ? 'gray' : 'amber'}>
          {kind}
        </Badge>
      )}
    </Flex>
  );
};

/** A message's words, as typed: names marked, web addresses as links that open in a new tab. */
export const MessageText: React.FC<{ message: Pick<ChatMessage, 'body' | 'mentions' | 'links'> }> = ({ message }) => (
  <Text as="div" size="2" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
    {textParts(message.body, message.mentions, message.links).map((part, index) =>
      part.kind === 'link' ? (
        <Link key={index} href={part.href} underline="always" {...NEW_TAB}>
          {part.text}
        </Link>
      ) : part.kind === 'mention' ? (
        <Text key={index} weight="medium" className="rounded-[var(--radius-1)] bg-[var(--accent-a3)] px-[3px] text-[var(--accent-11)]">
          {part.text}
        </Text>
      ) : part.kind === 'bold' ? (
        <Text key={index} weight="bold">
          {part.text}
        </Text>
      ) : (
        <React.Fragment key={index}>{part.text}</React.Fragment>
      ),
    )}
  </Text>
);

/** The records a message links to: each opens in a new tab; a deleted one is only its name. */
const RecordChips: React.FC<{ links: readonly ChatLink[] }> = ({ links }) => (
  <Flex gap="2" wrap="wrap">
    {links.map((link, index) => {
      const href = linkHref(link);
      return href === null ? (
        <Badge key={index} size="2" color="gray" variant="surface" className="max-w-full">
          <span className="truncate">{link.label}</span> (deleted)
        </Badge>
      ) : (
        <Button key={index} asChild size="1" variant="surface" color="gray" highContrast className="max-w-full">
          <RouterLink to={href} {...NEW_TAB} {...(link.type === 'document' ? { reloadDocument: true } : {})}>
            <span className="truncate">{link.label}</span>
            <NewTabMark />
          </RouterLink>
        </Button>
      );
    })}
  </Flex>
);

const CardRow: React.FC<{ children: React.ReactNode; amount?: React.ReactNode; strong?: boolean }> = ({ children, amount, strong = false }) => (
  <Flex justify="between" gap="3" px="3" py="2" className="border-t border-[var(--hairline-soft)]">
    <Text as="div" size="2" weight={strong ? 'bold' : 'regular'} className="min-w-0 break-words">
      {children}
    </Text>
    {amount !== undefined && (
      <Text as="div" size="2" weight={strong ? 'bold' : 'regular'} align="right" className="min-w-0 break-words">
        {amount}
      </Text>
    )}
  </Flex>
);

/**
 * An order, a receipt or a list of what was done: its lines, and what they add up to. A line opens
 * its transaction while that is one of the message's links (`opens`): one deleted or unsplit since isn't.
 */
const DetailCard: React.FC<{ card: ChatCard; opens: ReadonlySet<string | null> }> = ({ card, opens }) => {
  const site = websiteHref(card.url);
  return (
    <Box asChild overflow="hidden" className="rounded-[var(--radius-3)] border border-[var(--hairline)]">
      <section aria-label={card.title}>
        <Flex justify="between" gap="3" px="3" py="2" className="bg-[var(--surface-subtle)]">
          <Flex direction="column" minWidth="0">
            <Text size="2" weight="bold" className="break-words">
              {site ? (
                <>
                  <Link href={site} color="gray" highContrast underline="always" {...NEW_TAB}>
                    {card.title}
                  </Link>{' '}
                  {/* Whoever wrote the title chose the address too: where it goes is said. */}
                  <Text color="gray" weight="regular" className={SMALL_TEXT}>
                    {new URL(site).host}
                  </Text>
                </>
              ) : (
                card.title
              )}
            </Text>
            {card.subtitle && (
              <Text color="gray" className={cx(SMALL_TEXT, 'break-words')}>
                {card.subtitle}
              </Text>
            )}
          </Flex>
          {card.date && (
            <Text color="gray" className={cx(SMALL_TEXT, 'whitespace-nowrap')}>
              {localMediumDate(card.date)}
            </Text>
          )}
        </Flex>
        {card.fields?.map((field, index) => (
          <CardRow key={`field-${index}`} amount={field.value}>
            <Text color="gray">{field.label}</Text>
          </CardRow>
        ))}
        {card.items?.map((item, index) => (
          <CardRow key={`item-${index}`} {...(item.amount !== undefined ? { amount: <Money amount={item.amount} /> } : {})}>
            {item.transaction_uuid && opens.has(item.transaction_uuid) ? (
              <Link asChild underline="always">
                <RouterLink to={chatRecordPath('transaction', item.transaction_uuid)} {...NEW_TAB}>
                  {item.name}
                </RouterLink>
              </Link>
            ) : (
              item.name
            )}
            {item.quantity !== undefined && item.quantity !== 1 && <Text color="gray"> × {item.quantity}</Text>}
            {item.note && (
              <Text as="div" color="gray" className={SMALL_TEXT}>
                {item.note}
              </Text>
            )}
          </CardRow>
        ))}
        {card.totals?.map((total, index) => (
          <CardRow key={`total-${index}`} strong={index === (card.totals?.length ?? 0) - 1} amount={<Money amount={total.amount} />}>
            {total.label}
          </CardRow>
        ))}
      </section>
    </Box>
  );
};

type OnReact = (emoji: string, remove: boolean) => void;

const EmojiPicker: React.FC<{ onPick: (emoji: string) => void }> = ({ onPick }) => {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger>
        <IconButton type="button" size="1" variant="ghost" color="gray" aria-label="Add a reaction" className="m-0">
          <SmilePlus size={15} />
        </IconButton>
      </Popover.Trigger>
      <Popover.Content size="1" maxWidth="280px" aria-label="Reactions">
        <Grid columns="8" gap="1">
          {MORE_EMOJI.map((emoji) => (
            <IconButton
              key={emoji}
              type="button"
              size="2"
              variant="ghost"
              color="gray"
              className="m-0"
              aria-label={`React ${emoji}`}
              onClick={() => {
                onPick(emoji);
                setOpen(false);
              }}
            >
              {emoji}
            </IconButton>
          ))}
        </Grid>
      </Popover.Content>
    </Popover.Root>
  );
};

/** The reactions on a message, each a button that adds yours or takes it off, then a few to add. */
export const Reactions: React.FC<{ message: ChatMessage; onReact: OnReact; quick?: boolean }> = ({ message, onReact, quick = true }) => {
  const there = new Set(message.reactions.map((reaction) => reaction.emoji));
  const add = (emoji: string) => {
    if (!message.reactions.find((reaction) => reaction.emoji === emoji)?.mine) onReact(emoji, false);
  };
  return (
    <Flex gap="2" wrap="wrap" align="center">
      {message.reactions.map((reaction) => {
        const names = reaction.by.map((party) => party.name).join(', ');
        return (
          <Button
            key={reaction.emoji}
            type="button"
            size="1"
            radius="full"
            variant={reaction.mine ? 'surface' : 'soft'}
            {...(reaction.mine ? {} : { color: 'gray' as const })}
            aria-pressed={reaction.mine}
            aria-label={`${reaction.emoji} ${reaction.by.length}: ${names}`}
            title={names}
            onClick={() => onReact(reaction.emoji, reaction.mine)}
          >
            {reaction.emoji} {reaction.by.length}
          </Button>
        );
      })}
      {quick &&
        QUICK_EMOJI.filter((emoji) => !there.has(emoji)).map((emoji) => (
          <Button key={emoji} type="button" size="1" radius="full" variant="outline" color="gray" className="opacity-60 hover:opacity-100 focus-visible:opacity-100" aria-label={`React ${emoji}`} onClick={() => add(emoji)}>
            {emoji}
          </Button>
        ))}
      <EmojiPicker onPick={add} />
    </Flex>
  );
};

/** One message of a thread: who and when, its words, its cards, the records it links to and its reactions. */
const ChatMessageView: React.FC<{ message: ChatMessage; onReact: OnReact }> = ({ message, onReact }) => {
  const opens = new Set(message.links.map((link) => link.uuid));
  // A transaction a card's line opens needs no chip as well.
  const inCards = new Set(message.cards.flatMap((card) => card.items ?? []).map((item) => item.transaction_uuid));
  const links = message.links.filter((link) => link.uuid === null || !inCards.has(link.uuid));
  return (
    <Flex asChild gap="3" py="3">
      <li>
        <ChatAvatar party={message.author} />
        <Flex direction="column" gap="2" minWidth="0" flexGrow="1">
          <Box>
            <MessageHead message={message} />
            <MessageText message={message} />
          </Box>
          {message.cards.map((card, index) => (
            <DetailCard key={index} card={card} opens={opens} />
          ))}
          {links.length > 0 && <RecordChips links={links} />}
          <Reactions message={message} onReact={onReact} />
        </Flex>
      </li>
    </Flex>
  );
};

export default ChatMessageView;
