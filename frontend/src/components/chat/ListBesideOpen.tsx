import React, { useEffect } from 'react';
import { Box, Button, Card, Flex, Grid } from '@radix-ui/themes';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { usePageInRange } from '../../hooks/usePageInRange';
import { useUrlParams } from '../../hooks/useUrlParams';
import { apiErrorMessage } from '../../utils/errors';
import EmptyState from '../EmptyState';
import { HeaderBackButton } from '../PageHeader';
import PageLoader from '../PageLoader';
import SharedPagination from '../SharedPagination';
import { useParamTab } from '../TabNav';
import { CARD_FLUSH, cx } from '../templateStyles';
import { CHAT_TABS, type ChatTab } from './chatDisplay';

/** From here a list and what is open in it stand side by side; below, one at a time. */
const SIDE_BY_SIDE = '(min-width: 1200px)';
export const useSideBySide = (): boolean => useMediaQuery(SIDE_BY_SIDE);

/**
 * Side by side, an empty half helps nobody: the list's first (`first`, once it is known) opens. It
 * goes in the address (`param`), so a list that changes under it doesn't change what is open. Only
 * while `tab` is current: a tab being left renders once more with the next one's address.
 */
export function useOpenFirst(tab: ChatTab, param: string, first: string | undefined): void {
  const { params, set } = useUrlParams();
  const wide = useSideBySide();
  const [current] = useParamTab(CHAT_TABS);
  const nothingOpen = current === tab && params.get(param) === null;
  useEffect(() => {
    if (wide && nothingOpen && first !== undefined) set({ [param]: first }, { replace: true });
  }, [wide, nothingOpen, first, param, set]);
}

/** The address of `uuid` open under `param`, with the list as it is. */
export function useOpenPath(param: string): (uuid: string) => string {
  const { params } = useUrlParams();
  return (uuid) => {
    const next = new URLSearchParams(params);
    next.set(param, uuid);
    return `/agent-chat?${next.toString()}`;
  };
}

/** What these panes read of a React Query answer. */
interface Loaded {
  data: object | undefined;
  error: Error | null;
  isLoading: boolean;
  isRefetching: boolean;
  isPlaceholderData: boolean;
  refetch: () => Promise<unknown>;
}

const LoadFailed: React.FC<{ title: string; query: Loaded }> = ({ title, query }) => (
  <EmptyState
    bare
    title={title}
    description={apiErrorMessage(query.error, 'The server could not be reached.')}
    action={
      <Button variant="soft" color="gray" onClick={() => void query.refetch()} loading={query.isRefetching}>
        Try again
      </Button>
    }
  />
);

interface ListPaneProps {
  /** What it lists, in small letters: "conversations". */
  items: string;
  label: string;
  query: Loaded;
  total: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  /** Said in place of the rows; null when there are some. */
  empty: { title: string; description: string } | null;
  /** Under the list, always in view beside what is open. */
  footer?: React.ReactNode;
  children: React.ReactNode;
}

/** The list half: its rows, or why there are none, and its pages. */
export const ListPane: React.FC<ListPaneProps> = ({ items, label, query, total, page, pageSize, onPageChange, empty, footer, children }) => {
  const wide = useSideBySide();
  const pages = Math.ceil(total / pageSize);
  usePageInRange(page, query.data && !query.isPlaceholderData ? pages : undefined, onPageChange);
  return (
    <Card asChild size="1" className={cx(CARD_FLUSH, wide && 'h-full')}>
      <section aria-label={label}>
        <Flex direction="column" className={cx(wide && 'h-full')}>
          <Box flexGrow="1" minHeight="0" className={cx(wide && 'overflow-y-auto')} {...(wide ? { tabIndex: 0, role: 'group', 'aria-label': `List of ${items}` } : {})}>
            {query.isLoading ? <PageLoader label={`Loading ${items}…`} /> : !query.data ? <LoadFailed title={`The ${items} didn’t load`} query={query} /> : empty ? <EmptyState bare {...empty} /> : children}
          </Box>
          {pages > 1 && (
            <Box px="4" py="2" className="border-t border-[var(--hairline-soft)]">
              <SharedPagination variant="footer" currentPage={page} totalPages={pages} totalItems={total} itemsPerPage={pageSize} onPageChange={onPageChange} itemLabel={items} />
            </Box>
          )}
          {footer && (
            <Box px="4" py="3" className="border-t border-[var(--hairline-soft)]">
              {footer}
            </Box>
          )}
        </Flex>
      </section>
    </Card>
  );
};

/** The open half's frame. */
export const OpenPane: React.FC<{ label: string; fill: boolean; children: React.ReactNode }> = ({ label, fill, children }) => (
  <Card asChild size="1" className={cx(CARD_FLUSH, fill && 'h-full')}>
    <section aria-label={label}>{children}</section>
  </Card>
);

/** In the open half while `what` ("conversation") loads, and when it didn't. */
export const OpenPaneLoading: React.FC<{ what: string; query: Loaded; back: React.ReactNode }> = ({ what, query, back }) => (
  <Box p="4">
    {back}
    {query.error ? <LoadFailed title={`The ${what} didn’t load`} query={query} /> : <PageLoader label={`Loading the ${what}…`} minHeight="12rem" />}
  </Box>
);

export const BackToList: React.FC<{ items: string; onBack: (() => void) | undefined }> = ({ items, onBack }) =>
  onBack ? <HeaderBackButton onClick={onBack} label={`Back to all ${items}`} /> : null;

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
