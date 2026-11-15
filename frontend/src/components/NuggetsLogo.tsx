import React from 'react';
import { Flex } from '@radix-ui/themes';
import markUrl from '../assets/nuggets-mark.svg';

interface NuggetsLogoProps {
  /** The mark's width and height in px; the wordmark's type scales with it. */
  size?: number;
  className?: string;
  /** Show "NUGGETS / FAMILY FINANCE" beside the mark. */
  wordmark?: boolean;
  /** With the wordmark: leave out the "FAMILY FINANCE" line (a narrow phone bar). */
  hideTagline?: boolean;
}

/**
 * The Nuggets mark: the faceted gold hexagon (assets/nuggets-mark.svg, the same artwork in
 * every theme), and optionally the wordmark beside it. The wordmark is theme text: "NUGGETS" in
 * the surface's text colour (white on navy, ink on paper) and "FAMILY FINANCE" in gold.
 *
 * The mark is decorative (an empty alt): beside the wordmark the words name it, and alone it
 * sits by a heading that does.
 */
const NuggetsLogo: React.FC<NuggetsLogoProps> = ({ size = 80, className = '', wordmark = false, hideTagline = false }) => {
  const mark = (
    <img
      src={markUrl}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={wordmark ? 'shrink-0 select-none' : `select-none ${className}`.trim()}
    />
  );
  if (!wordmark) return mark;
  return (
    <Flex display="inline-flex" align="center" className={className} style={{ gap: size * 0.4 }}>
      {mark}
      <Flex direction="column" style={{ gap: size * 0.07 }}>
        <span
          className="font-bold tracking-[0.2em] text-[var(--gray-12)]"
          style={{ fontSize: Math.max(12, size * 0.53), lineHeight: 1.15 }}
        >
          NUGGETS
        </span>
        {!hideTagline && (
          <span
            className="font-medium tracking-[0.16em] whitespace-nowrap text-[var(--gold-label)]"
            style={{ fontSize: Math.max(10, size * 0.37), lineHeight: 1.15 }}
          >
            FAMILY FINANCE
          </span>
        )}
      </Flex>
    </Flex>
  );
};

export default NuggetsLogo;
