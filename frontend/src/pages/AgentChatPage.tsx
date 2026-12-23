import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Box, Button, Card, Flex, Grid, Select } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { CONVERSATION_VIEWS, type ConversationView } from '@nuggets/shared';
import ChatComposer from '../components/chat/ChatComposer';
import ChatThread from '../components/chat/ChatThread';
import ConversationRow from '../components/chat/ConversationRow';
import DividedList from '../components/chat/DividedList';
import EmptyState from '../components/EmptyState';
import { eyebrowText } from '../components/Eyebrow';
import { FilterChoice, FilterSearch } from '../components/FilterBar';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import SharedPagination from '../components/SharedPagination';
import { CARD_FLUSH, cx } from '../components/templateStyles';
import {
  useChatDirectoryQuery,
  useConversationCountsQuery,
  useConversationsQuery,
  useReactMutation,
  useSetClosedMutation,
  useStartConversationMutation,
} from '../hooks/queries/conversations';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { usePageInRange } from '../hooks/usePageInRange';
import { useSeededState } from '../hooks/useSeededState';
import { useUrlParams, type UrlParamChanges } from '../hooks/useUrlParams';
import { EMPTY_LIST } from '../utils/emptyList';
import { apiErrorMessage } from '../utils/errors';

const PAGE_SIZE = 25;
/** From here the list and a conversation stand side by side; below, one at a time. */
const SIDE_BY_SIDE = '(min-width: 1200px)';
const ANYONE = 'anyone';

const VIEW_LABELS: Record<ConversationView, string> = { waiting: 'Waiting on you', open: 'Open', closed: 'Closed', all: 'All' };
const EMPTY: Record<ConversationView, { title: string; description: string }> = {
  waiting: { title: 'Nothing is waiting on you', description: 'An agent’s question, or a message that names you, shows up here.' },
  open: { title: 'No open conversations', description: 'Your agents post what they did and what they need to know here. Write to one below.' },
  closed: { title: 'Nothing is closed yet', description: 'Close a conversation once it is done, and find it here.' },
  all: { title: 'No conversations yet', description: 'Your agents post what they did and what they need to know here. Write to one below.' },
};

/** Agent Chat: what the ledger's people and agents write each other, a list beside the conversation that is open. */
const AgentChatPage: React.FC = () => {
  const { params, set: setParams } = useUrlParams();
  const wide = useMediaQuery(SIDE_BY_SIDE);
  const view = CONVERSATION_VIEWS.find((each) => each === params.get('view')) ?? 'open';
  const party = params.get('with');
  const openUuid = params.get('chat');
  const [search, setSearch] = React.useState('');
  const searched = useDebouncedValue(search.trim(), 300);
  const [page, setPage] = useSeededState(() => 1, [view, party, searched]);

  const list = useConversationsQuery({ view, with: party ?? undefined, search: searched || undefined, page, limit: PAGE_SIZE }, { poll: true });
  const { data: counts } = useConversationCountsQuery();
  const { data: directory } = useChatDirectoryQuery();
  const start = useStartConversationMutation();
  const react = useReactMutation();
  const setClosed = useSetClosedMutation();
  const conversations = list.data?.conversations ?? EMPTY_LIST;
  const total = list.data?.total ?? 0;

  usePageInRange(page, list.data && !list.isPlaceholderData ? Math.ceil(total / PAGE_SIZE) : undefined, setPage);
  const pathOf = (uuid: string) => {
    const next = new URLSearchParams(params);
    next.set('chat', uuid);
    return `/agent-chat?${next.toString()}`;
  };
  // Another view or person shows another list, so what was open closes (and a wide screen opens that list's first).
  const refilter = (changes: UrlParamChanges) => setParams({ ...changes, chat: null }, { replace: true });

  // Side by side, an empty half helps nobody: the first conversation opens. It goes in the
  // address, so a list that changes under it doesn't change what is open.
  const first = list.isPlaceholderData ? undefined : conversations[0]?.uuid;
  useEffect(() => {
    if (wide && openUuid === null && first !== undefined) setParams({ chat: first }, { replace: true });
  }, [wide, openUuid, first, setParams]);

  const countOf = (each: ConversationView): number | undefined => (each === 'waiting' ? counts?.waiting : each === 'open' ? counts?.open : undefined);
  const failed = (what: string) => (error: unknown) => toast.error(apiErrorMessage(error, what));

  const stream = (
    <Card asChild size="1" className={cx(CARD_FLUSH, wide && 'h-full')}>
      <section aria-label="Conversations">
        <Flex direction="column" className={cx(wide && 'h-full')}>
          <Box flexGrow="1" minHeight="0" className={cx(wide && 'overflow-y-auto')} {...(wide ? { tabIndex: 0, role: 'group', 'aria-label': 'List of conversations' } : {})}>
            {list.isLoading ? (
              <PageLoader label="Loading conversations…" />
            ) : list.error && !list.data ? (
              <EmptyState
                bare
                title="The conversations didn’t load"
                description={apiErrorMessage(list.error, 'The server could not be reached.')}
                action={
                  <Button variant="soft" color="gray" onClick={() => void list.refetch()} loading={list.isRefetching}>
                    Try again
                  </Button>
                }
              />
            ) : conversations.length === 0 ? (
              <EmptyState bare title={searched || party ? 'Nothing matches' : EMPTY[view].title} description={searched || party ? 'Try another word, person or agent.' : EMPTY[view].description} />
            ) : (
              <DividedList>
                {conversations.map((conversation) => (
                  <ConversationRow
                    key={conversation.uuid}
                    conversation={conversation}
                    to={pathOf(conversation.uuid)}
                    current={conversation.uuid === openUuid}
                    onReact={(emoji, remove) =>
                      react.mutate({ uuid: conversation.uuid, message_uuid: conversation.first_message.uuid, emoji, remove }, { onError: failed('The reaction was not saved') })
                    }
                    onSetClosed={(closed) =>
                      setClosed.mutate({ uuid: conversation.uuid, closed, seenSeq: conversation.last_seq }, { onError: failed(closed ? 'The conversation was not closed' : 'The conversation was not reopened') })
                    }
                  />
                ))}
              </DividedList>
            )}
          </Box>
          {total > PAGE_SIZE && (
            <Box px="4" py="2" className="border-t border-[var(--hairline-soft)]">
              <SharedPagination variant="footer" currentPage={page} totalPages={Math.ceil(total / PAGE_SIZE)} totalItems={total} itemsPerPage={PAGE_SIZE} onPageChange={setPage} itemLabel="conversations" />
            </Box>
          )}
          <Box px="4" py="3" className="border-t border-[var(--hairline-soft)]">
            <ChatComposer
              draftKey="new"
              label="Start a conversation"
              placeholder="Message an agent or a person with @"
              // It is open, and may wait on someone else: a view it isn't in would hide it.
              onSend={(body) => start.mutateAsync({ body }).then(({ uuid }) => setParams({ chat: uuid, view: null, with: null }))}
            />
          </Box>
        </Flex>
      </section>
    </Card>
  );

  const thread = openUuid !== null && (
    <ChatThread key={openUuid} uuid={openUuid} fill={wide} onBack={wide ? undefined : () => setParams({ chat: null })} />
  );

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Overview', counts !== undefined && counts.waiting > 0 && `${counts.waiting} waiting on you`)}
        title="Agent Chat"
        subtitle="What your agents did, what they ask, and what you tell them. Everyone in this ledger can read and reply."
        actions={
          <Button size="3" variant="soft" color="gray" asChild>
            <Link to="/settings/mcp">Agent settings</Link>
          </Button>
        }
      />
      <PageStack>
        {(wide || !thread) && (
          <Flex align="center" justify="between" gap="3" wrap="wrap">
            <FilterChoice
              label="Show"
              shape="square"
              value={view}
              onValueChange={(next) => refilter({ view: next === 'open' ? null : next })}
              options={CONVERSATION_VIEWS.map((each) => ({ value: each, label: VIEW_LABELS[each], count: countOf(each) }))}
            />
            <Flex align="center" gap="2" flexGrow="1" justify="end" maxWidth="520px">
              <Select.Root value={party ?? ANYONE} onValueChange={(next) => refilter({ with: next === ANYONE ? null : next })}>
                <Select.Trigger aria-label="With" />
                <Select.Content>
                  <Select.Item value={ANYONE}>With anyone</Select.Item>
                  {directory && directory.agents.length > 0 && (
                    <Select.Group>
                      <Select.Label>Agents</Select.Label>
                      {directory.agents.map((agent) => (
                        <Select.Item key={agent.uuid} value={agent.uuid}>
                          {agent.name}
                        </Select.Item>
                      ))}
                    </Select.Group>
                  )}
                  {directory && directory.people.length > 0 && (
                    <Select.Group>
                      <Select.Label>People</Select.Label>
                      {directory.people.map((person) => (
                        <Select.Item key={person.uuid} value={person.uuid}>
                          {person.me ? `${person.name} (you)` : person.name}
                        </Select.Item>
                      ))}
                    </Select.Group>
                  )}
                </Select.Content>
              </Select.Root>
              <FilterSearch label="Search conversations" value={search} onChange={setSearch} />
            </Flex>
          </Flex>
        )}
        {wide ? (
          <Grid columns="minmax(0, 1fr) minmax(0, 480px)" gap="4" className="h-[max(460px,calc(100dvh-290px*var(--scaling)))]">
            {stream}
            {thread || (
              <Card size="1" className={cx(CARD_FLUSH, 'h-full')}>
                <EmptyState bare title="No conversation open" description="Choose one to read it, or start one." />
              </Card>
            )}
          </Grid>
        ) : (
          thread || stream
        )}
      </PageStack>
    </PageContainer>
  );
};

export default AgentChatPage;
