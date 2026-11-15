import React from 'react';
import { Flex, Text } from '@radix-ui/themes';
import { cx, scaled } from './templateStyles';

/** Up to two capitals for a name: the first letters of its first two words. */
const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0] ?? '')
    .join('')
    .toUpperCase();

const CIRCLE = {
  // A person is ink (near white on navy); the agent is the gold tint, so its lines stand apart.
  person: 'bg-[var(--gray-12)] text-[var(--gray-1)]',
  agent: 'bg-[var(--amber-3)] text-[var(--amber-11)]',
  system: 'bg-[var(--gray-3)] text-[var(--gray-11)]',
} as const;

export interface FeedEntryProps {
  /** Who wrote it ("Nuggets agent", a member's name). */
  who: string;
  /** When, already formatted ("Nov 12, 9:41 PM"). */
  when?: React.ReactNode;
  /** Who it is: a member (the default), the agent (a gold "AI" circle) or the system. */
  kind?: keyof typeof CIRCLE;
  /** The circle's letters; the name's initials, or "AI" for the agent, when left out. */
  letters?: string;
  /** In place of the circle: a profile picture (a Radix `Avatar`, size 2). */
  avatar?: React.ReactNode;
  /** After the time, on the same line: a kind or status `Badge`. */
  meta?: React.ReactNode;
  /** At the right end of the first line: a small ghost button or two. */
  actions?: React.ReactNode;
  /** A reply: set in from the entry it answers. */
  reply?: boolean;
  /** What was said. */
  children: React.ReactNode;
}

/** One entry of an ActivityFeed: a circle with initials, the name and time, then the text. */
export const FeedEntry: React.FC<FeedEntryProps> = ({ who, when, kind = 'person', letters, avatar, meta, actions, reply = false, children }) => (
  <Flex asChild gap="3" py="3" {...(reply ? { pl: scaled(42) } : {})} className="border-b border-[var(--hairline-soft)] first:pt-0 last:border-b-0 last:pb-0">
    <li>
      {avatar ?? (
        <Flex
          align="center"
          justify="center"
          flexShrink="0"
          width={scaled(30)}
          height={scaled(30)}
          className={cx('rounded-full text-[length:calc(11px*var(--scaling))] font-bold', CIRCLE[kind])}
          aria-hidden="true"
        >
          {letters ?? (kind === 'agent' ? 'AI' : initials(who))}
        </Flex>
      )}
      <Flex direction="column" gap="1" minWidth="0" flexGrow="1">
        <Flex align="center" justify="between" gap="2" wrap="wrap">
          <Flex align="center" gap="2" wrap="wrap" minWidth="0">
            <Text size="2">
              <Text weight="bold">{who}</Text>
              {when && <Text color="gray">{' · '}{when}</Text>}
            </Text>
            {meta}
          </Flex>
          {actions && <Flex align="center" gap="1">{actions}</Flex>}
        </Flex>
        <Text as="div" size="2" className="break-words">
          {children}
        </Text>
      </Flex>
    </li>
  </Flex>
);

interface ActivityFeedProps {
  /** The list's name ("Activity"). */
  label: string;
  /** `FeedEntry`s, oldest first. */
  children: React.ReactNode;
}

/**
 * A conversation or a history, oldest first: who, when and what, one entry per line with a soft
 * rule between them. It has no card and no padding of its own: put it in a padded `SectionCard`
 * (label "Activity"), with the reply box under it.
 */
const ActivityFeed: React.FC<ActivityFeedProps> = ({ label, children }) => (
  <Flex asChild direction="column">
    <ol aria-label={label}>{children}</ol>
  </Flex>
);

export default ActivityFeed;
