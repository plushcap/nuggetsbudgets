import React, { useId } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Box, Button, Card, Flex, Grid, Heading, Link as TextLink, Text } from '@radix-ui/themes';
import { BUDGET_ITEM_STATUSES, BUDGET_ITEM_STATUS_LABELS, type BudgetItemStatus, budgetItemStatus } from '@nuggets/shared';
import { type Goal } from '../services/api';
import { useGoalsQuery } from '../hooks/queries/goals';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import ProgressBar from '../components/ProgressBar';
import { CapsLabel, eyebrowText } from '../components/Eyebrow';
import { FilterChoice } from '../components/FilterBar';
import { Money } from '../components/LedgerMoneyFormat';
import { TONE_TEXT, type TextTone } from '../components/displayTones';
import { CARD_FLUSH, CARD_PAD_X, SMALL_TEXT, cx, scaled } from '../components/templateStyles';
import { centsToAmount, toCents } from '../utils/currency';
import { calendarDaysBetween, formatCalendarDate, todayLocal } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';

/** The filter's choices: all, or a goal's status (the server's values). */
type StatusFilter = BudgetItemStatus | 'all';

const STATUS_FILTERS: readonly { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  ...BUDGET_ITEM_STATUSES.map((status) => ({ value: status, label: BUDGET_ITEM_STATUS_LABELS[status] })),
];

/** The view the page opens on, and the one its plain address means. */
const DEFAULT_FILTER: StatusFilter = budgetItemStatus.enum.active;

/** The query parameter that names the view (`/goals?status=paused`), so a view can be linked to. */
const FILTER_PARAM = 'status';

/** The cards' narrowest width: as many to a row as fit, one on a phone. */
const MIN_CARD_WIDTH = scaled(280);

/** The photo's height with the gold rule under it (the rule is its bottom border), and the stripes that stand in for a photo. */
const PHOTO_HEIGHT = scaled(132);
const PHOTO_RULE = 'border-b-[3px] border-[var(--accent-9)]';
const NO_PHOTO_STRIPES = 'bg-[repeating-linear-gradient(135deg,var(--gray-3)_0_8px,var(--gray-4)_8px_16px)]';

/** The caps over a card's Saved and Target: the design's closer spacing, on the figure's own line height. */
const FIGURE_LABEL = 'tracking-[0.1em]! leading-[calc(20px*var(--scaling))]!';

/** A date this close (in days) is drawn as due soon. */
const DUE_SOON_DAYS = 30;

/**
 * A goal's share of its target, 0 to 100. null for a goal with no target (one made as a budget
 * item): it has no share. What is saved can be below zero (an overspent envelope): that is no
 * share, and the Saved figure says by how much.
 */
const goalProgress = (goal: Goal): number | null => {
  if (goal.target_amount == null) return null;
  if (goal.target_amount <= 0) return 0;
  return Math.min(Math.max(((goal.current_progress || 0) / goal.target_amount) * 100, 0), 100);
};

// target_date is a calendar day: show it and count to it as one, not as a UTC instant.
const formatDate = (day: string): string => formatCalendarDate(day, 'en-US', { year: 'numeric', month: 'short', day: 'numeric' });

/** Calendar days from today to the target: 0 on the day itself, negative once past; null with no (or an unreadable) date. */
const daysUntil = (targetDate: string | null): number | null => {
  if (targetDate == null) return null;
  const days = calendarDaysBetween(todayLocal(), targetDate);
  return Number.isNaN(days) ? null : days;
};

/**
 * Where a goal stands against its date, in words: saved in full, past its date, or how long is
 * left (amber once the date is within a month, as the page has always marked it). Nothing for a
 * goal with no date that isn't funded, nor a date's count for a goal that is completed or
 * archived: its status (on its photo) says where it stands, and it isn't late.
 */
const goalPace = (goal: Goal, progress: number | null, days: number | null): { text: string; tone: TextTone } | null => {
  if (progress != null && progress >= 100) return { text: 'Funded', tone: 'green' };
  if (goal.status === budgetItemStatus.enum.completed || goal.status === budgetItemStatus.enum.archived) return null;
  if (days == null) return null;
  if (days < 0) return { text: 'Overdue', tone: 'red' };
  if (days === 0) return { text: 'Due today', tone: 'amber' };
  return { text: `${days.toLocaleString('en-US')} ${days === 1 ? 'day' : 'days'} left`, tone: days <= DUE_SOON_DAYS ? 'amber' : 'ink' };
};

/** The planned monthly contributions of a set of goals, added in cents. */
const monthlyTotal = (goals: readonly Goal[]): number =>
  centsToAmount(goals.reduce((cents, goal) => cents + toCents(goal.estimated_monthly_contribution ?? 0), 0));

const GoalCard: React.FC<{ goal: Goal }> = ({ goal }) => {
  const nameId = useId();
  const progress = goalProgress(goal);
  const days = daysUntil(goal.target_date);
  const pace = goalPace(goal, progress, days);
  const monthly = goal.estimated_monthly_contribution;

  return (
    <Card asChild className={CARD_FLUSH}>
      <article aria-labelledby={nameId}>
        <Flex direction="column" height="100%">
          <Box
            position="relative"
            height={PHOTO_HEIGHT}
            flexShrink="0"
            overflow="hidden"
            className={cx(PHOTO_RULE, goal.image_path ? 'bg-[var(--gray-3)]' : NO_PHOTO_STRIPES)}
          >
            {goal.image_path ? (
              <Box asChild width="100%" height="100%">
                <img src={goal.image_path} alt="" className="object-cover" />
              </Box>
            ) : (
              <Flex align="center" justify="center" height="100%">
                <TextLink asChild color="gray" underline="hover" className={SMALL_TEXT}>
                  <Link to={`/goals/${goal.uuid}/edit`} aria-label={`Add a photo to ${goal.name}`}>
                    Add a photo
                  </Link>
                </TextLink>
              </Flex>
            )}
            {goal.status !== budgetItemStatus.enum.active && (
              <Box position="absolute" top="3" left="3">
                <Badge variant="solid">{BUDGET_ITEM_STATUS_LABELS[goal.status]}</Badge>
              </Box>
            )}
          </Box>

          <Flex direction="column" gap="14px" flexGrow="1" px={CARD_PAD_X} py={CARD_PAD_X}>
            <Flex direction="column" gap="1">
              <Flex justify="between" align="baseline" gap="2">
                <Heading as="h2" id={nameId} className="figure-3 min-w-0 break-words">
                  {goal.name}
                </Heading>
                {progress == null ? (
                  <Text color="gray" weight="medium" className={cx(SMALL_TEXT, 'whitespace-nowrap')}>
                    No target
                  </Text>
                ) : (
                  <Text className="figure-2">{progress.toFixed(1)}%</Text>
                )}
              </Flex>
              {goal.description && (
                <Text as="p" color="gray" className={cx(SMALL_TEXT, 'line-clamp-2')}>
                  {goal.description}
                </Text>
              )}
            </Flex>

            <ProgressBar size="3" tone="gold" value={progress ?? 0} over={false} label={`${goal.name}: saved of target`} />

            <Flex justify="between" gap="2">
              <Flex direction="column">
                <CapsLabel className={FIGURE_LABEL}>Saved</CapsLabel>
                <Text size="2" weight="bold">
                  <Money amount={goal.current_progress || 0} />
                </Text>
              </Flex>
              <Flex direction="column" align="end">
                <CapsLabel className={FIGURE_LABEL}>Target</CapsLabel>
                <Text size="2" weight="bold">
                  {goal.target_amount == null ? 'None' : <Money amount={goal.target_amount} />}
                </Text>
              </Flex>
            </Flex>

            <Flex justify="between" gap="2" pt="3" className="border-t border-[var(--hairline-soft)]">
              <Text color="gray" className={SMALL_TEXT}>
                {goal.target_date == null ? 'No target date' : `By ${formatDate(goal.target_date)}`}
              </Text>
              {pace && (
                <Text weight="medium" className={cx(SMALL_TEXT, 'whitespace-nowrap', TONE_TEXT[pace.tone])}>
                  {pace.text}
                </Text>
              )}
            </Flex>

            {monthly != null && monthly > 0 && (
              <Text color="gray" className={SMALL_TEXT}>
                <Money amount={monthly} /> per month
              </Text>
            )}

            <Grid columns="2" gap="2" mt="auto">
              <Button asChild size="3" variant="soft" color="gray">
                <Link to={`/goals/${goal.uuid}/view`} aria-label={`Details of ${goal.name}`}>
                  Details
                </Link>
              </Button>
              <Button asChild size="3" variant="soft" color="gray">
                <Link to={`/goals/${goal.uuid}/edit`} aria-label={`Edit ${goal.name}`}>
                  Edit
                </Link>
              </Button>
            </Grid>
          </Flex>
        </Flex>
      </article>
    </Card>
  );
};

const GoalsPage: React.FC = () => {
  const [params, setParams] = useSearchParams();
  const { data, isLoading, isError, error, refetch, isFetching } = useGoalsQuery();
  const allGoals: readonly Goal[] = data?.goals ?? EMPTY_LIST;

  const named = params.get(FILTER_PARAM);
  const statusFilter = STATUS_FILTERS.find((option) => option.value === named)?.value ?? DEFAULT_FILTER;
  const setStatusFilter = (next: StatusFilter) => {
    setParams(
      (previous) => {
        const updated = new URLSearchParams(previous);
        if (next === DEFAULT_FILTER) updated.delete(FILTER_PARAM);
        else updated.set(FILTER_PARAM, next);
        return updated;
      },
      { replace: true },
    );
  };

  if (isLoading) {
    return (
      <PageContainer>
        <PageLoader label="Loading goals…" />
      </PageContainer>
    );
  }

  if (isError && !data) {
    return (
      <LoadError
        title="Couldn't load your goals"
        message="The server didn't answer, or failed to. Try again in a moment."
        error={error}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }

  // Filter by status on the client: the list is one answer, every status in it.
  const goals = statusFilter === 'all' ? allGoals : allGoals.filter((goal) => goal.status === statusFilter);
  const activeGoals = allGoals.filter((goal) => goal.status === budgetItemStatus.enum.active);
  const plannedMonthly = monthlyTotal(activeGoals);
  const addGoal = (
    <Button asChild size="3">
      <Link to="/goals/add">Add goal</Link>
    </Button>
  );

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Planning', allGoals.length > 0 && `${activeGoals.length} active`)}
        title="Financial goals"
        subtitle={
          plannedMonthly > 0 ? (
            <>
              <Money amount={plannedMonthly} /> planned each month across active goals.
            </>
          ) : (
            'What the household is saving for, and how far along each goal is.'
          )
        }
        actions={addGoal}
      />
      <PageStack roomy>
        {/* With no goals at all there is nothing to filter, and the header's "Add goal" is the view's one primary button. */}
        {allGoals.length > 0 && (
          <FilterChoice label="Show goals" shape="square" value={statusFilter} onValueChange={setStatusFilter} options={STATUS_FILTERS} />
        )}
        {goals.length === 0 ? (
          allGoals.length === 0 ? (
            <EmptyState
              title="No goals yet"
              description="A goal is a target amount and a date. Link accounts or envelopes to it, and Nuggets tracks what is saved."
              action={
                <Button asChild variant="soft" color="gray">
                  <Link to="/goals/add">Create your first goal</Link>
                </Button>
              }
            />
          ) : (
            <EmptyState
              title="No goals in this view"
              description="Goals with another status are under the other filters."
              action={
                <Button variant="soft" color="gray" onClick={() => setStatusFilter('all')}>
                  Show all goals
                </Button>
              }
            />
          )
        ) : (
          <Grid columns={`repeat(auto-fill, minmax(min(100%, ${MIN_CARD_WIDTH}), 1fr))`} gap={scaled(20)}>
            {goals.map((goal) => (
              <GoalCard key={goal.uuid} goal={goal} />
            ))}
          </Grid>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default GoalsPage;
