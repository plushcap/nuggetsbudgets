import React, { useEffect, useRef, useState } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { Badge, Box, Button, Card, Flex, Heading, Link, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import type { AgentRunDetail, AgentRunItem, ConversationSummary } from '@nuggets/shared';
import { useAgentRunQuery, useReactMutation, useStartConversationMutation } from '../../hooks/queries/conversations';
import { localMonthDay, shortInstant } from '../../utils/dateUtils';
import { apiErrorMessage } from '../../utils/errors';
import EmptyState from '../EmptyState';
import { Money } from '../LedgerMoneyFormat';
import { HeaderBackButton } from '../PageHeader';
import PageLoader from '../PageLoader';
import { CARD_FLUSH, SMALL_TEXT, cx } from '../templateStyles';
import ChatComposer from './ChatComposer';
import { MessageText, NEW_TAB, NewTabMark } from './ChatMessageView';
import ConversationRow from './ConversationRow';
import DividedList from './DividedList';
import { conversationPath, conversationTitle, itemLinks, linkHref, messageMoment, movedWords, runBy, waitingWords } from './chatDisplay';

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <Box asChild>
    <section aria-label={title}>
      <Heading as="h3" size="2" mb="1">
        {title}
      </Heading>
      <Box className="border-t border-[var(--hairline)]">{children}</Box>
    </section>
  </Box>
);

/** A question the agent raised in the run: what became of it, and, while it is open, what was asked and a quick answer. */
const RunQuestion: React.FC<{ question: ConversationSummary }> = ({ question }) => {
  const react = useReactMutation();
  const { first_message: first, closed_at: closedAt } = question;
  const waiting = waitingWords(question);
  const to = conversationPath(question.uuid);
  const title = conversationTitle(question.topic, first);
  return (
    <Flex asChild direction="column" gap="2" py="3">
      <li>
        <Flex justify="between" align="start" gap="3">
          <Link asChild size="2" underline="always" className="min-w-0 break-words">
            <RouterLink to={to}>{title}</RouterLink>
          </Link>
          {closedAt !== null ? <Badge color="gray">Closed</Badge> : waiting && <Badge color={question.waiting_on_me ? 'amber' : 'gray'}>{waiting}</Badge>}
        </Flex>
        {closedAt === null && (
          <>
            <MessageText message={first} />
            <Flex gap="2" wrap="wrap">
              {/* A thumbs up says yes to the question as first asked: not once there is more to read. */}
              {first.kind === 'question' && question.reply_count === 0 && !first.reactions.some((reaction) => reaction.mine) && (
                <Button
                  type="button"
                  size="1"
                  variant="surface"
                  color="gray"
                  highContrast
                  loading={react.isPending}
                  aria-label={`👍 Yes, do that: ${title.slice(0, 80)}`}
                  onClick={() =>
                    react.mutate(
                      { uuid: question.uuid, message_uuid: first.uuid, emoji: '👍', remove: false },
                      { onError: (error) => toast.error(apiErrorMessage(error, 'The reaction was not saved')) },
                    )
                  }
                >
                  👍 Yes, do that
                </Button>
              )}
              <Button asChild size="1" variant="surface" color="gray" highContrast>
                <RouterLink to={to} aria-label={`Reply: ${title.slice(0, 80)}`}>
                  Reply
                </RouterLink>
              </Button>
            </Flex>
          </>
        )}
      </li>
    </Flex>
  );
};

/** A record the run worked on, as it was then: where it opens, and where a transaction is now when it has moved. */
const RunItem: React.FC<{ item: AgentRunItem; onDiscuss: () => void }> = ({ item, onDiscuss }) => {
  const href = linkHref({ type: item.type, uuid: item.record_uuid, label: item.label });
  const moved = movedWords(item);
  return (
    <Flex asChild justify="between" gap="3" py="2">
      <li>
        <Box minWidth="0">
          <Text as="div" size="2" className="[overflow-wrap:anywhere]">
            {href === null ? (
              <>
                <Text weight="medium">{item.label}</Text> <Text color="gray">(deleted)</Text>
              </>
            ) : (
              <Link asChild color="gray" highContrast weight="medium" underline="hover">
                <RouterLink to={href} {...NEW_TAB} {...(item.type === 'document' ? { reloadDocument: true } : {})}>
                  {item.label} <NewTabMark />
                </RouterLink>
              </Link>
            )}
            {item.date && (
              <Text color="gray" className={SMALL_TEXT}>
                {' '}
                {localMonthDay(item.date)}
              </Text>
            )}
          </Text>
          {(item.filed_under || item.note) && (
            <Text as="div" size="2" className="[overflow-wrap:anywhere]">
              {item.filed_under}
              {item.note && (
                <Text color="gray">
                  {item.filed_under && ' · '}
                  {item.note}
                </Text>
              )}
            </Text>
          )}
          {moved && (
            <Badge color="gray" mt="1">
              {moved}
            </Badge>
          )}
        </Box>
        <Flex direction="column" align="end" gap="1" flexShrink="0">
          {item.amount !== null && (
            <Text size="2">
              <Money amount={item.amount} />
            </Text>
          )}
          {href !== null && (
            <Button type="button" size="1" variant="ghost" className="m-0" aria-label={`Discuss ${item.label}`} onClick={onDiscuss}>
              Discuss
            </Button>
          )}
        </Flex>
      </li>
    </Flex>
  );
};

/** What a new conversation is about: the run, or one record of it. */
type About = 'run' | AgentRunItem;

/** The box to start a conversation about a run or one of its records, which then opens in Discussions. */
const DiscussBox: React.FC<{ run: AgentRunDetail; about: About; onCancel: () => void }> = ({ run, about, onCancel }) => {
  const start = useStartConversationMutation();
  const navigate = useNavigate();
  const item = about === 'run' ? null : about;
  return (
    <Flex direction="column" gap="2" px="4" py="3" className="border-t border-[var(--hairline-soft)]">
      <Flex justify="between" align="center" gap="3">
        <Text color="gray" className={cx(SMALL_TEXT, 'min-w-0 break-words')}>
          About {item ? item.label : 'this run'}. It goes to {run.agent.name}, or to whoever you name with @.
        </Text>
        <Button type="button" size="1" variant="ghost" color="gray" className="m-0" onClick={onCancel}>
          Cancel
        </Button>
      </Flex>
      <ChatComposer
        key={item?.uuid ?? 'run'}
        focusOnOpen
        draftKey={`run-${item?.uuid ?? run.uuid}`}
        label={item ? `Discuss ${item.label}` : 'Discuss this run'}
        placeholder="Ask about this, or @ someone"
        onSend={(body) =>
          start
            .mutateAsync({ body, run_uuid: run.uuid, ...(item?.record_uuid ? { links: [{ type: item.type, uuid: item.record_uuid }] } : {}) })
            .then((conversation) => navigate(conversationPath(conversation.uuid)))
        }
      />
    </Flex>
  );
};

interface AgentRunViewProps {
  uuid: string;
  /** Fills a set height and scrolls inside (beside the list); else it is as tall as what it shows. */
  fill: boolean;
  /** Back to the list, where the run stands alone. */
  onBack?: (() => void) | undefined;
}

/** One run of an agent: what it did, what it asked, and what people said of it since. */
const AgentRunView: React.FC<AgentRunViewProps> = ({ uuid, fill, onBack }) => {
  const query = useAgentRunQuery(uuid);
  const [about, setAbout] = useState<About | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const run = query.data;

  // Standing alone it replaced the list someone chose it from: the reading place moves to it.
  const alone = onBack !== undefined;
  const loaded = run !== undefined;
  useEffect(() => {
    if (alone && loaded) heading.current?.focus();
  }, [alone, loaded]);

  const back = onBack && <HeaderBackButton onClick={onBack} label="Back to all runs" />;
  const shell = (children: React.ReactNode) => (
    <Card asChild size="1" className={cx(CARD_FLUSH, fill && 'h-full')}>
      <section aria-label="Agent run">{children}</section>
    </Card>
  );
  if (!run) {
    return shell(
      <Box p="4">
        {back}
        {query.error ? (
          <EmptyState
            bare
            title="The run didn’t load"
            description={apiErrorMessage(query.error, 'The server could not be reached.')}
            action={
              <Button variant="soft" color="gray" onClick={() => void query.refetch()} loading={query.isRefetching}>
                Try again
              </Button>
            }
          />
        ) : (
          <PageLoader label="Loading the run…" minHeight="12rem" />
        )}
      </Box>,
    );
  }

  const links = itemLinks(run.items);
  const words = (body: string) => <MessageText message={{ body, mentions: [], links }} />;
  return shell(
    <Flex direction="column" className={cx(fill && 'h-full')}>
      <Flex align="start" gap="3" px="4" py="3" className="border-b border-[var(--hairline-soft)]">
        {back}
        <Flex direction="column" gap="1" flexGrow="1" minWidth="0">
          <Heading as="h2" size="3" ref={heading} tabIndex={-1} className="break-words outline-hidden">
            {run.title}
          </Heading>
          <Text color="gray" className={cx(SMALL_TEXT, 'break-words')} title={messageMoment(run.created_at)}>
            {shortInstant(run.created_at)} · {runBy(run.agent)}
          </Text>
        </Flex>
        <Button type="button" size="1" variant="soft" color="gray" onClick={() => setAbout('run')}>
          Discuss this run
        </Button>
      </Flex>

      <Flex direction="column" gap="5" px="4" py="3" flexGrow="1" minHeight="0" className={cx(fill && 'overflow-y-auto')} {...(fill ? { tabIndex: 0, role: 'group', 'aria-label': 'What the run did' } : {})}>
        {words(run.summary)}
        {run.questions.length > 0 && (
          <Section title="Questions">
            <DividedList>
              {run.questions.map((question) => (
                <RunQuestion key={question.uuid} question={question} />
              ))}
            </DividedList>
          </Section>
        )}
        {run.items.length > 0 && (
          <Section title="What it worked on">
            <DividedList ordered>
              {run.items.map((item) => (
                <RunItem key={item.uuid} item={item} onDiscuss={() => setAbout(item)} />
              ))}
            </DividedList>
          </Section>
        )}
        {run.left_alone && (
          <Section title="Left alone">
            <Box pt="2">{words(run.left_alone)}</Box>
          </Section>
        )}
        {run.worth_knowing && (
          <Section title="Worth knowing">
            <Box pt="2">{words(run.worth_knowing)}</Box>
          </Section>
        )}
        {run.discussions.length > 0 && (
          <Section title="Discussions about this run">
            <Box mx="-4">
              <DividedList>
                {run.discussions.map((discussion) => (
                  <ConversationRow key={discussion.uuid} conversation={discussion} to={conversationPath(discussion.uuid)} inRun />
                ))}
              </DividedList>
            </Box>
          </Section>
        )}
      </Flex>
      {about && <DiscussBox run={run} about={about} onCancel={() => setAbout(null)} />}
    </Flex>,
  );
};

export default AgentRunView;
