import React from 'react';
import { Box, Flex, Text } from '@radix-ui/themes';
import { TONE_DOT, TONE_TEXT, classes, type StatusTone } from './displayTones';

export type { StatusTone } from './displayTones';

export interface StatusDotProps {
  /** What the status says: `green` done or healthy, `amber` soon or partial, `red` late or failed, `gray` nothing yet, `gold` and `blue` for a highlight or a note. */
  tone: StatusTone;
  /** The status in words ("Paid", "Due soon"). Without any, the dot stands alone: give it a `label`, or it says nothing to a screen reader. */
  children?: React.ReactNode;
  /** A lone dot's name for a screen reader. */
  label?: string;
  /** The words in the tone's colour and semibold (a table's status column; the default), or `plain`: muted text beside a coloured dot (a footnote). */
  variant?: 'status' | 'plain';
  /** `1`: a 6px dot and 13px words (the default, a table cell). `2`: an 8px dot (a list row). */
  size?: '1' | '2';
  /** Regular weight for the words ("Connected" beside an account). */
  weight?: 'regular' | 'medium';
  className?: string;
}

const DOT_SIZE = { '1': '6px', '2': '8px' } as const;

/** The dot alone: a status colour with no words, beside a row's own text. */
export const Dot: React.FC<{ tone: StatusTone; size?: '1' | '2'; label?: string; className?: string }> = ({ tone, size = '1', label, className }) => (
  <Box
    as="span"
    display="inline-block"
    flexShrink="0"
    width={DOT_SIZE[size]}
    height={DOT_SIZE[size]}
    className={classes('rounded-full', TONE_DOT[tone], className)}
    {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    data-tone={tone}
  />
);

/**
 * A status as a dot and a word: "● Paid", "● Due soon", "● Overdue". The word carries the
 * meaning; the dot and the colour repeat it.
 */
const StatusDot: React.FC<StatusDotProps> = ({ tone, children, label, variant = 'status', size = '1', weight = 'medium', className }) => {
  if (children === undefined || children === null || children === false) {
    return <Dot tone={tone} size={size} {...(label ? { label } : {})} {...(className ? { className } : {})} />;
  }
  return (
    <Flex as="span" display="inline-flex" align="center" gap={size === '1' ? '6px' : '2'} className={className}>
      <Dot tone={tone} size={size} />
      <Text
        as="span"
        weight={variant === 'plain' ? 'regular' : weight}
        className={classes('note-text', variant === 'plain' ? TONE_TEXT.gray : TONE_TEXT[tone])}
      >
        {children}
      </Text>
    </Flex>
  );
};

/** The tone of the status words the app uses, so the same word is the same colour on every page. */
const STATUS_WORD_TONES: Record<string, StatusTone> = {
  paid: 'green',
  cleared: 'green',
  active: 'green',
  connected: 'green',
  success: 'green',
  balanced: 'green',
  matches: 'green',
  current: 'green',
  healthy: 'green',
  fresh: 'green',
  enabled: 'green',
  funded: 'green',
  received: 'green',
  reconciled: 'green',
  completed: 'green',
  'on track': 'green',
  pending: 'amber',
  stale: 'amber',
  'due soon': 'amber',
  partial: 'amber',
  'partly received': 'amber',
  running: 'amber',
  invited: 'amber',
  expiring: 'amber',
  warning: 'amber',
  'near limit': 'amber',
  overdue: 'red',
  failed: 'red',
  error: 'red',
  missing: 'red',
  locked: 'red',
  mismatch: 'red',
  over: 'red',
  'over budget': 'red',
  critical: 'red',
};

/**
 * The tone for a status word ("Paid" is green, "Due soon" amber, "Overdue" red), whatever its
 * case; a word it doesn't know (Upcoming, Expected, Paused, Archived, Skipped…) is gray.
 */
export const statusTone = (status: string): StatusTone => STATUS_WORD_TONES[status.trim().toLowerCase()] ?? 'gray';

export default StatusDot;
