import React, { forwardRef, useId } from 'react';
import { Box } from '@radix-ui/themes';
import type { NetWorthPoint } from './dashboardFigures';

/** The drawing's own units: the SVG stretches to the chart's box, its line kept 2px wide. */
const VIEW_WIDTH = 1000;
const VIEW_HEIGHT = 100;
/** Room above the highest day and below the lowest, as a share of the height: the line and its dots stay whole. */
const PAD = 0.12;

/** A day's place in the chart: fractions of its width and height, from the left and the top. */
export interface TrendPlace {
  x: number;
  y: number;
}

/**
 * Where each day sits: the days evenly across, the lowest near the bottom and the highest near
 * the top. The scale is the days' own range, not zero: the chart shows how net worth moved, and
 * has no axis to read an amount from. A flat line sits in the middle.
 */
export function trendPlaces(points: readonly NetWorthPoint[]): TrendPlace[] {
  const values = points.map((point) => point.netWorth);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low;
  const last = points.length - 1;
  return points.map((point, at) => ({
    x: last > 0 ? at / last : 1,
    y: span > 0 ? PAD + (1 - 2 * PAD) * ((high - point.netWorth) / span) : 0.5,
  }));
}

/**
 * The day under the pointer, by its index among `count` days drawn across `box`; null when the
 * pointer is off the chart (a few pixels' grace around it).
 */
export function dayUnderPointer(clientX: number, clientY: number, box: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width'>, count: number): number | null {
  const grace = 8;
  const over = clientX >= box.left - grace && clientX <= box.right + grace && clientY >= box.top - grace && clientY <= box.bottom + grace;
  if (!over || box.width <= 0 || count < 1) return null;
  const across = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
  return Math.round(across * (count - 1));
}

const percent = (fraction: number) => `${(fraction * 100).toFixed(3)}%`;

/** A dot on the line, centred on its day. */
const Dot: React.FC<{ place: TrendPlace }> = ({ place }) => (
  <span
    aria-hidden="true"
    className="absolute size-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--accent-9)]"
    style={{ left: percent(place.x), top: percent(place.y) }}
  />
);

interface NetWorthTrendProps {
  /** The days, oldest first; two or more. */
  points: readonly NetWorthPoint[];
  /** The day under the pointer, by its index in `points`; null when there is none. */
  active: number | null;
  /** What the chart shows, said in words for a screen reader. */
  label: string;
}

/**
 * Home's net worth chart: a line of each day's net worth over a soft fill, in the band's gold,
 * with a dashed line at the first day's level (the last day above it is a gain) and a dot on
 * today's. No axes: the note under it says how far it moved, and the day under the pointer is
 * read out there too. It takes no pointer itself: a click goes through to the cell's link, and the
 * pointer's place comes from the cell.
 */
const NetWorthTrend = forwardRef<HTMLDivElement, NetWorthTrendProps>(function NetWorthTrend({ points, active, label }, ref) {
  // useId's colons and guillemets aren't safe in url(#…).
  const fill = `nw-fill-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const places = trendPlaces(points);
  const first = places[0];
  const today = places[places.length - 1];
  const hovered = active === null ? undefined : places[active];
  const line = places.map((place, at) => `${at === 0 ? 'M' : 'L'}${(place.x * VIEW_WIDTH).toFixed(1)} ${(place.y * VIEW_HEIGHT).toFixed(2)}`).join(' ');

  return (
    // The pointer passes through to the cell's link, so a click or a tap on the chart follows it.
    <Box
      as="span"
      ref={ref}
      role="img"
      aria-label={label}
      display="block"
      position="relative"
      width="100%"
      height="calc(52px * var(--scaling))"
      className="pointer-events-none"
    >
      <svg viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`} preserveAspectRatio="none" aria-hidden="true" className="absolute inset-0 h-full w-full overflow-visible">
        <defs>
          <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" className="[stop-color:var(--accent-9)] [stop-opacity:0.3]" />
            <stop offset="1" className="[stop-color:var(--accent-9)] [stop-opacity:0]" />
          </linearGradient>
        </defs>
        <path d={`${line} L${VIEW_WIDTH} ${VIEW_HEIGHT} L0 ${VIEW_HEIGHT} Z`} fill={`url(#${fill})`} />
        <path
          d={line}
          fill="none"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
          className="stroke-[color:var(--accent-9)]"
        />
      </svg>
      {first && (
        <span aria-hidden="true" className="absolute inset-x-0 border-t border-dashed border-[var(--gray-a7)]" style={{ top: percent(first.y) }} />
      )}
      {hovered && (
        <>
          <span aria-hidden="true" className="absolute inset-y-0 w-px -translate-x-1/2 bg-[var(--gray-a9)]" style={{ left: percent(hovered.x) }} />
          {hovered !== today && <Dot place={hovered} />}
        </>
      )}
      {today && <Dot place={today} />}
    </Box>
  );
});

export default NetWorthTrend;
