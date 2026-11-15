import React from 'react';
import { Box } from '@radix-ui/themes';
import { BAR_FILL, classes, type BarTone } from './displayTones';

/** How thick the bar is: 3px (a budget row), 4px (a goal in a list), 6px (a card's bar), 10px (a report's). */
export type ProgressBarSize = '1' | '2' | '3' | '4';

const HEIGHT: Record<ProgressBarSize, string> = { '1': '3px', '2': '4px', '3': '6px', '4': '10px' };
const RADIUS: Record<ProgressBarSize, string> = {
  '1': 'rounded-[2px]',
  '2': 'rounded-[2px]',
  '3': 'rounded-[3px]',
  '4': 'rounded-[2px]',
};

export interface ProgressBarProps {
  /** How far along, out of `max`. Not a number (NaN, a figure that didn't load) draws an empty bar. */
  value: number;
  /** What `value` is out of. Default 100, so `value` is a percentage. Zero or less draws an empty bar. */
  max?: number;
  /** The fill: `ink` (navy on paper, white on navy; the default), `gold` for goals and envelopes, or a status colour. */
  tone?: BarTone;
  /**
   * Over the limit: the bar fills and turns red, whatever `tone` is. Default: `value` is more
   * than `max`. Pass `false` for a bar that may run past its end without it being bad (a goal
   * saved past its target).
   */
  over?: boolean;
  size?: ProgressBarSize;
  /** The bar's width: all the room it has (the default), or a fixed one beside a row's figures ("180px"). */
  width?: string;
  /** What the bar measures, for a screen reader ("Groceries: spent of planned"). */
  label?: string;
  /** How a screen reader says the value ("$412.60 of $650.00"); the percentage without it. */
  valueText?: string;
  className?: string;
}

/** `value` of `max` as a percentage from 0 to 100; 0 when either isn't a usable number. */
export const progressPercent = (value: number, max = 100): number => {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return 0;
  return Math.max(0, Math.min(100, (value / max) * 100));
};

/**
 * The thin bar under a budget row, a goal or an account's share: a soft track with a fill in
 * ink or gold, or in red once it is over. On paper and on navy alike (display.css sets the
 * colours per surface).
 */
const ProgressBar: React.FC<ProgressBarProps> = ({ value, max = 100, tone = 'ink', over, size = '1', width = '100%', label, valueText, className }) => {
  const isOver = over ?? (Number.isFinite(value) && Number.isFinite(max) && max > 0 && value > max);
  const percent = isOver ? 100 : progressPercent(value, max);
  const rounded = Math.round(percent);
  return (
    <Box
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={rounded}
      aria-valuetext={valueText ?? (isOver ? 'Over' : `${rounded}%`)}
      {...(label ? { 'aria-label': label } : {})}
      data-over={isOver ? 'true' : undefined}
      width={width}
      height={HEIGHT[size]}
      overflow="hidden"
      flexShrink="0"
      className={classes('bg-[var(--bar-track)]', RADIUS[size], className)}
    >
      <Box height="100%" className={BAR_FILL[isOver ? 'red' : tone]} style={{ width: `${percent}%` }} />
    </Box>
  );
};

export default ProgressBar;
