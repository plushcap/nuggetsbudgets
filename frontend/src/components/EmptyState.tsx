import React from 'react';
import { Card, Flex, Heading, Text } from '@radix-ui/themes';

export interface EmptyStateProps {
  /** What isn't there, in a few words ("No goals in this view"). */
  title: React.ReactNode;
  /** What that means or what to do next. */
  description?: React.ReactNode;
  /** An icon above the title (a lucide icon at 32px), in muted gray. */
  icon?: React.ReactNode;
  /** A way forward: a Button, a link. */
  action?: React.ReactNode;
  /** On its own white card (the default), or bare, inside a card or a table's body that is already there. */
  bare?: boolean;
  /** Less room around it: inside a small card or a table. */
  compact?: boolean;
  /** The title's heading level. Default 2; `none` for plain text (a table's empty body). */
  level?: 2 | 3 | 4 | 'none';
  className?: string;
}

/**
 * What a list, a table or a card shows when it has nothing to show: a short title, a muted
 * line, and at most one way forward, centred. Never a figure: an empty list isn't $0.00.
 */
const EmptyState: React.FC<EmptyStateProps> = ({ title, description, icon, action, bare = false, compact = false, level = 2, className }) => {
  const content = (
    <Flex direction="column" align="center" justify="center" gap="2" px="5" py={compact ? '6' : '8'} className={bare ? className : undefined} data-empty-state="">
      {icon && (
        <Flex align="center" justify="center" mb="1" aria-hidden="true" className="text-[var(--gray-9)]">
          {icon}
        </Flex>
      )}
      {level === 'none' ? (
        <Text as="p" size="3" weight="bold" align="center">
          {title}
        </Text>
      ) : (
        <Heading as={`h${level}`} size="3" weight="bold" align="center">
          {title}
        </Heading>
      )}
      {description && (
        <Text as="p" size="2" color="gray" align="center" className="max-w-[46ch]">
          {description}
        </Text>
      )}
      {action && (
        <Flex gap="2" wrap="wrap" justify="center" mt="2">
          {action}
        </Flex>
      )}
    </Flex>
  );
  if (bare) return content;
  return (
    <Card size="1" className={['[--card-padding:0px]', className].filter(Boolean).join(' ')}>
      {content}
    </Card>
  );
};

export default EmptyState;
