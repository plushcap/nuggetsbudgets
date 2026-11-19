import React, { useId } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Card, Flex, Heading, Link, Text } from '@radix-ui/themes';
import NavySurface from './NavySurface';
import { CapsLabel } from './Eyebrow';
import { TONE_ACCENT, classes, type StatusTone } from './displayTones';

export interface SectionCardProps {
  /** The section's name in small spaced capitals ("NEEDS ATTENTION"): the header of a summary card. */
  label?: React.ReactNode;
  /** Or its name as a title ("Cash and bank"): the header of a group of rows. One of `label` and `title`. */
  title?: React.ReactNode;
  /** After the title, muted: a count ("6 accounts"). */
  count?: React.ReactNode;
  /** A line under the label or title. */
  description?: React.ReactNode;
  /** Before the title, on its line: a person's avatar. */
  leading?: React.ReactNode;
  /** The header's right end: a total, a note, a control. */
  aside?: React.ReactNode;
  /** A link on the header's right: where the whole of it is ("/budgets"). */
  viewTo?: string;
  /** That link's words. Default "View"; an arrow follows them. */
  viewLabel?: string;
  /** The header on the subtle fill, with a full hairline under it: a card whose body is rows or a table. */
  headerTone?: 'plain' | 'subtle';
  /** No hairline between the header and the body: a small card whose label and figure belong together. */
  flush?: boolean;
  /**
   * Pad the body (20px). Off by default: a list's or a table's rows run edge to edge, with
   * their own padding, so nothing has to fight the card's.
   */
  padded?: boolean;
  /** A 3px rule along the card's top edge: red for something overspent, gold for a highlight. */
  accent?: StatusTone;
  /** `navy`: the card is a NavySurface with the gold rule under it (the Budget page's "Actual remaining"). */
  surface?: 'card' | 'navy';
  /** The heading's level. Default 2. */
  level?: 2 | 3 | 4;
  /** Under the body, past a hairline: a pager, a total. */
  footer?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}

/**
 * A card with a named header and a body: the unit the redesigned pages are built from. The
 * header is a label in small capitals, or a title for a group of rows, with an optional link or
 * figure on its right. The body has no padding unless `padded`, so lists and tables sit flush.
 *
 * It is a `<section>` named by its header, so a screen reader lists it as a region.
 */
const SectionCard: React.FC<SectionCardProps> = ({
  label,
  title,
  count,
  description,
  leading,
  aside,
  viewTo,
  viewLabel = 'View',
  headerTone = 'plain',
  flush = false,
  padded = false,
  accent,
  surface = 'card',
  level = 2,
  footer,
  children,
  className,
}) => {
  const headingId = useId();
  const hasHeader = label !== undefined || title !== undefined;
  const subtle = headerTone === 'subtle';

  const header = hasHeader && (
    <Flex
      align={title !== undefined ? 'baseline' : 'center'}
      justify="between"
      gap="3"
      wrap="wrap"
      px="20px"
      pt={subtle || title !== undefined ? '4' : '18px'}
      pb={flush ? '0' : subtle || title !== undefined ? '4' : '18px'}
      className={classes(
        subtle && 'bg-[var(--surface-subtle)]',
        !flush && (subtle ? 'border-b border-[var(--hairline)]' : 'border-b border-[var(--hairline-soft)]'),
      )}
      data-section-header=""
    >
      <Flex align="center" gap="3" minWidth="0">
      {leading}
      <Flex direction="column" gap="1" minWidth="0">
        {label !== undefined ? (
          <CapsLabel level={level} id={headingId}>
            {label}
          </CapsLabel>
        ) : (
          <Heading as={`h${level}`} size="3" weight="bold" id={headingId}>
            {title}
            {count !== undefined && count !== null && (
              <Text size="2" weight="regular" color="gray">
                {' · '}
                {count}
              </Text>
            )}
          </Heading>
        )}
        {description && (
          <Text as="p" color="gray" className="note-text">
            {description}
          </Text>
        )}
      </Flex>
      </Flex>
      {(aside || viewTo) && (
        <Flex align="center" gap="3" wrap="wrap">
          {aside}
          {viewTo && (
            <Link asChild size="2" weight="medium" underline="none">
              <RouterLink to={viewTo}>
                {viewLabel} <span aria-hidden="true">→</span>
              </RouterLink>
            </Link>
          )}
        </Flex>
      )}
    </Flex>
  );

  const body = (
    <>
      {header}
      {padded ? (
        <Box px="20px" pt={hasHeader && flush ? '10px' : '20px'} pb="20px">
          {children}
        </Box>
      ) : (
        children
      )}
      {footer && (
        <Box px="20px" py="3" className="border-t border-[var(--hairline-soft)]">
          {footer}
        </Box>
      )}
    </>
  );
  const named = hasHeader ? { 'aria-labelledby': headingId } : {};

  if (surface === 'navy') {
    return (
      <NavySurface
        asChild
        className={classes('overflow-hidden rounded-[var(--radius-3)] border-b-[3px] border-[var(--accent-9)]', className)}
        data-surface="navy"
      >
        <section {...named}>{body}</section>
      </NavySurface>
    );
  }
  return (
    <Card asChild size="1" className={classes('[--card-padding:0px]', className)} data-surface="card">
      <section {...named}>
        {accent && <Box position="absolute" top="0" left="0" right="0" height="3px" className={TONE_ACCENT[accent]} data-accent={accent} />}
        {body}
      </section>
    </Card>
  );
};

export default SectionCard;
