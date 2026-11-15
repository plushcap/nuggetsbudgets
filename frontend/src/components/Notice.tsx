import React from 'react';
import { Box, Callout, Flex, Text } from '@radix-ui/themes';

/** What a notice is for: something to know, a caution, a danger, a confirmation, or a plain aside. */
export type NoticeTone = 'info' | 'warn' | 'danger' | 'success' | 'neutral';

// The tone's Radix colour, the box's fill (a tint of that colour, or the panel's own fill for a
// plain aside: gray's tint is the page itself) and its dot.
const TONE = {
  info: { color: 'blue', fill: 'bg-[var(--accent-2)]', dot: 'bg-[var(--accent-11)]' },
  warn: { color: 'amber', fill: 'bg-[var(--accent-2)]', dot: 'bg-[var(--accent-9)]' },
  danger: { color: 'red', fill: 'bg-[var(--accent-3)]', dot: 'bg-[var(--accent-9)]' },
  success: { color: 'green', fill: 'bg-[var(--accent-3)]', dot: 'bg-[var(--accent-9)]' },
  neutral: { color: 'gray', fill: 'bg-[var(--color-panel-solid)]', dot: 'bg-[var(--accent-9)]' },
} as const;

interface NoticeProps {
  tone?: NoticeTone;
  /** A bold first line ("When to use this"). */
  title?: string;
  /** The text. */
  children: React.ReactNode;
  /** Buttons under the text, in its column (a banner someone answers: Acknowledge, Dismiss). */
  actions?: React.ReactNode;
}

/**
 * A note set apart from the page: a tinted, outlined box with a dot in its tone's colour, an
 * optional bold first line and a sentence or two. A danger is announced when it appears
 * (`role="alert"`); the others are a `note`.
 */
const Notice: React.FC<NoticeProps> = ({ tone = 'info', title, children, actions }) => (
  <Callout.Root color={TONE[tone].color} variant="surface" highContrast role={tone === 'danger' ? 'alert' : 'note'} className={TONE[tone].fill}>
    <Callout.Icon>
      <Box width="8px" height="8px" className={`rounded-full ${TONE[tone].dot}`} aria-hidden="true" />
    </Callout.Icon>
    <Callout.Text>
      {title && (
        <Text as="span" weight="bold" className="block">
          {title}
        </Text>
      )}
      {children}
    </Callout.Text>
    {/* The callout's grid puts all but the icon in the text's column. */}
    {actions && (
      <Flex gap="3" align="center" wrap="wrap">
        {actions}
      </Flex>
    )}
  </Callout.Root>
);

export default Notice;
