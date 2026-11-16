import React from 'react';
import { Button, Text } from '@radix-ui/themes';
import type { CloseOutStatusResponse } from '@nuggets/shared';
import Notice from '../Notice';

interface CloseStatementNoticeProps {
  /** The period's close-out status; nothing shows until it has loaded, or for an open period. */
  status: CloseOutStatusResponse | undefined;
  /** Whether the page shows today's figures rather than the ones saved at the close. */
  showingToday: boolean;
  /** Switch between the two. */
  onToggle: () => void;
}

/**
 * Close-out's word on a closed month's figures. A month closed since statements were kept shows
 * the statement saved at its close; when today's figures differ (an unfiled transaction dated in
 * it, an account no longer an envelope or zero-balance account…), this says what changed, as the
 * server worked it out, with a way to see today's figures and back. A month closed before
 * statements were kept has only today's figures, and this says so. Nothing otherwise.
 */
const CloseStatementNotice: React.FC<CloseStatementNoticeProps> = ({ status, showingToday, onToggle }) => {
  if (!status?.closed) return null;
  const name = status.period.name;
  if (!status.statement) {
    return (
      <Notice tone="neutral" title="Figures as of today">
        {name} was closed before close-out statements were kept, so these are today’s figures, not the ones it was closed with.
      </Notice>
    );
  }
  const lines = status.since_close?.lines ?? [];
  if (lines.length === 0) return null;
  return (
    <Notice
      tone={showingToday ? 'neutral' : 'warn'}
      title={showingToday ? `Today’s figures for ${name}` : `Changed since ${name} closed`}
      actions={
        <Button variant="soft" color="gray" onClick={onToggle}>
          {showingToday ? 'Show the figures at the close' : 'Show today’s figures'}
        </Button>
      }
    >
      <Text as="span" className="block">
        {showingToday
          ? `These are worked out again today. The figures ${name} was closed with differ:`
          : `These are the figures ${name} was closed with. Today’s differ:`}
      </Text>
      {/* Lines, not a list: the notice's text is a paragraph. */}
      {lines.map((line) => (
        <Text key={line} as="span" className="block">
          {line}
        </Text>
      ))}
    </Notice>
  );
};

export default CloseStatementNotice;
