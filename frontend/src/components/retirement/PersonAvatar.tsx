import React from 'react';
import { Flex, Text } from '@radix-ui/themes';

/** The initials of a name: "Alex Rivera" → "AR", "Sam" → "S". */
export const initialsOf = (name: string): string =>
  name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? '')
    .join('');

// The household's first person in the theme's gold, the next in blue, by their place in the plan.
const FILLS = ['bg-[var(--accent-7)]', 'bg-[var(--blue-6)]', 'bg-[var(--green-6)]', 'bg-[var(--gray-6)]'] as const;

/** A person's initials in a 40px circle, beside their name on a card. Decorative: the name is beside it. */
const PersonAvatar: React.FC<{ name: string; index: number }> = ({ name, index }) => (
  <Flex
    align="center"
    justify="center"
    width="40px"
    height="40px"
    flexShrink="0"
    aria-hidden="true"
    className={`rounded-full text-[var(--gray-12)] ${FILLS[index % FILLS.length] ?? FILLS[0]}`}
  >
    <Text size="2" weight="bold">
      {initialsOf(name)}
    </Text>
  </Flex>
);

export default PersonAvatar;
