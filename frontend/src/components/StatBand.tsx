import React, { createContext, useContext, useId } from 'react';
import { Link } from 'react-router-dom';
import { Box, Card, Flex, Text } from '@radix-ui/themes';
import NavySurface from './NavySurface';
import { TONE_TEXT, classes, type TextTone } from './displayTones';

/** Where a band's figures sit: the navy band, or a strip of cells on a card. */
type StatSurface = 'navy' | 'card';

const SurfaceContext = createContext<StatSurface | null>(null);

export interface StatProps {
  /** What the figure is ("Net worth"); shown in small spaced capitals. */
  label: React.ReactNode;
  /** The figure, already formatted (`<Money>`, a count, "Over by $12.00"). */
  value: React.ReactNode;
  /** A line under the figure: what it counts, since when. */
  note?: React.ReactNode;
  /** The figure's colour. Default: the surface's ink (white on navy). */
  tone?: TextTone;
  /** The note's colour. Default: muted. */
  noteTone?: TextTone;
  /** The label in gold instead of muted: the figure the band is there to make (the plan check; net worth on a card strip's navy cell). */
  labelTone?: 'gray' | 'gold' | 'green' | 'amber';
  /** The band's lead figure: larger, and twice as wide. One per band, first. */
  lead?: boolean;
  /** On a card strip: this cell is navy from edge to edge (Accounts' net worth). Ignored on the navy band. */
  emphasis?: boolean;
  /** Where the figure leads: its label becomes a link over the whole cell. */
  to?: string;
  /** More under the note: a small bar, a link. */
  children?: React.ReactNode;
  /**
   * The pointer over the cell, for a chart in it that reads out the day under the pointer (Home's
   * net worth). The chart lets the pointer through to the cell's link, so it hears it from here.
   */
  onPointerMove?: React.PointerEventHandler<HTMLDivElement>;
  onPointerLeave?: React.PointerEventHandler<HTMLDivElement>;
  className?: string;
}

/**
 * One figure of a StatBand: a label in small capitals, the figure, and a note. It draws itself
 * for the band it is in, so the same `<Stat>` works on navy and on a card.
 */
export const Stat: React.FC<StatProps> = ({
  label,
  value,
  note,
  tone = 'ink',
  noteTone = 'gray',
  labelTone = 'gray',
  lead = false,
  emphasis = false,
  to,
  children,
  onPointerMove,
  onPointerLeave,
  className,
}) => {
  const surface = useContext(SurfaceContext);
  const id = useId();
  const navyCell = surface === 'card' && emphasis;
  const labelClass = classes(
    'caps-label',
    labelTone === 'gold' || navyCell ? 'text-[var(--gold-label)]' : labelTone === 'green' ? TONE_TEXT.green : labelTone === 'amber' ? TONE_TEXT.amber : TONE_TEXT.gray,
  );
  const body = (
    <>
      {to ? (
        <Text asChild className={labelClass}>
          <Link to={to} className="stat-link" aria-describedby={note ? `${id}-value ${id}-note` : `${id}-value`}>
            {label}
          </Link>
        </Text>
      ) : (
        <Text as="span" className={labelClass}>
          {label}
        </Text>
      )}
      <Text as="span" id={`${id}-value`} className={classes('stat-value', lead && surface !== 'card' ? 'figure-lead' : 'figure-1', TONE_TEXT[tone])}>
        {value}
      </Text>
      {note !== undefined && note !== null && note !== false && (
        <Text as="span" id={`${id}-note`} className={classes('note-text', TONE_TEXT[noteTone])}>
          {note}
        </Text>
      )}
      {children}
    </>
  );
  const cell = classes('stat', lead && 'stat-lead', className);
  const pointer = { ...(onPointerMove ? { onPointerMove } : {}), ...(onPointerLeave ? { onPointerLeave } : {}) };
  if (navyCell) {
    return (
      <NavySurface asChild className={cell}>
        <Flex direction="column" gap="6px" data-emphasis="true" {...pointer}>
          {body}
        </Flex>
      </NavySurface>
    );
  }
  return (
    <Flex direction="column" gap="6px" className={cell} {...pointer}>
      {body}
    </Flex>
  );
};

export interface StatBandProps {
  /** `<Stat>`s: two to five. */
  children: React.ReactNode;
  /**
   * `navy` (the default): the navy band with the gold rule under it, a page's summary.
   * `card`: a strip of equal cells on a white card (Accounts' assets, liabilities and net worth;
   * Bills' expected, paid and still to pay).
   */
  surface?: StatSurface;
  /**
   * On the navy band: below this width of the band its lead figure takes the first row whole and
   * the others share the next. `narrow` is 896px (a lead and two figures), `wide` 1008px (a lead
   * and four). Left out, the figures wrap as they fit.
   */
  leadAlone?: 'narrow' | 'wide';
  /** Under the figures, across the band, past a hairline: the AllocationBar on Home. */
  footer?: React.ReactNode;
  /** What the band sums up, for a screen reader ("November at a glance"). */
  label?: string;
  className?: string;
}

/**
 * A page's summary: two to five figures in a row, which wraps where the band is too narrow for
 * them (a figure keeps its amount whole). On navy it is
 * the band under the page header, with a gold rule along its bottom edge; on a card it is the
 * strip of cells Accounts and Bills open with.
 */
const StatBand: React.FC<StatBandProps> = ({ children, surface = 'navy', leadAlone, footer, label, className }) => {
  const named = label ? { role: 'group', 'aria-label': label } : {};
  if (surface === 'card') {
    return (
      <Card size="1" className={classes('[--card-padding:0px]', className)} {...named} data-surface="card">
        <SurfaceContext.Provider value="card">
          <Box className="stat-strip">{children}</Box>
          {footer && (
            <Box px="24px" py="5">
              {footer}
            </Box>
          )}
        </SurfaceContext.Provider>
      </Card>
    );
  }
  return (
    <NavySurface
      className={classes('rounded-[var(--radius-3)] border-b-[3px] border-[var(--accent-9)]', className)}
      {...named}
      data-surface="navy"
    >
      <SurfaceContext.Provider value="navy">
        <Flex direction="column" gap="5" p={{ initial: '5', sm: '28px' }}>
          <Box className="stat-band-clip">
            <Box className="stat-band-row" {...(leadAlone ? { 'data-lead-alone': leadAlone } : {})}>
              {children}
            </Box>
          </Box>
          {footer && (
            <Box pt="5" className="border-t border-[var(--hairline)]">
              {footer}
            </Box>
          )}
        </Flex>
      </SurfaceContext.Provider>
    </NavySurface>
  );
};

export default StatBand;
