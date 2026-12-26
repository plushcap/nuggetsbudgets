import React from 'react';
import { Badge } from '@radix-ui/themes';
import type { StockVest } from '@nuggets/shared';

const LOOK = {
  upcoming: { color: 'gray', words: 'Not yours yet' },
  vested: { color: 'green', words: 'Vested' },
  forfeited: { color: 'red', words: 'Forfeited' },
} as const;

/** Whether a vest's shares are the household's: vested, still to come, or lost when the job ended. */
const VestStatusBadge: React.FC<{ status: StockVest['status'] }> = ({ status }) => (
  <Badge color={LOOK[status].color} variant="soft">
    {LOOK[status].words}
  </Badge>
);

export default VestStatusBadge;
