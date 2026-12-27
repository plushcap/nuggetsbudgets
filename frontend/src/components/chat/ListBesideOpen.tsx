import React, { useEffect } from 'react';
import { Card, Grid } from '@radix-ui/themes';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useUrlParams } from '../../hooks/useUrlParams';
import EmptyState from '../EmptyState';
import { CARD_FLUSH, cx } from '../templateStyles';

/** From here a list and what is open in it stand side by side; below, one at a time. */
const SIDE_BY_SIDE = '(min-width: 1200px)';
export const useSideBySide = (): boolean => useMediaQuery(SIDE_BY_SIDE);

/**
 * Side by side, an empty half helps nobody: the list's first (`first`, once it is known) opens. It
 * goes in the address (`param`), so a list that changes under it doesn't change what is open.
 */
export function useOpenFirst(param: string, first: string | undefined): void {
  const { params, set } = useUrlParams();
  const wide = useSideBySide();
  const nothingOpen = params.get(param) === null;
  useEffect(() => {
    if (wide && nothingOpen && first !== undefined) set({ [param]: first }, { replace: true });
  }, [wide, nothingOpen, first, param, set]);
}

interface ListBesideOpenProps {
  list: React.ReactNode;
  /** What is open; false when nothing is. */
  open: React.ReactNode;
  empty: { title: string; description: string };
}

/** Agent Chat's two halves: a list beside what is open in it, each scrolling; on a narrow screen the one or the other. */
const ListBesideOpen: React.FC<ListBesideOpenProps> = ({ list, open, empty }) => {
  const wide = useSideBySide();
  if (!wide) return open || list;
  return (
    <Grid columns="minmax(0, 1fr) minmax(0, 480px)" gap="4" className="h-[max(460px,calc(100dvh-350px*var(--scaling)))]">
      {list}
      {open || (
        <Card size="1" className={cx(CARD_FLUSH, 'h-full')}>
          <EmptyState bare {...empty} />
        </Card>
      )}
    </Grid>
  );
};

export default ListBesideOpen;
