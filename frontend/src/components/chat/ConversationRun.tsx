import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Link, Text } from '@radix-ui/themes';
import type { ChatMessage, ChatRun } from '@nuggets/shared';
import { ABOVE_STRETCHED_LINK } from '../StretchedLink';
import { SMALL_TEXT, cx } from '../templateStyles';
import { raisedInRun, runName, runPath } from './chatDisplay';

/** The agent's run a conversation came from, or is about: a link to it. */
const ConversationRun: React.FC<{ run: ChatRun; first: ChatMessage | undefined }> = ({ run, first }) => (
  <Text color="gray" className={cx(SMALL_TEXT, ABOVE_STRETCHED_LINK, 'break-words')}>
    {first && raisedInRun(first) ? 'From ' : 'About '}
    <Link asChild color="gray" underline="always">
      <RouterLink to={runPath(run.uuid)}>{runName(run)}</RouterLink>
    </Link>
  </Text>
);

export default ConversationRun;
