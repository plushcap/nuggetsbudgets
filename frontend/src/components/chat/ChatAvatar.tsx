import React from 'react';
import { Flex } from '@radix-ui/themes';
import type { ChatParty } from '@nuggets/shared';
import { cx, scaled } from '../templateStyles';

const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0] ?? '')
    .join('')
    .toUpperCase();

/** Who wrote: a person's initials in a circle, an agent's emoji in a gold square. The name stands beside it. */
const ChatAvatar: React.FC<{ party: Pick<ChatParty, 'type' | 'name' | 'icon'>; size?: number }> = ({ party, size = 34 }) => (
  <Flex
    align="center"
    justify="center"
    flexShrink="0"
    width={scaled(size)}
    height={scaled(size)}
    aria-hidden="true"
    className={cx(
      'font-bold text-[length:calc(12px*var(--scaling))]',
      party.type === 'person' && 'rounded-full bg-[var(--gray-12)] text-[var(--gray-1)]',
      party.type === 'agent' && 'rounded-[var(--radius-3)] bg-[var(--amber-3)] text-[var(--amber-11)] text-[length:calc(17px*var(--scaling))]',
      party.type === 'system' && 'rounded-[var(--radius-3)] bg-[var(--gray-3)] text-[var(--gray-11)]',
    )}
  >
    {party.type === 'agent' ? (party.icon ?? '🤖') : party.type === 'system' ? 'N' : initials(party.name)}
  </Flex>
);

export default ChatAvatar;
