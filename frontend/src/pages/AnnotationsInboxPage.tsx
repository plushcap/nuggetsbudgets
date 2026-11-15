import React from 'react';
import { Link } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import { Button, DropdownMenu, Flex, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { ANNOTATION_STATUS_LABELS, annotationAuthorKind, annotationStatus, transactionReviewStatus, type AnnotationStatus } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import SectionCard from '../components/SectionCard';
import EmptyState from '../components/EmptyState';
import ConfirmationDialog from '../components/ConfirmationDialog';
import { eyebrowText } from '../components/Eyebrow';
import { FilterChip, FilterChoice } from '../components/FilterBar';
import { useParamTab } from '../components/TabNav';
import { pillProps } from '../components/templateStyles';
import ActivityThreadCard from '../components/activity/ActivityThreadCard';
import { HIGH_CONFIDENCE, threadConfidence } from '../components/activity/threadDisplay';
import { useConfirmation } from '../hooks/useConfirmation';
import {
  useAnnotationCountsQuery,
  useAnnotationThreadsQuery,
  useManuallyResolveAnnotationsMutation,
  type ManualResolveInput,
} from '../hooks/queries/annotations';
import { annotationKeys } from '../hooks/queries/keys';
import { getAnnotationThreads, type AnnotationThread } from '../services/api/annotations';
import { apiErrorMessage } from '../utils/errors';
import { EMPTY_LIST } from '../utils/emptyList';

/** The most threads one request answers (the server's cap). */
const THREAD_LIMIT = 200;

/**
 * The page's tabs, each a set of thread statuses: a thread is waiting while it is open; it is
 * done once someone answered it (resolving it by hand answers it), the agent or a member
 * resolved it, or it was acknowledged; or it was dismissed.
 */
/** The one status with a tab of its own: the tab is named for it. */
const DISMISSED = 'dismissed' satisfies AnnotationStatus;
const TABS = [
  { value: 'waiting', label: 'Waiting' },
  { value: 'done', label: 'Done' },
  { value: DISMISSED, label: ANNOTATION_STATUS_LABELS[DISMISSED] },
  { value: 'all', label: 'All' },
] as const;
type Tab = (typeof TABS)[number]['value'];

const DONE_STATUSES = ['answered', 'resolved', 'acknowledged'] as const satisfies readonly AnnotationStatus[];
type DoneView = 'any' | (typeof DONE_STATUSES)[number];

/** The ways a thread is done, to look at one alone. */
const DONE_VIEWS: readonly { value: DoneView; label: string }[] = [
  { value: 'any', label: 'All done' },
  ...DONE_STATUSES.map((status) => ({ value: status, label: ANNOTATION_STATUS_LABELS[status] })),
];

/** The statuses a tab shows; null is every one. */
const statusesOf = (tab: Tab, doneView: DoneView = 'any'): readonly AnnotationStatus[] | null => {
  if (tab === 'waiting') return ['open'];
  if (tab === 'dismissed') return ['dismissed'];
  if (tab === 'done') return doneView === 'any' ? DONE_STATUSES : [doneView];
  return null;
};

/** What a tab's threads are called in the list's footer; every thread together needs no word. */
const TAB_WORDS: Record<Tab, string> = { waiting: ' waiting', done: ' done', dismissed: ' dismissed', all: '' };

/** What an empty tab says. */
const EMPTY: Record<Tab, { title: string; description: string }> = {
  waiting: { title: 'Nothing is waiting', description: 'Your agent’s questions, flags and reasoning show up here as it works.' },
  done: { title: 'Nothing here', description: 'Nothing has been answered, resolved or acknowledged yet.' },
  dismissed: { title: 'Nothing here', description: 'Nothing has been dismissed.' },
  all: { title: 'No activity yet', description: 'Your agent’s questions, flags and reasoning show up here as it works.' },
};

const newestFirst = (a: AnnotationThread, b: AnnotationThread): number =>
  a.created_at === b.created_at ? b.uuid.localeCompare(a.uuid) : b.created_at.localeCompare(a.created_at);

const activities = (count: number): string => `${count} ${count === 1 ? 'activity' : 'activities'}`;

export const AnnotationsInboxPage: React.FC = () => {
  const [tab, setTab] = useParamTab(TABS);
  const [doneView, setDoneView] = useParamTab(DONE_VIEWS, 'show');
  const [notifyOnly, setNotifyOnly] = React.useState(false);
  const { confirmAsync, dialogProps } = useConfirmation();
  const { data: counts } = useAnnotationCountsQuery();
  const resolveMutation = useManuallyResolveAnnotationsMutation();

  // One request answers the newest threads of every status. While that is all of them (the
  // usual case), the tabs and their counts are read from it; a ledger with more asks for the
  // tab's statuses on their own, and only the waiting count (the server's) is known.
  const allQuery = useAnnotationThreadsQuery({ notify: notifyOnly, limit: THREAD_LIMIT });
  const allThreads: AnnotationThread[] = allQuery.data?.threads ?? EMPTY_LIST;
  const complete = allQuery.data !== undefined && allThreads.length < THREAD_LIMIT;
  const wanted = statusesOf(tab, doneView);
  const statusQueries = useQueries({
    queries: (wanted ?? []).map((status) => {
      const params = { status, notify: notifyOnly, limit: THREAD_LIMIT };
      return {
        queryKey: annotationKeys.threads(params),
        queryFn: () => getAnnotationThreads(params),
        enabled: allQuery.data !== undefined && !complete,
      };
    }),
  });

  const ofStatuses = (statuses: readonly AnnotationStatus[] | null): AnnotationThread[] =>
    statuses === null ? allThreads : allThreads.filter((thread) => (statuses as readonly string[]).includes(thread.status));
  const threads =
    wanted === null || complete
      ? ofStatuses(wanted)
      : statusQueries.flatMap((query) => query.data?.threads ?? []).sort(newestFirst);
  const isLoading = allQuery.isLoading || (!complete && statusQueries.some((query) => query.isLoading));
  const failure = allQuery.error ?? statusQueries.find((query) => query.error)?.error ?? null;
  const retry = () => {
    void allQuery.refetch();
    statusQueries.forEach((query) => void query.refetch());
  };

  /** How many threads a set of statuses holds, when the page knows. */
  const countOf = (statuses: readonly AnnotationStatus[] | null): number | undefined => {
    if (complete) return ofStatuses(statuses).length;
    if (statuses?.length === 1 && statuses[0] === annotationStatus.enum.open) return notifyOnly ? counts?.notify : counts?.open;
    return undefined;
  };
  const waitingCount = counts?.open ?? (complete && !notifyOnly ? ofStatuses(['open']).length : undefined);
  const tabCount = countOf(wanted);

  // The bulk actions act on open threads, so they are offered while some are loaded: the two
  // scopes are the server's (every open thread in the ledger, not only those shown); the
  // high-confidence one resolves the threads shown, one by one.
  const loaded = new Map<string, AnnotationThread>();
  for (const thread of [...allThreads, ...threads]) loaded.set(thread.uuid, thread);
  const openLoaded = [...loaded.values()].filter((thread) => thread.status === annotationStatus.enum.open);
  const reviewedOpen = openLoaded.filter((thread) => thread.subject_review_status === transactionReviewStatus.enum.reviewed);
  const confidentOpen = openLoaded.filter(
    (thread) => thread.author_kind === annotationAuthorKind.enum.agent && (threadConfidence(thread.meta) ?? 0) >= HIGH_CONFIDENCE,
  );

  const runResolve = async (input: ManualResolveInput) => {
    try {
      const { resolved } = await resolveMutation.mutateAsync(input);
      toast.success(resolved === 0 ? 'Nothing open to resolve' : `Resolved ${activities(resolved)}`);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to resolve activity'));
    }
  };

  const handleResolveOne = (thread: AnnotationThread) => {
    void runResolve({ uuid: thread.uuid });
  };

  const handleResolveAll = async () => {
    const confirmed = await confirmAsync({
      title: 'Resolve all open activities',
      message:
        'Every open activity will get a reply recording that you resolved it manually, and will be marked answered. This applies to all open activities, not just the ones shown.',
      confirmText: 'Resolve all',
      variant: 'warning',
    });
    if (confirmed) await runResolve({ scope: 'all' });
  };

  const handleResolveReviewed = async () => {
    const confirmed = await confirmAsync({
      title: 'Resolve activities on reviewed transactions',
      message:
        'Open activities whose transaction is already marked reviewed will get a reply recording that you resolved them manually, and will be marked answered.',
      confirmText: 'Resolve reviewed',
      variant: 'warning',
    });
    if (confirmed) await runResolve({ scope: 'reviewed' });
  };

  const handleResolveConfident = async () => {
    const targets = confidentOpen;
    const confirmed = await confirmAsync({
      title: 'Resolve high-confidence activities',
      message: `The ${activities(targets.length)} shown where the agent was at least ${Math.round(HIGH_CONFIDENCE * 100)}% sure will each get a reply recording that you resolved it manually, and will be marked answered.`,
      confirmText: 'Resolve high-confidence',
      variant: 'warning',
    });
    if (!confirmed) return;
    // The threads shown, named in one request: one settled meanwhile is left as it is.
    await runResolve({ uuids: targets.map((thread) => thread.uuid) });
  };

  const footer =
    tabCount !== undefined && tabCount >= threads.length
      ? `Showing ${threads.length} of ${tabCount}${TAB_WORDS[tab]}`
      : `Showing the newest ${threads.length}${TAB_WORDS[tab]}`;

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Overview', waitingCount !== undefined && `${waitingCount} waiting`)}
        title="Agent activity"
        subtitle="What your Nuggets agent filed, asked and flagged, and why. Reply, resolve or dismiss each one."
        actions={
          <>
            <Button size="3" variant="soft" color="gray" asChild>
              <Link to="/settings/mcp">Agent settings</Link>
            </Button>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                <Button size="3" disabled={resolveMutation.isPending}>
                  Resolve in bulk
                  <DropdownMenu.TriggerIcon />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                {confidentOpen.length > 0 && (
                  <DropdownMenu.Item onSelect={() => void handleResolveConfident()}>
                    Resolve high-confidence ({confidentOpen.length})
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item disabled={reviewedOpen.length === 0} onSelect={() => void handleResolveReviewed()}>
                  Resolve on reviewed transactions
                </DropdownMenu.Item>
                <DropdownMenu.Item disabled={openLoaded.length === 0} onSelect={() => void handleResolveAll()}>
                  Resolve all open
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          </>
        }
      />

      <PageStack roomy>
        <Flex direction="column" gap="3">
          <Flex align="center" justify="between" gap="3" wrap="wrap">
            <Flex role="group" aria-label="Status" align="center" gap="1" wrap="wrap">
              {TABS.map((option) => {
                const chosen = option.value === tab;
                const count = countOf(statusesOf(option.value));
                return (
                  <Button
                    key={option.value}
                    type="button"
                    {...pillProps(chosen)}
                    radius="small"
                    // The design's 13px tab: at 14px the four, counted, don't fit a phone's one row.
                    className="note-text"
                    aria-pressed={chosen}
                    onClick={() => setTab(option.value)}
                  >
                    {option.label}
                    {count !== undefined && (
                      <Text as="span" weight="regular" className="opacity-75">
                        {count}
                      </Text>
                    )}
                  </Button>
                );
              })}
            </Flex>
            <FilterChip pressed={notifyOnly} onPressedChange={setNotifyOnly}>
              Needs attention only
            </FilterChip>
          </Flex>
          {tab === 'done' && <FilterChoice label="Done" value={doneView} onValueChange={setDoneView} options={DONE_VIEWS} />}
        </Flex>

        <SectionCard
          {...(!isLoading && !failure && threads.length > 0
            ? {
                footer: (
                  <Text as="div" color="gray" className="note-text">
                    {footer}
                  </Text>
                ),
              }
            : {})}
        >
          {isLoading ? (
            <PageLoader label="Loading activity…" />
          ) : failure ? (
            <EmptyState
              bare
              title="Activity didn’t load"
              description={apiErrorMessage(failure, 'The server could not be reached. Nothing was changed.')}
              action={
                <Button variant="soft" color="gray" onClick={retry}>
                  Try again
                </Button>
              }
            />
          ) : threads.length === 0 ? (
            <EmptyState
              bare
              title={EMPTY[tab].title}
              description={notifyOnly ? 'Nothing in this view needs attention.' : EMPTY[tab].description}
            />
          ) : (
            threads.map((thread) => (
              <ActivityThreadCard key={thread.uuid} thread={thread} onResolve={handleResolveOne} resolving={resolveMutation.isPending} />
            ))
          )}
        </SectionCard>
      </PageStack>

      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default AnnotationsInboxPage;
