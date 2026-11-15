import React, { useId } from 'react';
import { Badge, Box, Card, Flex, Grid, Heading, Text } from '@radix-ui/themes';
import type { LinkProps } from 'react-router-dom';
import ProgressBar from './ProgressBar';
import StretchedLink, { ABOVE_STRETCHED_LINK, LINKED_CARD_HOVER } from './StretchedLink';
import { SMALL_TEXT, cx, scaled } from './templateStyles';

/** The 3px line along a card's top: the hairline's colour, gold for something featured, red for a page that deletes. */
export type CardEdge = 'plain' | 'gold' | 'danger';

const EDGE: Record<CardEdge, string> = {
  plain: 'bg-[var(--hairline)]',
  gold: 'bg-[var(--accent-9)]',
  danger: 'bg-[var(--red-10)]',
};

interface LinkCardProps {
  /** The card's name: its link's text. */
  title: string;
  /** Where the card leads. Without it the card is a plain tile. */
  to?: LinkProps['to'];
  /** Router state for the link (where Back should return to). */
  state?: LinkProps['state'];
  /** One line under the title, in muted text. */
  description?: React.ReactNode;
  /** A short status at the top right, in a gold pill ("2 active", "No rules"). */
  badge?: React.ReactNode;
  /** A logo or picture before the title (a merchant's, an institution's). */
  media?: React.ReactNode;
  /** The card's figure, kept at its foot in large bold type. */
  metric?: React.ReactNode;
  /** A thin gold bar at the foot, 0 to 100. */
  progress?: number;
  edge?: CardEdge;
  /** Controls at the foot (a menu button). They sit above the card's link and keep their own clicks. */
  actions?: React.ReactNode;
  /** Anything else, between the description and the figure. */
  children?: React.ReactNode;
}

/**
 * A card that is a link: a hub's menu entry, a merchant in a card list. Its title is a
 * `StretchedLink`, so a click anywhere on the card follows it and the keyboard reaches it as one
 * link; the outline turns ink under the pointer.
 */
const LinkCard: React.FC<LinkCardProps> = ({ title, to, state, description, badge, media, metric, progress, edge = 'plain', actions, children }) => {
  const descriptionId = useId();
  const described = description ? { 'aria-describedby': descriptionId } : {};
  return (
    <Card
      className={cx(
        '[--card-padding:calc(18px*var(--scaling))] min-h-[calc(110px*var(--scaling))]',
        to !== undefined && LINKED_CARD_HOVER,
      )}
    >
      <Box position="absolute" top="0" left="0" right="0" height="3px" className={EDGE[edge]} aria-hidden="true" />
      <Flex direction="column" gap="2" height="100%">
        <Flex justify="between" align="start" gap="2">
          <Flex align="center" gap="3" minWidth="0">
            {media}
            <Heading as="h3" size="3" weight="bold" className="text-[length:calc(15px*var(--scaling))]">
              {to === undefined ? (
                title
              ) : (
                <StretchedLink to={to} {...(state === undefined ? {} : { state })} {...described}>
                  {title}
                </StretchedLink>
              )}
            </Heading>
          </Flex>
          {badge && (
            <Badge color="gold" highContrast className="font-bold tracking-[0.04em] whitespace-nowrap">
              {badge}
            </Badge>
          )}
        </Flex>
        {description && (
          <Text as="p" id={descriptionId} color="gray" className={SMALL_TEXT}>
            {description}
          </Text>
        )}
        {children}
        {(metric !== undefined || progress !== undefined || actions) && (
          <Flex direction="column" gap="2" mt="auto">
            {(metric !== undefined || actions) && (
              <Flex justify="between" align="end" gap="2">
                <Text size="4" weight="bold">
                  {metric}
                </Text>
                {actions && <Flex gap="1" className={ABOVE_STRETCHED_LINK}>{actions}</Flex>}
              </Flex>
            )}
            {progress !== undefined && (
              <ProgressBar size="3" tone="gold" value={progress} over={false} label={`${title} progress`} />
            )}
          </Flex>
        )}
      </Flex>
    </Card>
  );
};

export default LinkCard;

/** How many cards a row holds on a wide screen; each count has the narrowest a card may get. */
const MIN_CARD_WIDTH = { 2: 340, 3: 260, 4: 220 } as const;

interface LinkCardGridProps {
  /** A caps label over the group ("This ledger"); it names the group. */
  title?: string;
  /** Cards to a row on a wide screen: 2 (340px at least), 3 (260px) or 4 (220px). Narrower screens fit fewer. */
  columns?: keyof typeof MIN_CARD_WIDTH;
  children: React.ReactNode;
}

/**
 * A group of `LinkCard`s: as many to a row as fit at the group's card width, each row's cards
 * the same height, one to a row on a phone. With a `title` it is a named section: a hub's group
 * ("You", "This ledger", "Deployment").
 */
export const LinkCardGrid: React.FC<LinkCardGridProps> = ({ title, columns = 3, children }) => {
  const titleId = useId();
  const grid = (
    <Grid columns={`repeat(auto-fill, minmax(min(100%, ${scaled(MIN_CARD_WIDTH[columns])}), 1fr))`} gap={scaled(14)}>
      {children}
    </Grid>
  );
  if (!title) return grid;
  return (
    <Flex asChild direction="column" gap="3">
      <section aria-labelledby={titleId}>
        <Heading as="h2" id={titleId} color="gray" className="caps-label">
          {title}
        </Heading>
        {grid}
      </section>
    </Flex>
  );
};
