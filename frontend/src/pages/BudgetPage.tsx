import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Box, Button, Card, Flex, Grid } from '@radix-ui/themes';
import type { BudgetPeriod, BudgetPeriodItem } from '../services/api';
import {
  useAccountsQuery,
  useBudgetPeriodsQuery,
  useBudgetPeriodItemsQuery,
  useBudgetItemsQuery,
  useCloseOutStatusQuery,
  useEnvelopeBalanceQuery,
} from '../hooks/queries';
import { withEnvelopeBalances } from '../utils/envelopeBalance';
import { periodLabel, useBudgetPeriodSelection } from '../hooks/useBudgetPeriodSelection';
import RetireBudgetItemDialog, { type RetiringItem } from '../components/budget/RetireBudgetItemDialog';
import BudgetTransferModal from '../components/BudgetTransferModal';
import BudgetItemActivityModal from '../components/BudgetItemActivityModal';
import CreatePeriodDialog, { missingNextMonth } from '../components/budget/CreatePeriodDialog';
import BudgetTransferPopover from '../components/budget/BudgetTransferPopover';
import ArchivedBudgetItemsCard from '../components/budget/ArchivedBudgetItemsCard';
import ClosedPeriodNotice from '../components/closeout/ClosedPeriodNotice';
import { isPeriodClosed } from '../utils/budgetPeriods';
import BudgetMobileList from '../components/budget/BudgetMobileList';
import BudgetDesktopList from '../components/budget/BudgetDesktopList';
import { PHONE_LIST_ONLY, WIDE_LIST_ONLY, WIDE_LIST_TRACKS } from '../components/budget/BudgetItemParts';
import { BudgetActualCard, BudgetPlanCard, EnvelopeComparisonCard } from '../components/budget/BudgetSummaryCards';
import { budgetGroups } from '../components/budget/budgetGroups';
import { useBudgetCollapse, useFilteredBudgetCollapse } from '../components/budget/useBudgetCollapse';
import BudgetFilterRows from '../components/budget/BudgetFilterRows';
import { useBudgetItemFilter } from '../components/budget/useBudgetItemFilter';
import { useFilteredBudgetItems } from '../components/budget/useFilteredBudgetItems';
import { budgetFilterKey } from '../components/budget/budgetFilterState';
import { useInlineBudgetEdit } from '../components/budget/useInlineBudgetEdit';
import { type BudgetRowActions } from '../components/budget/budgetRowActions';
import { EMPTY_LIST } from '../utils/emptyList';
import EmptyState from '../components/EmptyState';
import { eyebrowText } from '../components/Eyebrow';
import LoadError from '../components/LoadError';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import { monthName } from '../utils/dateUtils';
import { CARD_FLUSH, ROOMY_GAP, cx } from '../components/templateStyles';
import {
  BUDGET_FILTER_KINDS,
  MAX_BUDGET_ITEMS_PER_DELETE,
  NO_BUDGET_ITEM_FILTER,
  budgetExpenseType,
  budgetFilterKindOf,
  budgetItemStatus,
  computeAllSubtotals,
  deriveBudgetSections,
  matchesBudgetSearch,
  plural,
} from '@nuggets/shared';
import Notice from '../components/Notice';
import { deletePageHref } from '../components/budget/deletion/deletionParts';

const SUBTITLE = 'Planned against actual for every income source and expense.';

/**
 * The page's two columns: the list, and the side panel beside it once the page has the room for
 * the wide list (620px) next to a 280px panel, which a 1280px screen under the shell's sidebar
 * has; the panel is the design's 340px from 1040px (a 1440px screen). Under that the panel
 * follows the list. By the page's own width, a container query, so the shell's chrome doesn't
 * have to be known here.
 */
const TWO_COLUMNS = 'grid-cols-[minmax(0,1fr)] @min-[924px]:grid-cols-[minmax(0,1fr)_280px] @min-[1040px]:grid-cols-[minmax(0,1fr)_340px]';

/**
 * Beside the list, on a screen tall enough for its three cards, the side panel stays in view as
 * the list scrolls under the shell's header (its totals follow a budget as it is typed, wherever
 * in the list that is). Should it grow past the screen (many envelope accounts), it scrolls by
 * itself rather than hide its last card.
 */
const SIDE_PANEL = cx(
  '[@media(min-height:780px)]:@min-[924px]:sticky [@media(min-height:780px)]:@min-[924px]:top-[88px]',
  '[@media(min-height:780px)]:@min-[924px]:max-h-[calc(100vh-112px)] [@media(min-height:780px)]:@min-[924px]:overflow-y-auto',
);

/**
 * The Budget page: one period's items, by section, with the inline budget edits, the period's
 * totals and the envelope comparison. Its pieces are in components/budget; this
 * module loads the data and wires them together.
 */
const BudgetPage: React.FC = () => {
  const navigate = useNavigate();

  const budgetPeriodsQuery = useBudgetPeriodsQuery();
  const budgetPeriods = budgetPeriodsQuery.data ?? EMPTY_LIST;
  const { data: accounts = EMPTY_LIST } = useAccountsQuery();
  const { data: allBudgetItems = EMPTY_LIST } = useBudgetItemsQuery();
  const archivedItems = useMemo(
    () => allBudgetItems.filter((item) => item.status === budgetItemStatus.enum.archived).sort((a, b) => a.name.localeCompare(b.name)),
    [allBudgetItems],
  );
  const [showArchived, setShowArchived] = useState(false);
  const [retiring, setRetiring] = useState<RetiringItem | null>(null);
  // The item a dialog is for stays set while it closes, so its content doesn't blank first.
  const [transfer, setTransfer] = useState<{ open: boolean; itemId?: number }>({ open: false });
  const [activity, setActivity] = useState<{ open: boolean; itemId?: number }>({ open: false });
  // Choosing items to delete together: their uuids, in the order they were ticked. Kept across
  // a step to another period (the items are the ledger's, not the period's).
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const toggleSelected = (uuid: string) =>
    setSelected((current) => (current.includes(uuid) ? current.filter((one) => one !== uuid) : [...current, uuid]));
  const stopSelecting = () => {
    setSelecting(false);
    setSelected([]);
  };
  // The ones ticked that are still the ledger's items: one deleted or merged meanwhile (or the
  // last ledger's, after a switch) drops out.
  const chosen = useMemo(() => selected.filter((uuid) => allBudgetItems.some((item) => item.uuid === uuid)), [selected, allBudgetItems]);

  // The one selected period: the header's stepper shows and changes it.
  const { currentPeriod, selectPeriod } = useBudgetPeriodSelection(budgetPeriods);
  const edit = useInlineBudgetEdit();

  // The period's items (refetched on a period change, and after a mutation's invalidation).
  const budgetPeriodItemsQuery = useBudgetPeriodItemsQuery(currentPeriod?.uuid);
  // The envelope accounts' money through the period, as Close-Out reconciles it: their balance
  // today made a past period's comparison disagree by everything since.
  const envelopeBalanceQuery = useEnvelopeBalanceQuery(currentPeriod?.uuid);
  const periodAccounts = useMemo(
    () => withEnvelopeBalances(accounts, envelopeBalanceQuery.data?.data),
    [accounts, envelopeBalanceQuery.data],
  );
  // A closed month's comparison is the one saved at its close, as its Close-out shows it (the
  // closed-period notice asks for the same status).
  const closedStatusQuery = useCloseOutStatusQuery(currentPeriod?.closed_at ? currentPeriod.uuid : undefined);
  const savedEnvelope = closedStatusQuery.data?.closed ? closedStatusQuery.data.statement?.envelope ?? null : null;
  const budgetPeriodItems = useMemo<BudgetPeriodItem[]>(
    () => (budgetPeriodItemsQuery.data?.success && Array.isArray(budgetPeriodItemsQuery.data.data) ? budgetPeriodItemsQuery.data.data : []),
    [budgetPeriodItemsQuery.data],
  );
  const loading = budgetPeriodsQuery.isLoading || budgetPeriodItemsQuery.isLoading;

  // The list's filters (in the address), and the items they leave: a row a change here took out
  // of them stays, marked, until other filters are chosen. While filtered, the groups fold on
  // their own, all open whenever the filters change, so a match isn't hidden in a folded group.
  const { filter, setFilter, setSearch, addressParams } = useBudgetItemFilter();
  const { shown, stale, filtering } = useFilteredBudgetItems(budgetPeriodItems, filter, currentPeriod?.uuid);
  const savedCollapse = useBudgetCollapse();
  const filteredCollapse = useFilteredBudgetCollapse(budgetFilterKey(filter));
  const collapse = filtering ? filteredCollapse : savedCollapse;

  // The sections (filtered, grouped, sorted) change only with the items; their totals also
  // follow the edits not saved yet, so they update the moment a budget is typed. The whole
  // period's are the side panel's, whatever the list shows; the groups total what they show.
  const allSections = useMemo(() => deriveBudgetSections(budgetPeriodItems), [budgetPeriodItems]);
  const allSubtotals = useMemo(() => computeAllSubtotals(allSections, edit.pending), [allSections, edit.pending]);
  const sections = useMemo(() => (filtering ? deriveBudgetSections(shown) : allSections), [filtering, shown, allSections]);
  const subtotals = useMemo(() => (filtering ? computeAllSubtotals(sections, edit.pending) : allSubtotals), [filtering, sections, edit.pending, allSubtotals]);
  // One set of groups for both lists. (A savings goal isn't in the budget: no group lists one.)
  const groups = budgetGroups(sections, subtotals, collapse, filtering ? allSections : undefined);
  // The items the page lists (an income source or an expense), all and shown, and the kinds they are.
  const listedCount = allSections.income.length + allSections.expenseItems.length;
  const shownListed = useMemo(() => [...sections.income, ...sections.expenseItems], [sections]);
  const kinds = useMemo(() => BUDGET_FILTER_KINDS.filter((kind) => budgetPeriodItems.some((item) => budgetFilterKindOf(item) === kind)), [budgetPeriodItems]);
  // The search finds archived items too, by name and category.
  const shownArchived = useMemo(
    () => archivedItems.filter((item) => matchesBudgetSearch([item.name, item.category_name], filter.search)),
    [archivedItems, filter.search],
  );
  // Ticked items the filters hide: still in the delete, and the notice says how many. One is in
  // view in a row of the list, or in the Archived card on show; else the filters hide it when
  // they leave out its row (an archived item has one where it has activity), or leave it out of
  // the card on show. An archived one with no row, the card hidden, isn't the filters'.
  const chosenHidden = useMemo(() => {
    if (!filtering) return 0;
    const listed = new Set(allSections.income.concat(allSections.expenseItems).map((item) => item.budget_item_uuid));
    const shownRows = new Set(shownListed.map((item) => item.budget_item_uuid));
    const archived = new Set(archivedItems.map((item) => item.uuid));
    const shownArchivedUuids = new Set(shownArchived.map((item) => item.uuid));
    return chosen.filter((uuid) => {
      if (shownRows.has(uuid) || (showArchived && shownArchivedUuids.has(uuid))) return false;
      return listed.has(uuid) || (showArchived && archived.has(uuid));
    }).length;
  }, [filtering, allSections, shownListed, archivedItems, shownArchived, showArchived, chosen]);

  // Shows the first period `match` picks, once the list is refetched (a mutation's
  // invalidation doesn't wait for it).
  const showPeriod = async (match: (period: BudgetPeriod) => boolean) => {
    const { data: updatedPeriods = [] } = await budgetPeriodsQuery.refetch();
    const period = updatedPeriods.find(match);
    if (period) selectPeriod(period);
  };

  const refreshItems = () => void budgetPeriodItemsQuery.refetch();

  // Edit and add pages come back to this view of the budget, its filters (a search still being typed) included.
  const returnTo = () => encodeURIComponent(`/budgets?${addressParams().toString()}`);
  const retire = (uuid: string, name: string, expenseType: string | null | undefined) =>
    setRetiring({ uuid, name, income: expenseType === budgetExpenseType.enum.Income });

  // A closed period's plan is read-only (the server refuses a change): the rows show figures,
  // without the inline edit, Move money or Archive, and the page says who closed it.
  const closed = isPeriodClosed(currentPeriod);

  const actions: BudgetRowActions = {
    readOnly: closed,
    edit,
    view: (item) => navigate(`/budget-items/${item.budget_item_uuid}/view`),
    editItem: (item) => navigate(`/budget-items/${item.budget_item_uuid}/edit?returnTo=${returnTo()}`),
    retire: (item) => retire(item.budget_item_uuid, item.budget_item_name, item.expense_type),
    transfer: (item) => setTransfer({ open: true, itemId: item.id }),
    // The wide row's button opens the form in a popover on itself; the phone's row menu, with
    // no button to anchor one to, opens the dialog (`transfer`).
    transferPopover: (item, trigger) =>
      currentPeriod && (
        <BudgetTransferPopover item={item} budgetPeriodItems={budgetPeriodItems} periodUuid={currentPeriod.uuid} onSuccess={refreshItems}>
          {trigger}
        </BudgetTransferPopover>
      ),
    activity: (item) => setActivity({ open: true, itemId: item.id }),
    select: selecting
      ? { isSelected: (item) => selected.includes(item.budget_item_uuid), toggle: (item) => toggleSelected(item.budget_item_uuid) }
      : undefined,
    noLongerMatches: filtering ? (item) => stale.has(item.id) : undefined,
  };

  const createPeriodDialog = (trigger: React.ReactElement, month?: { year: number; month: number }) => (
    <CreatePeriodDialog trigger={trigger} budgetPeriods={budgetPeriods} showPeriod={showPeriod} month={month} />
  );

  if (loading && budgetPeriods.length === 0) {
    return (
      <PageContainer>
        <PageLoader label="Loading budget…" />
      </PageContainer>
    );
  }

  if (budgetPeriodsQuery.isError && budgetPeriods.length === 0) {
    return (
      <LoadError
        title="Couldn't load the budget"
        message="The budget periods didn't load. Try again in a moment."
        error={budgetPeriodsQuery.error}
        onRetry={() => void budgetPeriodsQuery.refetch()}
        retrying={budgetPeriodsQuery.isFetching}
      />
    );
  }

  if (!currentPeriod) {
    return (
      <PageContainer>
        <PageHeader eyebrow="Planning" title="Budget plan" subtitle={SUBTITLE} />
        <EmptyState
          title="No budget periods yet"
          description="A period is one month of your budget. Create the first to start planning."
          action={createPeriodDialog(<Button size="3">Create budget period</Button>)}
        />
      </PageContainer>
    );
  }

  if (budgetPeriodItemsQuery.isError && budgetPeriodItems.length === 0) {
    return (
      <LoadError
        title="Couldn't load the budget"
        message="This period's budget items didn't load. Try again in a moment."
        error={budgetPeriodItemsQuery.error}
        onRetry={() => void budgetPeriodItemsQuery.refetch()}
        retrying={budgetPeriodItemsQuery.isFetching}
      />
    );
  }

  const hasItems = budgetPeriodItems.length > 0;
  const activityItem = budgetPeriodItems.find((item) => item.id === activity.itemId);
  // The month after the one shown, while the ledger has no period for it: the header offers to create it.
  const nextMonth = missingNextMonth(budgetPeriods, currentPeriod);
  const addItemHref = `/budget-items/add?returnTo=${returnTo()}`;

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Planning', periodLabel(currentPeriod))}
        title="Budget plan"
        subtitle={SUBTITLE}
        actions={
          <>
            <Button size="3" variant="soft" color="gray" aria-pressed={selecting} onClick={() => (selecting ? stopSelecting() : setSelecting(true))}>
              {selecting ? 'Stop selecting' : 'Select to delete'}
            </Button>
            {archivedItems.length > 0 && (
              <Button size="3" variant="soft" color="gray" aria-pressed={showArchived} onClick={() => setShowArchived((shown) => !shown)}>
                {showArchived ? 'Hide archived' : `Archived (${archivedItems.length})`}
              </Button>
            )}
            {/* Only where the stepper can't go: named for the month the dialog opens on; any other can be chosen in it. */}
            {nextMonth && createPeriodDialog(<Button size="3" variant="soft" color="gray">{`Create ${monthName(nextMonth.month)} period`}</Button>, nextMonth)}
            {!closed && (
              <Button size="3" asChild>
                <Link to={addItemHref}>Add budget item</Link>
              </Button>
            )}
          </>
        }
      />

      <Box className="@container">
        <PageStack roomy>
          <ClosedPeriodNotice period={currentPeriod} />

          {selecting && (
            <Notice
              tone="neutral"
              variant="bar"
              title="Delete budget items together"
              actions={
                <>
                  {chosen.length > 0 && chosen.length <= MAX_BUDGET_ITEMS_PER_DELETE ? (
                    <Button size="2" color="red" variant="soft" asChild>
                      <Link to={deletePageHref(chosen)}>Review the delete ({chosen.length})</Link>
                    </Button>
                  ) : (
                    <Button size="2" color="red" variant="soft" disabled>Review the delete</Button>
                  )}
                  <Button size="2" variant="ghost" color="gray" onClick={stopSelecting}>Cancel</Button>
                </>
              }
            >
              {chosen.length === 0
                ? 'Tick the items to delete together, archived ones included (Archived shows them). The next page says what has to be fixed first.'
                : `${plural(chosen.length, 'item', 'items')} selected${chosenHidden > 0 ? ` (${chosenHidden} not shown by the filters)` : ''}.${chosen.length > MAX_BUDGET_ITEMS_PER_DELETE ? ` At most ${MAX_BUDGET_ITEMS_PER_DELETE} go in one delete.` : ''}`}
            </Notice>
          )}

          {showArchived && shownArchived.length > 0 && (
            <ArchivedBudgetItemsCard
              items={shownArchived}
              onView={(item) => navigate(`/budget-items/${item.uuid}/view`)}
              onRestore={(item) => retire(item.uuid, item.name, item.expense_type)}
              select={selecting ? { isSelected: (item) => selected.includes(item.uuid), toggle: (item) => toggleSelected(item.uuid) } : undefined}
            />
          )}

          {budgetPeriodItemsQuery.isLoading ? (
            // This period's items aren't here yet (the first load, or a step to a period not
            // shown before): the header stays and a loader stands in for the list. Saying "no
            // items" here told every period it was empty until its items arrived.
            <PageLoader label="Loading budget…" />
          ) : hasItems ? (
            // The items, and the arithmetic in one panel: beside them on a wide page, under them on a narrow one.
            <Grid gap={ROOMY_GAP} align="start" className={TWO_COLUMNS}>
              <Card asChild className={cx(CARD_FLUSH, '@container min-w-0')}>
                <section aria-label="Budget items">
                  <BudgetFilterRows
                    filter={filter}
                    setFilter={setFilter}
                    setSearch={setSearch}
                    kinds={kinds}
                    shown={shownListed}
                    total={listedCount}
                    filtering={filtering}
                  />
                  {groups.length > 0 || !filtering ? (
                    <>
                      <Box className={cx(PHONE_LIST_ONLY, '[&>div>div:last-child>:last-child]:border-b-0')}>
                        <BudgetMobileList groups={groups} actions={actions} />
                      </Box>
                      <Box className={cx(WIDE_LIST_ONLY, WIDE_LIST_TRACKS, '[&>div>div:last-child>:last-child]:border-b-0')}>
                        <BudgetDesktopList groups={groups} actions={actions} />
                      </Box>
                    </>
                  ) : (
                    <EmptyState
                      bare
                      level="none"
                      title="No budget items match these filters"
                      description="Try another view, or fewer filters."
                      action={
                        <Button variant="soft" color="gray" onClick={() => setFilter(NO_BUDGET_ITEM_FILTER)}>
                          Show all items
                        </Button>
                      }
                    />
                  )}
                </section>
              </Card>

              <Flex asChild direction="column" gap="4" minWidth="0" className={SIDE_PANEL}>
                <aside aria-label="Budget totals">
                  <BudgetActualCard items={budgetPeriodItems} />
                  <BudgetPlanCard income={allSubtotals.income.budget} expenses={allSubtotals.expense.budget} />
                  {accounts.length > 0 && !envelopeBalanceQuery.isLoading && !closedStatusQuery.isLoading && (
                    <EnvelopeComparisonCard
                      items={budgetPeriodItems}
                      accounts={periodAccounts}
                      through={periodLabel(currentPeriod)}
                      saved={savedEnvelope}
                    />
                  )}
                </aside>
              </Flex>
            </Grid>
          ) : (
            <EmptyState
              title="No budget items in this period"
              description={closed ? 'This period is closed, and it had no budget items.' : "Add an income source or an expense to start this month's plan."}
              {...(closed
                ? {}
                : {
                    action: (
                      <Button variant="soft" color="gray" asChild>
                        <Link to={addItemHref}>Add budget item</Link>
                      </Button>
                    ),
                  })}
            />
          )}
        </PageStack>
      </Box>

      <BudgetTransferModal
        isOpen={transfer.open}
        onClose={() => setTransfer((prev) => ({ ...prev, open: false }))}
        budgetPeriodItems={budgetPeriodItems}
        {...(transfer.itemId !== undefined ? { selectedItemId: transfer.itemId } : {})}
        periodUuid={currentPeriod.uuid}
        onSuccess={refreshItems}
      />

      <BudgetItemActivityModal
        isOpen={activity.open}
        onClose={() => setActivity((prev) => ({ ...prev, open: false }))}
        {...(activityItem ? { budgetPeriodItem: activityItem } : {})}
      />

      <RetireBudgetItemDialog item={retiring} onClose={() => setRetiring(null)} />
    </PageContainer>
  );
};

export default BudgetPage;
