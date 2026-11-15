import React from 'react';
import { Flex, Text } from '@radix-ui/themes';
import NavySurface from './NavySurface';
import { classes } from './displayTones';

/**
 * Up to two capitals for a name: the first letters of its first two words ("Everyday Checking" is
 * EC), or a single word's first two ("Harbor" is HA). Words are split on spaces and punctuation;
 * a name with no letters or digits gives "?".
 */
export function monogram(name: string): string {
  const words = name
    .normalize('NFKD')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const [first, second] = words;
  if (!first) return '?';
  const letters = second ? `${[...first][0] ?? ''}${[...second][0] ?? ''}` : [...first].slice(0, 2).join('');
  return letters.toUpperCase();
}

export interface MonogramTileProps {
  /** What the tile stands for (an institution, an account): its monogram is drawn. */
  name: string;
  /** The letters to draw instead of the name's own monogram. */
  letters?: string;
  /** The tile's side: `2` 36px (the default, a list row), `1` 28px, `3` 44px. */
  size?: '1' | '2' | '3';
  className?: string;
}

const SIDE = { '1': '28px', '2': '36px', '3': '44px' } as const;

/**
 * The small navy tile with gold letters before an account's or an institution's name. It is
 * decoration: the name is written beside it, so it is hidden from a screen reader.
 */
const MonogramTile: React.FC<MonogramTileProps> = ({ name, letters, size = '2', className }) => (
  <NavySurface asChild className={classes('rounded-[var(--radius-3)]', className)} aria-hidden="true">
    <Flex as="span" display="inline-flex" align="center" justify="center" flexShrink="0" width={SIDE[size]} height={SIDE[size]}>
      <Text size="1" weight="bold" className="tracking-[0.04em] text-[var(--accent-11)]">
        {letters ?? monogram(name)}
      </Text>
    </Flex>
  </NavySurface>
);

export default MonogramTile;
