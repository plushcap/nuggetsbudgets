import React from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { Flex, Link, Text } from '@radix-ui/themes';
import type { ChatRecordType, ConversationSummary } from '@nuggets/shared';
import { useAgentRunsQuery, useConversationsQuery, useStartConversationMutation } from '../../hooks/queries/conversations';
import { EMPTY_LIST } from '../../utils/emptyList';
import Notice, { NoticeLink } from '../Notice';
import SectionCard from '../SectionCard';
import ChatComposer from './ChatComposer';
import ConversationRow from './ConversationRow';
import DividedList from './DividedList';
import { conversationPath, conversationTitle, runBy, runName, runPath } from './chatDisplay';

interface RecordChatsProps {
  type: ChatRecordType;
  uuid: string;
}

/** The most conversations a record's card lists; the newest, and the card says when there are more. */
const SHOWN = 10;
const RUNS_SHOWN = 3;

/** What a conversation is called, on the banner's line. */
const shortTitle = ({ topic, first_message: first }: ConversationSummary): string => {
  const title = conversationTitle(topic, first);
  return title.length > 140 ? `${title.slice(0, 139).trimEnd()}…` : title;
};

/** The conversations that link to a record: its banner and its card share the request. */
const useRecordChats = ({ type, uuid }: RecordChatsProps) => useConversationsQuery({ view: 'all', record_type: type, record_uuid: uuid, limit: SHOWN });

/** A line at the top of a record's page for each conversation about it that waits on the person reading. */
export const RecordChatBanner: React.FC<RecordChatsProps> = (props) => {
  const { data, isPlaceholderData } = useRecordChats(props);
  const waiting = isPlaceholderData ? [] : (data?.conversations ?? []).filter((conversation) => conversation.waiting_on_me);
  if (waiting.length === 0) return null;
  return (
    <Flex direction="column" gap="2">
      {waiting.map((conversation) => (
        <Notice
          key={conversation.uuid}
          tone="warn"
          variant="line"
          title={conversation.first_message.author.name}
          actions={<NoticeLink to={conversationPath(conversation.uuid)}>Open conversation</NoticeLink>}
        >
          <span className="[overflow-wrap:anywhere]">{shortTitle(conversation)}</span>
        </Notice>
      ))}
    </Flex>
  );
};

/** The agents' runs that worked on a record, the latest first; nothing when none did. */
const RecordRuns: React.FC<RecordChatsProps> = ({ type, uuid }) => {
  const { data, isPlaceholderData } = useAgentRunsQuery({ record_type: type, record_uuid: uuid, limit: RUNS_SHOWN });
  if (!data || isPlaceholderData || data.runs.length === 0) return null;
  return (
    <Flex asChild direction="column" gap="1" m="0" px="5" py="3" className="list-none border-t border-[var(--hairline-soft)]">
      <ul aria-label="Agent runs">
        {data.runs.map((run) => (
          <Text key={run.uuid} asChild size="2" className="break-words">
            <li>
              In{' '}
              <Link asChild underline="always">
                <RouterLink to={runPath(run.uuid)}>{runName(run)}</RouterLink>
              </Link>
              <Text color="gray"> · {runBy(run.agent)}</Text>
            </li>
          </Text>
        ))}
      </ul>
    </Flex>
  );
};

/** A record's conversations, the agents' runs that worked on it, and a box to start a conversation about it. */
const RecordChats: React.FC<RecordChatsProps> = ({ type, uuid }) => {
  const { data, isLoading, error, isPlaceholderData } = useRecordChats({ type, uuid });
  const start = useStartConversationMutation();
  const navigate = useNavigate();
  const conversations = isPlaceholderData ? EMPTY_LIST : (data?.conversations ?? EMPTY_LIST);
  const total = data?.total ?? 0;
  return (
    <SectionCard
      label="Agent Chat"
      {...(total > SHOWN ? { aside: <Text color="gray" className="note-text">{`Newest ${SHOWN} of ${total}`}</Text> } : {})}
      footer={
        <ChatComposer
          draftKey={`${type}-${uuid}`}
          label="Start a conversation about this"
          placeholder="Ask about this, or @ someone"
          onSend={(body) => start.mutateAsync({ body, links: [{ type, uuid }] }).then((conversation) => navigate(conversationPath(conversation.uuid)))}
        />
      }
    >
      {conversations.length > 0 ? (
        <DividedList>
          {conversations.map((conversation) => (
            <ConversationRow key={conversation.uuid} conversation={conversation} to={conversationPath(conversation.uuid)} />
          ))}
        </DividedList>
      ) : (
        <Text as="p" size="2" color="gray" className="px-5 py-4">
          {isLoading || isPlaceholderData ? 'Loading conversations…' : error ? 'The conversations didn’t load.' : 'No conversation links to this yet.'}
        </Text>
      )}
      <RecordRuns type={type} uuid={uuid} />
    </SectionCard>
  );
};

export default RecordChats;
