import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { Badge, Box, Button, Card, Flex, Heading, Text } from '@radix-ui/themes';
import { CheckCircle2, RotateCcw } from 'lucide-react';
import toast from 'react-hot-toast';
import { useConversationQuery, useHandledMutation, useReactMutation, useReplyMutation, useSetClosedMutation } from '../../hooks/queries/conversations';
import { apiErrorMessage } from '../../utils/errors';
import EmptyState from '../EmptyState';
import { HeaderBackButton } from '../PageHeader';
import PageLoader from '../PageLoader';
import { CARD_FLUSH, SMALL_TEXT, cx } from '../templateStyles';
import ChatComposer from './ChatComposer';
import ChatMessageView from './ChatMessageView';
import ConversationRun from './ConversationRun';
import DividedList from './DividedList';
import { conversationTitle, messageMoment, messageTime, waitingWords } from './chatDisplay';

/** This near the end (px), a new message scrolls into view; further up, someone is reading. */
const NEAR_END = 120;

interface ChatThreadProps {
  uuid: string;
  /** Fills a set height and scrolls inside (beside the list); else it is as tall as its messages. */
  fill: boolean;
  /** Back to the list, where the thread stands alone. */
  onBack?: (() => void) | undefined;
}

/** One conversation: its messages, oldest first, who it waits on, and the box to answer in. */
const ChatThread: React.FC<ChatThreadProps> = ({ uuid, fill, onBack }) => {
  const query = useConversationQuery(uuid);
  const reply = useReplyMutation();
  const react = useReactMutation();
  const handled = useHandledMutation();
  const setClosed = useSetClosedMutation();
  const log = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const nearEnd = useRef(true);
  const conversation = query.data;
  const lastSeq = conversation?.last_seq;

  // The newest message in view: on opening, and as messages come while the end is.
  useLayoutEffect(() => {
    const box = log.current;
    if (fill && box && lastSeq !== undefined && nearEnd.current) box.scrollTop = box.scrollHeight;
  }, [fill, lastSeq]);

  // Standing alone it replaced the list someone chose it from: the reading place moves to it.
  const alone = onBack !== undefined;
  const loaded = conversation !== undefined;
  useEffect(() => {
    if (alone && loaded) heading.current?.focus();
  }, [alone, loaded]);

  const failed = (what: string) => (error: unknown) => toast.error(apiErrorMessage(error, what));

  const shell = (children: React.ReactNode) => (
    <Card asChild size="1" className={cx(CARD_FLUSH, fill && 'h-full')}>
      <section aria-label="Conversation">{children}</section>
    </Card>
  );
  const back = onBack && <HeaderBackButton onClick={onBack} label="Back to all conversations" />;

  if (!conversation) {
    return shell(
      <Box p="4">
        {back}
        {query.error ? (
          <EmptyState
            bare
            title="The conversation didn’t load"
            description={apiErrorMessage(query.error, 'The server could not be reached.')}
            action={
              <Button variant="soft" color="gray" onClick={() => void query.refetch()} loading={query.isRefetching}>
                Try again
              </Button>
            }
          />
        ) : (
          <PageLoader label="Loading the conversation…" minHeight="12rem" />
        )}
      </Box>,
    );
  }

  const closed = conversation.closed_at !== null;
  const waiting = waitingWords(conversation);
  const paused = conversation.waiting.some((wait) => wait.reason === 'agents_paused');

  return shell(
    <Flex direction="column" className={cx(fill && 'h-full')}>
      <Flex align="start" gap="3" px="4" py="3" className="border-b border-[var(--hairline-soft)]">
        {back}
        <Flex direction="column" gap="1" flexGrow="1" minWidth="0">
          <Heading as="h2" size="3" ref={heading} tabIndex={-1} className="line-clamp-2 break-words outline-hidden">
            {conversationTitle(conversation.topic, conversation.messages[0])}
          </Heading>
          {conversation.run && <ConversationRun run={conversation.run} first={conversation.messages[0]} />}
          {closed ? (
            <Text color="gray" className={SMALL_TEXT} title={messageMoment(conversation.closed_at ?? '')}>
              Closed{conversation.closed_by ? ` by ${conversation.closed_by.name}` : ''} · {messageTime(conversation.closed_at ?? '')}
            </Text>
          ) : (
            waiting && (
              <Flex align="center" gap="2" wrap="wrap">
                <Badge color={conversation.waiting_on_me ? 'amber' : 'gray'}>{waiting}</Badge>
                {conversation.waiting_on_me && !paused && (
                  <Button
                    type="button"
                    size="1"
                    variant="ghost"
                    color="gray"
                    className="m-0"
                    loading={handled.isPending}
                    onClick={() => handled.mutate({ uuid, seenSeq: conversation.last_seq }, { onError: failed('That was not saved') })}
                  >
                    Mark as handled
                  </Button>
                )}
              </Flex>
            )
          )}
        </Flex>
        <Button
          type="button"
          size="1"
          variant="soft"
          color="gray"
          loading={setClosed.isPending}
          onClick={() =>
            setClosed.mutate(
              { uuid, closed: !closed, seenSeq: conversation.last_seq },
              {
                onError: (error) => {
                  failed(closed ? 'The conversation was not reopened' : 'The conversation was not closed')(error);
                  // Refused for something newer: show it.
                  void query.refetch();
                },
              },
            )
          }
        >
          {closed ? <RotateCcw size={13} aria-hidden="true" /> : <CheckCircle2 size={13} aria-hidden="true" />}
          {closed ? 'Reopen' : 'Close'}
        </Button>
      </Flex>

      <Box
        ref={log}
        px="4"
        flexGrow="1"
        minHeight="0"
        className={cx(fill && 'overflow-y-auto')}
        // A box that scrolls is reached by the keyboard.
        {...(fill ? { tabIndex: 0 } : {})}
        role="log"
        aria-label="Messages"
        onScroll={(event) => {
          const box = event.currentTarget;
          nearEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END;
        }}
      >
        <DividedList ordered>
          {conversation.messages.map((message) => (
            <ChatMessageView
              key={message.uuid}
              message={message}
              onReact={(emoji, remove) => react.mutate({ uuid, message_uuid: message.uuid, emoji, remove }, { onError: failed('The reaction was not saved') })}
            />
          ))}
        </DividedList>
      </Box>

      <Flex direction="column" gap="2" px="4" py="3" className="border-t border-[var(--hairline-soft)]">
        {paused && (
          <Text color="gray" className={SMALL_TEXT}>
            Only agents have written here for a while, so they stopped. They go on once a person answers.
          </Text>
        )}
        <ChatComposer
          draftKey={uuid}
          label="Reply"
          placeholder={closed ? 'Reply to open it again' : 'Reply, or @ someone'}
          onSend={(body) => {
            nearEnd.current = true;
            return reply.mutateAsync({ uuid, body, seen_seq: conversation.last_seq });
          }}
        />
      </Flex>
    </Flex>,
  );
};

export default ChatThread;
