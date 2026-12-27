import React from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import AgentRuns from '../components/chat/AgentRuns';
import { CHAT_TABS } from '../components/chat/chatDisplay';
import Discussions from '../components/chat/Discussions';
import { eyebrowText } from '../components/Eyebrow';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import { ParamTabPanel, ParamTabs } from '../components/TabNav';
import { useConversationCountsQuery } from '../hooks/queries/conversations';

/** Agent Chat: what the ledger's people and agents write each other (Discussions), and the log of what the agents did (Activity). */
const AgentChatPage: React.FC = () => {
  const { data: counts } = useConversationCountsQuery();
  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Overview', counts !== undefined && counts.waiting > 0 && `${counts.waiting} waiting on you`)}
        title="Agent Chat"
        subtitle="What your agents ask and what you tell them, and a log of what they did. Everyone in this ledger can read it."
        actions={
          <Button size="3" variant="soft" color="gray" asChild>
            <Link to="/settings/mcp">Agent settings</Link>
          </Button>
        }
      />
      <ParamTabs label="Agent Chat" tabs={CHAT_TABS}>
        <ParamTabPanel value="discussions">
          <Discussions />
        </ParamTabPanel>
        <ParamTabPanel value="activity">
          <AgentRuns />
        </ParamTabPanel>
      </ParamTabs>
    </PageContainer>
  );
};

export default AgentChatPage;
