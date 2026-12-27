import React from 'react';
import { Badge, Box, Button, Card, Flex, Text } from '@radix-ui/themes';
import type { AgentRunSummary } from '@nuggets/shared';
import { useAgentRunsQuery } from '../../hooks/queries/conversations';
import { usePageInRange } from '../../hooks/usePageInRange';
import { useSeededState } from '../../hooks/useSeededState';
import { useUrlParams } from '../../hooks/useUrlParams';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage } from '../../utils/errors';
import EmptyState from '../EmptyState';
import { FilterChoice } from '../FilterBar';
import { PageStack } from '../PageContainer';
import PageLoader from '../PageLoader';
import SharedPagination from '../SharedPagination';
import StretchedLink from '../StretchedLink';
import { CARD_FLUSH, SMALL_TEXT, cx } from '../templateStyles';
import AgentRunView from './AgentRunView';
import DividedList from './DividedList';
import ListBesideOpen, { useOpenFirst, useSideBySide } from './ListBesideOpen';
import { dayHeading, messageMoment, plainText, runBy } from './chatDisplay';

const PAGE_SIZE = 25;
const SHOWS = [
  { value: 'all', label: 'All runs' },
  { value: 'questions', label: 'With open questions' },
] as const;

/** A run in the list; the whole row opens it. */
const RunRow: React.FC<{ run: AgentRunSummary; to: string; current: boolean }> = ({ run, to, current }) => (
  <Flex asChild direction="column" gap="1" px="4" py="3" position="relative" className={cx('hover:bg-[var(--surface-subtle)]', current && 'bg-[var(--accent-a2)]')}>
    <li>
      <Flex align="baseline" justify="between" gap="3">
        <StretchedLink
          to={to}
          {...(current ? { 'aria-current': 'true' as const } : {})}
          className="min-w-0 break-words font-bold text-[length:var(--font-size-2)] text-[var(--gray-12)] no-underline"
        >
          {run.title}
        </StretchedLink>
        <Text color="gray" className={cx(SMALL_TEXT, 'whitespace-nowrap')} title={messageMoment(run.created_at)}>
          {new Date(run.created_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
        </Text>
      </Flex>
      <Text as="p" size="2" className="line-clamp-2 [overflow-wrap:anywhere]">
        {plainText({ body: run.summary, mentions: [], links: [] })}
      </Text>
      <Flex align="center" gap="2" wrap="wrap">
        <Text color="gray" className={cx(SMALL_TEXT, 'break-words')}>
          {runBy(run.agent)}
        </Text>
        {run.open_questions > 0 && <Badge color="amber">{run.open_questions} still open</Badge>}
      </Flex>
    </li>
  </Flex>
);

/** The runs under the day each happened on, the latest first. */
function byDay(runs: readonly AgentRunSummary[]): { day: string; runs: AgentRunSummary[] }[] {
  const days: { day: string; runs: AgentRunSummary[] }[] = [];
  for (const run of runs) {
    const day = dayHeading(run.created_at);
    const last = days[days.length - 1];
    if (last?.day === day) last.runs.push(run);
    else days.push({ day, runs: [run] });
  }
  return days;
}

/** Agent Chat's Activity: what each agent did, run by run, a list beside the run that is open. */
const AgentRuns: React.FC = () => {
  const { params, set: setParams } = useUrlParams();
  const wide = useSideBySide();
  const show = params.get('runs') === 'questions' ? 'questions' : 'all';
  const openUuid = params.get('run');
  const [page, setPage] = useSeededState(() => 1, [show]);
  const list = useAgentRunsQuery({ open_questions: show === 'questions', page, limit: PAGE_SIZE }, { poll: true });
  const runs = list.data?.runs ?? EMPTY_LIST;
  const total = list.data?.total ?? 0;

  usePageInRange(page, list.data && !list.isPlaceholderData ? Math.ceil(total / PAGE_SIZE) : undefined, setPage);
  useOpenFirst('run', list.isPlaceholderData ? undefined : runs[0]?.uuid);
  const pathOf = (uuid: string) => {
    const next = new URLSearchParams(params);
    next.set('run', uuid);
    return `/agent-chat?${next.toString()}`;
  };

  const log = (
    <Card asChild size="1" className={cx(CARD_FLUSH, wide && 'h-full')}>
      <section aria-label="Agent runs">
        <Flex direction="column" className={cx(wide && 'h-full')}>
          <Box flexGrow="1" minHeight="0" className={cx(wide && 'overflow-y-auto')} {...(wide ? { tabIndex: 0, role: 'group', 'aria-label': 'List of runs' } : {})}>
            {list.isLoading ? (
              <PageLoader label="Loading runs…" />
            ) : list.error && !list.data ? (
              <EmptyState
                bare
                title="The runs didn’t load"
                description={apiErrorMessage(list.error, 'The server could not be reached.')}
                action={
                  <Button variant="soft" color="gray" onClick={() => void list.refetch()} loading={list.isRefetching}>
                    Try again
                  </Button>
                }
              />
            ) : runs.length === 0 ? (
              show === 'questions' ? (
                <EmptyState bare title="No open questions" description="Every question your agents raised in a run is closed." />
              ) : (
                <EmptyState bare title="No runs yet" description="When an agent finishes work here, what it did is logged in this list." />
              )
            ) : (
              byDay(runs).map(({ day, runs: ofDay }, index) => (
                <Box asChild key={day} className={cx(index > 0 && 'border-t border-[var(--hairline)]')}>
                  <section aria-label={day}>
                    <Text as="p" color="gray" className={cx(SMALL_TEXT, 'px-4 pt-3')}>
                      {day}
                    </Text>
                    <DividedList>
                      {ofDay.map((run) => (
                        <RunRow key={run.uuid} run={run} to={pathOf(run.uuid)} current={run.uuid === openUuid} />
                      ))}
                    </DividedList>
                  </section>
                </Box>
              ))
            )}
          </Box>
          {total > PAGE_SIZE && (
            <Box px="4" py="2" className="border-t border-[var(--hairline-soft)]">
              <SharedPagination variant="footer" currentPage={page} totalPages={Math.ceil(total / PAGE_SIZE)} totalItems={total} itemsPerPage={PAGE_SIZE} onPageChange={setPage} itemLabel="runs" />
            </Box>
          )}
        </Flex>
      </section>
    </Card>
  );
  const open = openUuid !== null && <AgentRunView key={openUuid} uuid={openUuid} fill={wide} onBack={wide ? undefined : () => setParams({ run: null })} />;

  return (
    <PageStack>
      {(wide || !open) && (
        // Another view shows another list, so what was open closes (and a wide screen opens that list's first).
        <FilterChoice label="Show" shape="square" value={show} onValueChange={(next) => setParams({ runs: next === 'all' ? null : next, run: null }, { replace: true })} options={SHOWS} />
      )}
      <ListBesideOpen list={log} open={open} empty={{ title: 'No run open', description: 'Choose one to see what was done in it.' }} />
    </PageStack>
  );
};

export default AgentRuns;
