import React from 'react';
import { Flex, Grid } from '@radix-ui/themes';
import { BLOCK_GAP, ROOMY_GAP } from './templateStyles';

interface DetailLayoutProps {
  /** The side panel: facts, a small form, related actions. A column of cards, 260 to 340px wide. */
  side: React.ReactNode;
  /** On a phone the main column comes first; set this for a page whose side panel is its summary. */
  sideFirstOnPhone?: boolean;
  /** 24px between the columns and the main column's blocks, as the design's bespoke screens have; 20px without. */
  roomy?: boolean;
  /** The main column: the chart, the table, the form. */
  children: React.ReactNode;
}

/**
 * A main column with a side panel: the entity and record detail pages, the rules managers, the
 * budget item editors. Two columns from the `md` breakpoint, one stacked column under it. The
 * columns start at the top (a short side panel doesn't stretch).
 */
const DetailLayout: React.FC<DetailLayoutProps> = ({ side, sideFirstOnPhone = false, roomy = false, children }) => (
  <Grid columns={{ initial: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) minmax(260px, 340px)' }} gap={roomy ? ROOMY_GAP : BLOCK_GAP} align="start">
    <Flex direction="column" gap={roomy ? ROOMY_GAP : BLOCK_GAP} minWidth="0">
      {children}
    </Flex>
    <Flex asChild direction="column" gap="4" minWidth="0" {...(sideFirstOnPhone ? { className: 'order-first md:order-none' } : {})}>
      <aside>{side}</aside>
    </Flex>
  </Grid>
);

export default DetailLayout;
