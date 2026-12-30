import React, { useEffect, useState, useRef, useId } from 'react';
import { Search, Filter, X } from 'lucide-react';
import type { Account, BudgetItem, BudgetPeriod, User } from '../services/api';
import { useSeededState } from '../hooks/useSeededState';
import { Badge, Box, Button, Flex, Select, Text, TextField } from '@radix-ui/themes';
import CurrencyInput from './CurrencyInput';
import ActivityFilterField from './transactions/ActivityFilterField';
import FieldError, { fieldErrorProps } from './forms/FieldError';
import RadixDatePicker from './RadixDatePicker';
import { FilterChoice, FilterField } from './FilterBar';
import { SMALL_TEXT, cx } from './templateStyles';
import { periodChoices, periodOptionLabel } from '../utils/budgetPeriods';
import { personName } from '../utils/personName';
import { TAX_TYPES, TAX_TYPE_LABELS, type TaxType, REVIEW_STATUSES, REVIEW_STATUS_LABELS, TRANSACTION_TYPE_LABELS, type TransactionReviewStatus, type TransactionType, formatMoney, budgetItemStatus } from '@nuggets/shared';
import { TRANSACTION_TYPE_OPTIONS } from '../utils/vocabularyOptions';
import { withAccountNumber } from '../utils/accountNumber';

/**
 * Whose transactions: anyone's (`all`), the person signed in (`mine`), theirs and nobody's
 * (`mine-or-unassigned`, the Tasks page's start), nobody's (`unassigned`), anybody's but
 * nobody's (`assigned`), or one member's (`user:<id>`).
 */
export type TransactionAssigneeFilter = 'all' | 'mine' | 'mine-or-unassigned' | 'unassigned' | 'assigned' | `user:${number}`;
/** A tax type, or `unsure`: what Nuggets asks about. */
export type TransactionTaxTypeFilter = 'all' | 'unsure' | TaxType;

export interface TransactionFilters {
  search?: string;
  /** The database's values (@nuggets/shared), which the filter sends as they are; 'all' sends none. */
  reviewStatus?: 'all' | TransactionReviewStatus;
  dateFrom?: string;
  dateTo?: string;
  transactionType?: 'all' | TransactionType;
  budgetPeriodId?: number | null;
  budgetItemId?: number | null;
  /**
   * Only what the rows show as "Uncategorized": no budget item, and not a split's parent. Never
   * with a budget item chosen: the bar's Budget item picker sets the one or the other.
   */
  uncategorized?: boolean;
  /** What they are for taxes: a tax type, or `unsure`, the ones Nuggets asks about. */
  taxType?: TransactionTaxTypeFilter;
  /** What they are in an investment account. */
  /** An activity type (a built-in kind, or the ledger's own by uuid), `none` (nothing says what it is) or `sign` (it goes the other way than its type does). */
  activity?: string;
  amountMin?: number | undefined;
  amountMax?: number | undefined;
  /** One account's transactions (the ledger's list; an account's own page has no use for it). */
  accountId?: number | null;
  /** Whose they are (the ledger's list and Tasks). */
  assignee?: TransactionAssigneeFilter;
  /** Only the transactions that came into a closed month after it was closed (Home's warning links to Tasks with it); the bar has no control for it. */
  closedPeriod?: boolean;
  /**
   * Only what needs review and keeps a budget period from closing, by the period's uuid (the
   * Close-out page's "3 transactions to review" links to Tasks with it); the bar has no control for it.
   */
  closeOutPeriod?: string;
  /** The tasks (Tasks' own fixed filter): what needs review, a split's part included once its parent doesn't. Never in the address. */
  tasks?: boolean;
}

type AmountBound = 'amountMin' | 'amountMax';

/**
 * Why an amount bound that isn't an amount changes nothing, naming what the filter still
 * uses: the box's one message (CurrencyInput leaves its own hint out).
 */
function keptBoundMessage(applied: number | undefined): string {
  return applied === undefined
    ? "Not an amount: enter it like 1,234.56. The filter doesn't use it until it is one."
    : `Not an amount: enter it like 1,234.56. The filter still uses ${formatMoney(applied)}.`;
}

/** A row of views above the filters: presets of them, one chosen at a time (All · Needs review · Expenses). */
export interface TransactionFilterViews {
  /** What the views are of ("View", "Tasks"): the group's name. */
  label: string;
  options: readonly { value: string; label: string }[];
  /** The view the filters make now, or null when they make none of them. */
  value: string | null;
  /** The filters a view stands for, merged into the bar's (and reported at once, not debounced). */
  filtersFor: (value: string) => Partial<TransactionFilters>;
}

export interface SharedTransactionFilterProps {
  filters: TransactionFilters;
  onFiltersChange: (filters: TransactionFilters) => void;
  budgetPeriods: BudgetPeriod[];
  budgetItems: BudgetItem[];
  // Allow customization of which filters to show
  showFilters?: {
    search?: boolean;
    reviewStatus?: boolean;
    dateRange?: boolean;
    transactionType?: boolean;
    budgetPeriod?: boolean;
    budgetItem?: boolean;
    amountRange?: boolean;
    /** "No budget item" among the budget items: for a list whose request can ask for it (the ledger's lists). */
    uncategorized?: boolean;
    /** Tax type, likewise. */
    taxType?: boolean;
    activity?: boolean;
  };
  /** The views shown before the search box. */
  views?: TransactionFilterViews;
  /**
   * The filters a view chosen outside the bar stands for (the Transactions page's tabs), while
   * one is chosen: like a view's of the bar's own, they don't count as filters set, and "Clear"
   * leaves them.
   */
  viewKeys?: readonly (keyof TransactionFilters)[];
  /** With accounts: an "Account" filter of them. */
  accounts?: Account[];
  /** With members: an "Assigned to" filter, under More filters. `currentUserId` is who "Me" is. */
  users?: User[];
  currentUserId?: number | null;
  /** The right end of the filter row: the table's bulk-action bar. */
  actions?: React.ReactNode;
  /** The filters "Clear" goes back to, and against which a filter counts as set; none set unless given. */
  defaultFilters?: TransactionFilters;
}

/** No filter set. */
const NO_FILTERS: TransactionFilters = {
  search: '',
  reviewStatus: 'all',
  dateFrom: '',
  dateTo: '',
  transactionType: 'all',
  budgetPeriodId: null,
  budgetItemId: null,
  amountMin: undefined,
  amountMax: undefined,
};

const ALL_SHOWN: NonNullable<SharedTransactionFilterProps['showFilters']> = {
  search: true,
  reviewStatus: true,
  dateRange: true,
  transactionType: true,
  budgetPeriod: true,
  budgetItem: true,
  amountRange: true,
};

/** A row of the bar: the design's 16px at the sides, a hairline under it. */
const ROW = 'border-b border-[var(--hairline)]';


/**
 * The transaction lists' filters, always in sight: the views and the search box, then a tinted
 * row of Type, Account and Period with "More filters" (review status, assignee, dates, budget
 * item and amounts, which open as a third row). What is typed shows at once and is reported
 * 300ms after the last change; filters the page sets replace what is shown.
 */
const SharedTransactionFilter: React.FC<SharedTransactionFilterProps> = ({
  filters,
  onFiltersChange,
  budgetPeriods,
  budgetItems,
  showFilters = ALL_SHOWN,
  views,
  viewKeys: pageViewKeys,
  accounts,
  users,
  currentUserId,
  actions,
  defaultFilters,
}) => {
  const fieldId = useId();
  const [isExpanded, setIsExpanded] = useState(false);
  // The filters as edited here, ahead of the debounced onFiltersChange; new
  // filters from the parent replace them.
  const [localFilters, setLocalFilters] = useSeededState<TransactionFilters>(() => filters, [filters]);
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  // The edit waiting to be reported: the page's filters when it began, and the filters it makes.
  const pendingRef = useRef<{ base: TransactionFilters; next: TransactionFilters } | null>(null);
  // An amount bound whose text isn't an amount leaves the filter as it was: read as
  // empty, it dropped the bound and showed every amount. Its box is given NaN meanwhile, so
  // clearing the filters is a change it sees, and empties it.
  const [unreadableBounds, setUnreadableBounds] = useState<Record<AmountBound, boolean>>({ amountMin: false, amountMax: false });
  // A box with an accounting negative being typed (`(12.00` before its `)`): unreadable, and
  // the filter keeps its bound, but its message waits as the box's own hint does.
  const [pendingBounds, setPendingBounds] = useState<Record<AmountBound, boolean>>({ amountMin: false, amountMax: false });
  const handlePendingBound = (key: AmountBound) => (pending: boolean) =>
    setPendingBounds((prev) => (prev[key] === pending ? prev : { ...prev, [key]: pending }));

  // Debounced filter updates
  const updateFilters = (newFilters: TransactionFilters, wait = 300) => {
    setLocalFilters(newFilters);

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (wait === 0) {
      pendingRef.current = null;
      onFiltersChange(newFilters);
      return;
    }
    pendingRef.current = { base: pendingRef.current?.base ?? filters, next: newFilters };
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      pendingRef.current = null;
      onFiltersChange(newFilters);
    }, wait);
  };

  // The page changed the filters (a view's tab, the header's period) while an edit here was
  // still waiting: the edit is reported now, on top of the page's filters. Left to its timer,
  // it would report the filters as they were before the page's change, and undo it.
  const seenFiltersRef = useRef(filters);
  useEffect(() => {
    if (seenFiltersRef.current === filters) return;
    seenFiltersRef.current = filters;
    const pending = pendingRef.current;
    if (!pending || !debounceTimerRef.current) return;
    clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = null;
    pendingRef.current = null;
    const keys = Object.keys({ ...pending.base, ...pending.next }) as (keyof TransactionFilters)[];
    const edited = Object.fromEntries(keys.filter((key) => pending.next[key] !== pending.base[key]).map((key) => [key, pending.next[key]]));
    if (Object.keys(edited).length > 0) onFiltersChange({ ...filters, ...edited });
  }, [filters, onFiltersChange]);

  // Handle individual filter changes
  const handleFilterChange = <K extends keyof TransactionFilters>(key: K, value: TransactionFilters[K]) => {
    const newFilters = { ...localFilters, [key]: value };
    updateFilters(newFilters);
  };

  const handleAmountBound = (key: AmountBound) => (parsed: number | null, unreadable: boolean) => {
    setUnreadableBounds((prev) => (prev[key] === unreadable ? prev : { ...prev, [key]: unreadable }));
    if (!unreadable) handleFilterChange(key, parsed ?? undefined);
  };

  const showAccount = !!accounts && accounts.length > 0;
  const showAssignee = !!users;

  // The filters the view chosen stands for: they are the view's to change, so they don't count
  // as filters set, and "Clear" leaves them (it clears the filters, not the view).
  const viewKeys = [
    ...(views && views.value !== null ? (Object.keys(views.filtersFor(views.value)) as (keyof TransactionFilters)[]) : []),
    ...(pageViewKeys ?? []),
  ];
  const ofView = (key: keyof TransactionFilters) => viewKeys.includes(key);

  // What "Clear" goes back to.
  const cleared: TransactionFilters = {
    ...NO_FILTERS,
    ...(showAccount ? { accountId: null } : {}),
    ...(showAssignee ? { assignee: 'all' as const } : {}),
    ...(showFilters.uncategorized ? { uncategorized: false } : {}),
    ...(showFilters.taxType ? { taxType: 'all' as const } : {}),
    ...(showFilters.activity ? { activity: 'all' } : {}),
    ...defaultFilters,
    ...Object.fromEntries(viewKeys.map((key) => [key, localFilters[key]])),
  };

  // Clear all filters
  const clearAllFilters = () => {
    setUnreadableBounds({ amountMin: false, amountMax: false });
    setPendingBounds({ amountMin: false, amountMax: false });
    updateFilters(cleared);
  };

  // Which filters are set (differ from what "Clear" goes back to).
  const set = {
    search: (localFilters.search || '') !== (cleared.search || ''),
    reviewStatus: !ofView('reviewStatus') && (localFilters.reviewStatus || 'all') !== (cleared.reviewStatus || 'all'),
    dateRange: (localFilters.dateFrom || '') !== (cleared.dateFrom || '') || (localFilters.dateTo || '') !== (cleared.dateTo || ''),
    transactionType: !ofView('transactionType') && (localFilters.transactionType || 'all') !== (cleared.transactionType || 'all'),
    budgetPeriod: (localFilters.budgetPeriodId || null) !== (cleared.budgetPeriodId || null),
    budgetItem:
      (localFilters.budgetItemId || null) !== (cleared.budgetItemId || null) ||
      (!!showFilters.uncategorized && !ofView('uncategorized') && !!localFilters.uncategorized !== !!cleared.uncategorized),
    amountRange: (localFilters.amountMin || undefined) !== (cleared.amountMin || undefined) || (localFilters.amountMax || undefined) !== (cleared.amountMax || undefined),
    taxType: !!showFilters.taxType && !ofView('taxType') && (localFilters.taxType || 'all') !== (cleared.taxType || 'all'),
    activity: !!showFilters.activity && !ofView('activity') && (localFilters.activity || 'all') !== (cleared.activity || 'all'),
    account: showAccount && !ofView('accountId') && (localFilters.accountId || null) !== (cleared.accountId || null),
    assignee: showAssignee && !ofView('assignee') && (localFilters.assignee || 'all') !== (cleared.assignee || 'all'),
  };
  const hasActiveFilters = Object.values(set).some(Boolean);
  // The filters behind "More filters": how many of them are set, for its badge.
  const moreShown = !!(showFilters.reviewStatus || showFilters.dateRange || showFilters.budgetItem || showFilters.amountRange || showFilters.taxType || showFilters.activity || showAssignee);
  const moreCount = [
    showFilters.reviewStatus && set.reviewStatus,
    showFilters.dateRange && set.dateRange,
    showFilters.budgetItem && set.budgetItem,
    showFilters.amountRange && set.amountRange,
    set.taxType,
    set.activity,
    set.assignee,
  ].filter(Boolean).length;
  const moreId = `${fieldId}-more`;

  const searchBox = showFilters.search && (
    <Box
      flexBasis="300px"
      flexShrink="1"
      flexGrow={views ? { initial: '1', sm: '0' } : '1'}
      minWidth="180px"
      {...(views ? { ml: 'auto' as const } : {})}
    >
      <TextField.Root
        type="search"
        size="2"
        aria-label="Search transactions"
        placeholder="Search payee, account, item"
        value={localFilters.search || ''}
        onChange={(e) => handleFilterChange('search', e.target.value)}
        className="[--text-field-height:calc(36px*var(--scaling))]"
      >
        <TextField.Slot>
          <Search size={14} aria-hidden="true" />
        </TextField.Slot>
      </TextField.Root>
    </Box>
  );

  return (
    <>
      {/* Views and search */}
      {(views || showFilters.search) && (
        <Box px="4" py="14px" className={ROW} data-filter-row="row">
          <Flex align="center" gap="3" wrap="wrap">
            {views && (
              <FilterChoice
                label={views.label}
                shape="square"
                // A value no option has leaves every view unpressed: the filters make none of them.
                value={views.value ?? ''}
                onValueChange={(value) => updateFilters({ ...localFilters, ...views.filtersFor(value) }, 0)}
                options={views.options}
              />
            )}
            {searchBox}
          </Flex>
        </Box>
      )}

      {/* Type, account, period, more */}
      <Box px="4" py="10px" className={cx(ROW, 'bg-[var(--surface-subtle)]')} data-filter-row="tinted">
        <Flex role="group" aria-label="Filter transactions" align="center" gap="2" wrap="wrap">
          {showFilters.transactionType && (
            <FilterField label="Type" htmlFor={`${fieldId}-type`}>
              <Select.Root
                value={localFilters.transactionType || 'all'}
                onValueChange={(value) => handleFilterChange('transactionType', value as TransactionFilters['transactionType'])}
                size="2"
              >
                <Select.Trigger id={`${fieldId}-type`} />
                <Select.Content>
                  <Select.Item value="all">All types</Select.Item>
                  {TRANSACTION_TYPE_OPTIONS.map((t) => (
                    <Select.Item key={t} value={t}>{TRANSACTION_TYPE_LABELS[t]}</Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </FilterField>
          )}

          {showAccount && (
            <FilterField label="Account" htmlFor={`${fieldId}-account`}>
              <Select.Root
                value={localFilters.accountId?.toString() || 'none'}
                onValueChange={(value) => handleFilterChange('accountId', value === 'none' ? null : parseInt(value))}
                size="2"
              >
                <Select.Trigger id={`${fieldId}-account`} className="max-w-[220px]" />
                <Select.Content>
                  <Select.Item value="none">All {accounts.length} accounts</Select.Item>
                  {accounts.map((account) => (
                    <Select.Item key={account.id} value={account.id.toString()}>
                      {withAccountNumber(account.name, account.account_number)}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </FilterField>
          )}

          {showFilters.budgetPeriod && (
            <FilterField label="Period" htmlFor={`${fieldId}-budget-period`}>
              <Select.Root
                value={localFilters.budgetPeriodId?.toString() || 'none'}
                onValueChange={(value) => handleFilterChange('budgetPeriodId', value === 'none' ? null : parseInt(value))}
                size="2"
              >
                <Select.Trigger id={`${fieldId}-budget-period`} />
                <Select.Content>
                  <Select.Item value="none">All periods</Select.Item>
                  {periodChoices(budgetPeriods, localFilters.budgetPeriodId).map(period => (
                    <Select.Item key={period.id} value={period.id.toString()}>
                      {periodOptionLabel(period)}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </FilterField>
          )}

          {moreShown && (
            <Button
              type="button"
              size="2"
              variant="soft"
              color="gray"
              onClick={() => setIsExpanded(!isExpanded)}
              aria-expanded={isExpanded}
              aria-controls={moreId}
            >
              <Filter size={13} aria-hidden="true" />
              More filters
              {moreCount > 0 && (
                <Badge size="1" variant="solid" radius="full">
                  {moreCount}
                </Badge>
              )}
            </Button>
          )}

          {hasActiveFilters && (
            <Button type="button" size="2" variant="ghost" color="gray" mx="1" onClick={clearAllFilters} aria-label="Clear all filters">
              <X size={14} aria-hidden="true" />
              Clear
            </Button>
          )}

          {actions && (
            <Flex align="center" gap="2" ml="auto">
              {actions}
            </Flex>
          )}
        </Flex>
      </Box>

      {/* More filters */}
      {moreShown && isExpanded && (
        <Box id={moreId} px="4" py="10px" className={cx(ROW, 'bg-[var(--surface-subtle)]')} data-filter-row="more">
          <Flex role="group" aria-label="More filters" align="start" gap="3" wrap="wrap">
            {showFilters.reviewStatus && (
              <FilterField label="Review status" htmlFor={`${fieldId}-review`}>
                <Select.Root
                  value={localFilters.reviewStatus || 'all'}
                  onValueChange={(value) => handleFilterChange('reviewStatus', value as TransactionFilters['reviewStatus'])}
                  size="2"
                >
                  <Select.Trigger id={`${fieldId}-review`} />
                  <Select.Content>
                    <Select.Item value="all">All reviews</Select.Item>
                    {REVIEW_STATUSES.map((s) => (
                      <Select.Item key={s} value={s}>{REVIEW_STATUS_LABELS[s]}</Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </FilterField>
            )}

            {showAssignee && (
              <FilterField label="Assigned to" htmlFor={`${fieldId}-assignee`}>
                <Select.Root
                  value={localFilters.assignee || 'all'}
                  onValueChange={(value) => handleFilterChange('assignee', value as TransactionAssigneeFilter)}
                  size="2"
                >
                  <Select.Trigger id={`${fieldId}-assignee`} />
                  <Select.Content>
                    <Select.Item value="all">Anyone</Select.Item>
                    <Select.Item value="mine">Me</Select.Item>
                    <Select.Item value="mine-or-unassigned">Me or nobody</Select.Item>
                    <Select.Item value="unassigned">Nobody (unassigned)</Select.Item>
                    <Select.Item value="assigned">Anyone assigned</Select.Item>
                    {users.filter((user) => user.id !== currentUserId).length > 0 && <Select.Separator />}
                    {users
                      .filter((user) => user.id !== currentUserId)
                      .map((user) => (
                        <Select.Item key={user.id} value={`user:${user.id}`}>
                          {personName(user)}
                        </Select.Item>
                      ))}
                  </Select.Content>
                </Select.Root>
              </FilterField>
            )}

            {showFilters.dateRange && (
              <Flex align="center" gap="2" wrap="wrap" role="group" aria-labelledby={`${fieldId}-date-range`}>
                <Text as="span" id={`${fieldId}-date-range`} color="gray" className={SMALL_TEXT}>
                  Dates
                </Text>
                <Box width="140px">
                  <RadixDatePicker
                    aria-label="From"
                    placeholder="From"
                    value={localFilters.dateFrom || ''}
                    whileInvalid="keep"
                    onChange={(value) => handleFilterChange('dateFrom', value)}
                    size="2"
                  />
                </Box>
                <Box width="140px">
                  <RadixDatePicker
                    aria-label="To"
                    placeholder="To"
                    value={localFilters.dateTo || ''}
                    whileInvalid="keep"
                    onChange={(value) => handleFilterChange('dateTo', value)}
                    size="2"
                  />
                </Box>
              </Flex>
            )}

            {showFilters.budgetItem && (
              <FilterField label="Budget item" htmlFor={`${fieldId}-budget-item`}>
                <Select.Root
                  value={showFilters.uncategorized && localFilters.uncategorized ? 'uncategorized' : localFilters.budgetItemId?.toString() || 'none'}
                  onValueChange={(value) => {
                    const budgetItemId = value === 'none' || value === 'uncategorized' ? null : parseInt(value);
                    // One of the two: an item, or none at all.
                    updateFilters({
                      ...localFilters,
                      budgetItemId,
                      ...(showFilters.uncategorized ? { uncategorized: value === 'uncategorized' } : {}),
                    });
                  }}
                  size="2"
                >
                  <Select.Trigger id={`${fieldId}-budget-item`} className="max-w-[220px]" />
                  <Select.Content>
                    <Select.Item value="none">All items</Select.Item>
                    {showFilters.uncategorized && <Select.Item value="uncategorized">No budget item (uncategorized)</Select.Item>}
                    {budgetItems.map(item => (
                      <Select.Item key={item.id} value={item.id.toString()}>
                        {item.name}{item.status === budgetItemStatus.enum.archived ? ' (archived)' : ''}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </FilterField>
            )}

            {showFilters.taxType && (
              <FilterField label="Tax type" htmlFor={`${fieldId}-tax-type`}>
                <Select.Root value={localFilters.taxType || 'all'} onValueChange={(value) => handleFilterChange('taxType', value as TransactionTaxTypeFilter)} size="2">
                  <Select.Trigger id={`${fieldId}-tax-type`} />
                  <Select.Content>
                    <Select.Item value="all">All types</Select.Item>
                    {TAX_TYPES.map((type) => (
                      <Select.Item key={type} value={type}>
                        {TAX_TYPE_LABELS[type]}
                      </Select.Item>
                    ))}
                    <Select.Item value="unsure">May be a dividend</Select.Item>
                  </Select.Content>
                </Select.Root>
              </FilterField>
            )}

            {showFilters.activity && <ActivityFilterField id={`${fieldId}-activity`} value={localFilters.activity || 'all'} onChange={(value) => handleFilterChange('activity', value)} />}

            {showFilters.amountRange && (
              <Flex align="start" gap="2" wrap="wrap" role="group" aria-labelledby={`${fieldId}-amount-range`}>
                <Flex align="center" height="32px">
                  <Text as="span" id={`${fieldId}-amount-range`} color="gray" className={SMALL_TEXT}>
                    Amount
                  </Text>
                </Flex>
                {([['amountMin', 'Minimum amount', 'Min'], ['amountMax', 'Maximum amount', 'Max']] as const).map(([key, label, placeholder]) => {
                  const boxId = `${fieldId}-${key}`;
                  const kept = unreadableBounds[key] && !pendingBounds[key] ? keptBoundMessage(localFilters[key]) : null;
                  return (
                    <Flex key={key} direction="column" gap="1" width="120px">
                      <CurrencyInput
                        id={boxId}
                        aria-label={label}
                        placeholder={placeholder}
                        // NaN while it can't be read: the text stays in sight after it loses focus,
                        // and a reset to no bound is a change the box sees.
                        value={unreadableBounds[key] ? Number.NaN : (localFilters[key] ?? null)}
                        onChange={handleAmountBound(key)}
                        onPendingChange={handlePendingBound(key)}
                        size="2"
                        allowNegative
                        hideOwnHint
                        {...fieldErrorProps(boxId, kept)}
                      />
                      <FieldError fieldId={boxId} message={kept} />
                    </Flex>
                  );
                })}
              </Flex>
            )}
          </Flex>
        </Box>
      )}
    </>
  );
};

export default SharedTransactionFilter;
