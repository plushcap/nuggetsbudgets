import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Flex, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import type { ChatRecordType, ConversationSummary } from '@nuggets/shared';
import { useConversationsQuery, useStartConversationMutation } from '../../hooks/queries/conversations';
import { apiErrorMessage } from '../../utils/errors';
import { EMPTY_LIST } from '../../utils/emptyList';
import Notice, { NoticeLink } from '../Notice';
import SectionCard from '../SectionCard';
import ChatComposer from './ChatComposer';
import ConversationRow from './ConversationRow';
import { conversationPath, conversationTitle } from './chatDisplay';

interface RecordChatsProps {
  type: ChatRecordType;
  uuid: string;
}

/** The most conversations a record's card lists; the newest, and the card says when there are more. */
const SHOWN = 10;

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

/** A record's conversations, and a box to start one about it. */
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
          key={uuid}
          draftKey={`${type}-${uuid}`}
          label="Start a conversation about this"
          placeholder="Ask about this, or @ someone"
          action="Send"
          onSend={(body) =>
            start.mutateAsync({ body, links: [{ type, uuid }] }).then(
              (conversation) => navigate(conversationPath(conversation.uuid)),
              (failure: unknown) => {
                toast.error(apiErrorMessage(failure, 'The message was not sent'));
                throw failure;
              },
            )
          }
        />
      }
    >
      {conversations.length > 0 ? (
        <Flex asChild direction="column" m="0" p="0" className="list-none divide-y divide-[var(--hairline-soft)]">
          <ul>
            {conversations.map((conversation) => (
              <ConversationRow key={conversation.uuid} conversation={conversation} to={conversationPath(conversation.uuid)} />
            ))}
          </ul>
        </Flex>
      ) : (
        <Text as="p" size="2" color="gray" className="px-5 py-4">
          {isLoading || isPlaceholderData ? 'Loading conversations…' : error ? 'The conversations didn’t load.' : 'No conversation links to this yet.'}
        </Text>
      )}
    </SectionCard>
  );
};

export default RecordChats;
