import React from 'react';
import { Badge, Flex, IconButton, Text } from '@radix-ui/themes';
import { CheckCircle2, RotateCcw } from 'lucide-react';
import type { ConversationSummary } from '@nuggets/shared';
import StretchedLink, { ABOVE_STRETCHED_LINK } from '../StretchedLink';
import { SMALL_TEXT, cx } from '../templateStyles';
import ChatAvatar from './ChatAvatar';
import ConversationRun from './ConversationRun';
import { MessageHead, Reactions } from './ChatMessageView';
import { conversationTitle, messageTime, plainText, waitingWords } from './chatDisplay';

interface ConversationRowProps {
  conversation: ConversationSummary;
  /** Where the conversation opens. */
  to: string;
  current?: boolean;
  /** On the page of its run, which it then doesn't name. */
  inRun?: boolean;
  /** Without these the row only shows and opens the conversation. */
  onReact?: (emoji: string, remove: boolean) => void;
  onSetClosed?: (closed: boolean) => void;
}

/** A conversation in a list: who started it, how it opens, and what became of it. The whole row opens it. */
const ConversationRow: React.FC<ConversationRowProps> = ({ conversation, to, current = false, inRun = false, onReact, onSetClosed }) => {
  const { first_message: first, reply_count: replies, topic } = conversation;
  const closed = conversation.closed_at !== null;
  const waiting = waitingWords(conversation);
  const title = conversationTitle(topic, first);
  return (
    <Flex asChild gap="3" px="4" py="3" position="relative" className={cx('hover:bg-[var(--surface-subtle)]', current && 'bg-[var(--accent-a2)]')}>
      <li>
        <ChatAvatar party={first.author} />
        <Flex direction="column" gap="2" minWidth="0" flexGrow="1">
          <Flex direction="column" minWidth="0">
            <MessageHead message={first} />
            {topic && (
              <Text as="p" size="2" weight="medium" className="break-words">
                {topic}
              </Text>
            )}
            <StretchedLink
              to={to}
              {...(current ? { 'aria-current': 'true' as const } : {})}
              className="line-clamp-3 whitespace-pre-line text-[length:var(--font-size-2)] text-[var(--gray-12)] no-underline [overflow-wrap:anywhere]"
            >
              {plainText(first)}
            </StretchedLink>
          </Flex>
          <Flex align="center" gap="3" wrap="wrap">
            {onReact && (first.reactions.length > 0) && (
              <Flex className={ABOVE_STRETCHED_LINK}>
                <Reactions message={first} onReact={onReact} quick={false} />
              </Flex>
            )}
            <Text className={cx(SMALL_TEXT, 'text-[var(--accent-11)]')} weight="medium">
              {replies === 0 ? 'No replies' : `${replies} ${replies === 1 ? 'reply' : 'replies'}`}
            </Text>
            {replies > 0 && (
              <Text color="gray" className={SMALL_TEXT}>
                Last {messageTime(conversation.last_activity_at)}
              </Text>
            )}
            {conversation.run && !inRun && <ConversationRun run={conversation.run} first={first} />}
            {closed ? <Badge color="gray">Closed</Badge> : waiting && <Badge color={conversation.waiting_on_me ? 'amber' : 'gray'}>{waiting}</Badge>}
          </Flex>
        </Flex>
        {onSetClosed && (
          <IconButton
            type="button"
            size="1"
            variant="ghost"
            color="gray"
            radius="full"
            className={cx('m-0', ABOVE_STRETCHED_LINK)}
            title={closed ? 'Reopen' : 'Close'}
            aria-label={`${closed ? 'Reopen' : 'Close'}: ${title.slice(0, 80)}`}
            onClick={() => onSetClosed(!closed)}
          >
            {closed ? <RotateCcw size={16} /> : <CheckCircle2 size={16} />}
          </IconButton>
        )}
      </li>
    </Flex>
  );
};

export default ConversationRow;
