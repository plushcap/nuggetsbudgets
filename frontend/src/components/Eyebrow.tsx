import React from 'react';
import { Heading, Text } from '@radix-ui/themes';
import { classes } from './displayTones';

/** The parts of an eyebrow, joined with a middle dot; an empty one is left out: "Planning · November 2026". */
export const eyebrowText = (...parts: (string | number | null | undefined | false)[]): string =>
  parts.filter((part) => part !== null && part !== undefined && part !== false && part !== '').join(' · ');

interface EyebrowProps {
  /** The text, in any case: it is shown in spaced capitals. */
  children: React.ReactNode;
  /** `gold` (the default) above a page title or beside a figure; `gray` for a section's label. */
  tone?: 'gold' | 'gray';
  /** The element it is: a `span` unless it sits on a line of its own (`div`, `p`). */
  as?: 'span' | 'div' | 'p';
  id?: string;
  className?: string;
}

/**
 * The small spaced capitals above a page's title ("PLANNING · NOVEMBER 2026"), on paper and on
 * navy alike: gold 11 on paper, the brand gold on navy. It is a label, not a heading: the h1
 * under it names the page.
 */
const Eyebrow: React.FC<EyebrowProps> = ({ children, tone = 'gold', as = 'span', id, className }) => (
  <Text
    as={as}
    {...(id ? { id } : {})}
    className={classes('caps-label', tone === 'gold' ? 'text-[var(--gold-label)]' : 'text-[var(--gray-11)]', className)}
  >
    {children}
  </Text>
);

interface CapsLabelProps {
  children: React.ReactNode;
  /** A heading's level, when the label names a section; a plain `span` without one. */
  level?: 2 | 3 | 4;
  id?: string;
  className?: string;
}

/**
 * A section's label in the same small capitals, muted: a card's "NEEDS ATTENTION", a figure's
 * "ASSETS". With a `level` it is that heading (it keeps the label's size), so the section has a
 * name a screen reader lists.
 */
export const CapsLabel: React.FC<CapsLabelProps> = ({ children, level, id, className }) => {
  const name = classes('caps-label text-[var(--gray-11)]', className);
  if (level === undefined) {
    return (
      <Text as="span" {...(id ? { id } : {})} className={name}>
        {children}
      </Text>
    );
  }
  return (
    <Heading as={`h${level}`} size="1" {...(id ? { id } : {})} className={name}>
      {children}
    </Heading>
  );
};

export default Eyebrow;
