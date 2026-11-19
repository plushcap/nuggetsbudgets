import React from 'react';
import { Box, Callout, Flex, Link, Text } from '@radix-ui/themes';
import { Link as RouterLink } from 'react-router-dom';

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
  /** Buttons under the text, in its column (a banner someone answers: Acknowledge, Dismiss); with `bar`, at the right end. */
  actions?: React.ReactNode;
  /**
   * `dot` (the default): the tinted box with a dot in the tone's colour. `bar`: no dot, a 4px rule
   * down the left edge in the tone's colour, the title in the tone's ink, and the actions (a link,
   * "Household people →") at the right end of the line: an aside that points somewhere else.
   * `line`: as `bar` without the rule (a scenario's one line under the page header).
   */
  variant?: 'dot' | 'bar' | 'line';
}

// The bar's tint, border, rule and title ink, by tone: the tone's own Radix scale.
const BAR = {
  info: 'bg-[var(--blue-2)] border-[var(--blue-6)] [--notice-bar:var(--blue-8)] [--notice-ink:var(--blue-12)]',
  warn: 'bg-[var(--amber-2)] border-[var(--amber-6)] [--notice-bar:var(--amber-9)] [--notice-ink:var(--amber-11)]',
  danger: 'bg-[var(--red-2)] border-[var(--red-6)] [--notice-bar:var(--red-9)] [--notice-ink:var(--red-11)]',
  success: 'bg-[var(--green-2)] border-[var(--green-6)] [--notice-bar:var(--green-9)] [--notice-ink:var(--green-11)]',
  neutral: 'bg-[var(--color-panel-solid)] border-[var(--gray-6)] [--notice-bar:var(--gray-8)] [--notice-ink:var(--gray-12)]',
} as const;

/**
 * A note set apart from the page: a tinted, outlined box with a dot in its tone's colour, an
 * optional bold first line and a sentence or two. A danger is announced when it appears
 * (`role="alert"`); the others are a `note`.
 */
const Notice: React.FC<NoticeProps> = ({ tone = 'info', title, children, actions, variant = 'dot' }) =>
  variant === 'dot' ? (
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
  ) : (
    <Flex
      role={tone === 'danger' ? 'alert' : 'note'}
      justify="between"
      align="center"
      gap="3"
      wrap="wrap"
      px="4"
      py={variant === 'bar' ? '3' : '10px'}
      className={`notice-${variant} rounded-[var(--radius-3)] border ${BAR[tone]}`}
    >
      <Flex direction="column" gap="1" minWidth="0" maxWidth="820px">
        <Text as="p" size="2" className="text-[var(--gray-12)]">
          {title && (
            <Text as="span" weight="bold" className={`${variant === 'bar' ? 'block' : ''} text-[var(--notice-ink)]`}>
              {title}
              {variant === 'line' ? ' · ' : ''}
            </Text>
          )}
          {children}
        </Text>
      </Flex>
      {actions && (
        <Flex gap="3" align="center" wrap="wrap" flexShrink="0">
          {actions}
        </Flex>
      )}
    </Flex>
  );

export default Notice;

/**
 * A notice's link (or, with `onClick`, a button drawn as one): underlined, bold, in ink: "Household
 * people →", "Back to the base plan". The words say where it goes.
 */
export const NoticeLink: React.FC<{ to?: string; onClick?: () => void; children: React.ReactNode; size?: '1' | '2'; 'aria-expanded'?: boolean; 'aria-label'?: string }> = ({
  to,
  onClick,
  children,
  size = '2',
  'aria-expanded': expanded,
  'aria-label': ariaLabel,
}) => (
  <Link asChild size={size} weight="bold" underline="always" highContrast color="gray" className="whitespace-nowrap">
    {to !== undefined ? (
      <RouterLink to={to} {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}>
        {children}
      </RouterLink>
    ) : (
      <button type="button" onClick={onClick} className="cursor-pointer" {...(expanded !== undefined ? { 'aria-expanded': expanded } : {})} {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}>
        {children}
      </button>
    )}
  </Link>
);
