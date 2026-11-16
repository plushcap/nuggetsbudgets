import React, { useId, useMemo, useState } from 'react';
import { Box, Button, Checkbox, DropdownMenu, Flex, IconButton, Select, Table, Text } from '@radix-ui/themes';
import { GripVertical, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { budgetItemStatus } from '@nuggets/shared';
import type { BudgetItem, BudgetItemMatchingRule, MerchantLite } from '../../services/api';
import { useDeleteBudgetItemMatchingRuleMutation } from '../../hooks/queries';
import { byMatchOrder } from '../../hooks/queries/budgetRuleOrder';
import { useConfirmation } from '../../hooks/useConfirmation';
import { errorMessage } from '../../utils/errors';
import ConfirmationDialog from '../ConfirmationDialog';
import DetailLayout from '../DetailLayout';
import EmptyState from '../EmptyState';
import FilterBar, { FilterField, FilterSearch } from '../FilterBar';
import { ledgerMoney } from '../LedgerMoneyFormat';
import Notice from '../Notice';
import SharedPagination from '../SharedPagination';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyHeaderCell, RowLink, TableRow } from '../TableCard';
import { SMALL_TEXT, cx } from '../templateStyles';
import BudgetRuleDialog, { type RuleEditorMode } from './BudgetRuleDialog';
import BudgetRuleTestPanel from './BudgetRuleTestPanel';
import { MatchingRuleStatusBadge, useToggleMatchingRuleActive } from './matchingRuleStatus';
import { RULE_METHOD_LABELS } from './matchingRuleTest';
import BudgetRuleBulkBar from './BudgetRuleBulkBar';
import { RuleConflictNote, RuleConflictsNotice, conflictsByRule } from './ruleConflicts';
import type { BudgetRuleConflicts } from '@nuggets/shared';
import { useSeededState } from '../../hooks/useSeededState';
import { useRuleReorder } from './useRuleReorder';

/** How many rules a page of the table shows. */
const PAGE_SIZE = 25;

/** The status filter: whether a rule is switched on (`is_active`). A rule has no status list of its own. */
const STATUS_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'on', label: 'Active' },
  { value: 'off', label: 'Paused' },
] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number]['value'];

const ALL_ITEMS = 'all';

/**
 * The table follows its card's width, not the window's (beside the settings menu and the test
 * panel the card is narrow on a wide screen): from 672px it has the Text and Merchant columns;
 * under that they fold into the Matches cell, so the status and the actions stay in view.
 */
const WIDE_ONLY = '@max-2xl:hidden';
const NARROW_ONLY = '@2xl:hidden';
/**
 * On a phone the Priority and Budget item columns fold in too: under 448px, or under 576px
 * with the selection's checkbox column (Settings > Budget matching), where the six columns
 * would otherwise need more than the card and push the row's menu out of view.
 */
const NOT_PHONE = '@max-md:hidden';
const PHONE_ONLY = '@md:hidden';
const NOT_PHONE_WITH_SELECTION = '@max-xl:hidden';
const PHONE_ONLY_WITH_SELECTION = '@xl:hidden';

/** A rule's amount bounds in words ("$20.00 to $80.00", "$20.00 or more"), or null without any. */
function amountRange(rule: BudgetItemMatchingRule): string | null {
  const min = rule.amount_min == null ? null : ledgerMoney(rule.amount_min);
  const max = rule.amount_max == null ? null : ledgerMoney(rule.amount_max);
  if (min && max) return `${min} to ${max}`;
  if (min) return `${min} or more`;
  if (max) return `Up to ${max}`;
  return null;
}

const includesText = (value: string | null | undefined, needle: string): boolean => !!value && value.toLowerCase().includes(needle);

interface BudgetRulesManagerProps {
  /** Every matching rule of the ledger (the test panel needs them all; the table shows the scope's). */
  rules: readonly BudgetItemMatchingRule[];
  budgetItems: BudgetItem[];
  merchants: MerchantLite[];
  /** A budget item's own page: only its rules are listed, and the Budget item column is left out. */
  scopeItem?: BudgetItem | undefined;
  /** The rule being added or edited, in the dialog; null when it is closed. */
  editor: RuleEditorMode | null;
  onAdd: () => void;
  onEdit: (rule: BudgetItemMatchingRule) => void;
  onCloseEditor: () => void;
  /** Settings > Budget matching: the rules' conflicts, a warning on each rule in one and a summary with a filter. */
  conflicts?: { answer: BudgetRuleConflicts | undefined; failed: boolean } | undefined;
  /** Settings > Budget matching: a checkbox on each row, and Pause / Resume for the rules selected. */
  bulk?: boolean | undefined;
}

/**
 * The budget matching rules, managed: the rules in a table (search, status and, across the
 * ledger, budget item filters), each rule's edit, pause and delete, the add and edit dialog,
 * and beside the table a panel that tries a sample transaction against the rules. A budget
 * item's Rules page and Settings > Budget matching both draw it, over the same rules.
 */
const BudgetRulesManager: React.FC<BudgetRulesManagerProps> = ({ rules, budgetItems, merchants, scopeItem, editor, onAdd, onEdit, onCloseEditor, conflicts, bulk = false }) => {
  const filterId = useId();
  const [searchTerm, setSearchTerm] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [itemFilter, setItemFilter] = useState(ALL_ITEMS);
  const [page, setPage] = useState(1);
  const deleteRuleMutation = useDeleteBudgetItemMatchingRuleMutation();
  const toggleActive = useToggleMatchingRuleActive();
  const { confirmAsync, dialogProps } = useConfirmation();

  // A budget item's rules in the order an import tries them, which they can be dragged into.
  const scoped = useMemo(() => (scopeItem ? rules.filter((rule) => rule.budget_item_id === scopeItem.id).sort(byMatchOrder) : rules), [rules, scopeItem]);

  // The budget items that have rules, for the filter (a rule's item may be archived or gone from the list).
  const itemChoices = useMemo(() => {
    const byUuid = new Map<string, string>();
    for (const rule of scoped) {
      if (rule.budget_item_uuid) byUuid.set(rule.budget_item_uuid, rule.budget_item_name ?? 'Unknown');
    }
    return [...byUuid].map(([uuid, name]) => ({ uuid, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [scoped]);

  // Each rule's conflicts, by uuid; the filter to those in one holds only while there are any.
  const conflictMap = useMemo(() => conflictsByRule(conflicts?.answer?.conflicts ?? [], rules), [conflicts?.answer, rules]);
  // Off again once there are none, so it doesn't come back on by itself when new ones appear.
  const [onlyConflicts, setOnlyConflicts] = useSeededState(() => false, [conflictMap.size === 0]);
  const conflictsOnly = onlyConflicts && conflictMap.size > 0;

  const needle = searchTerm.trim().toLowerCase();
  const filteredRules = scoped.filter((rule) => {
    if (conflictsOnly && !conflictMap.has(rule.uuid)) return false;
    if (status === 'on' && !rule.is_active) return false;
    if (status === 'off' && rule.is_active) return false;
    if (itemFilter !== ALL_ITEMS && rule.budget_item_uuid !== itemFilter) return false;
    if (!needle) return true;
    return (
      includesText(rule.budget_item_name, needle) ||
      includesText(rule.merchant_name, needle) ||
      includesText(rule.matching_text, needle) ||
      includesText(rule.method, needle) ||
      includesText(RULE_METHOD_LABELS[rule.method], needle) ||
      includesText(rule.notes, needle)
    );
  });
  const filtering = needle !== '' || status !== 'all' || itemFilter !== ALL_ITEMS || conflictsOnly;
  const reorder = useRuleReorder(scopeItem, scoped, filtering);

  const totalPages = Math.max(1, Math.ceil(filteredRules.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const shownRules = filteredRules.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  // The selection is of the rows shown, as the transaction lists' is: another page, or other
  // filters, starts it over (there is no selecting across pages).
  const [selected, setSelected] = useSeededState<ReadonlySet<string>>(() => new Set(), [needle, status, itemFilter, conflictsOnly, currentPage]);
  const selectedRules = bulk ? shownRules.filter((rule) => selected.has(rule.uuid)) : [];
  const allShownSelected = shownRules.length > 0 && selectedRules.length === shownRules.length;
  const toggleSelected = (uuid: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(uuid)) next.delete(uuid);
      else next.add(uuid);
      return next;
    });
  const toggleAllShown = () => setSelected(allShownSelected ? new Set() : new Set(shownRules.map((rule) => rule.uuid)));
  const clearSelection = () => setSelected(new Set());
  const activeCount = filteredRules.filter((rule) => rule.is_active).length;

  const notPhone = bulk ? NOT_PHONE_WITH_SELECTION : NOT_PHONE;
  const phoneOnly = bulk ? PHONE_ONLY_WITH_SELECTION : PHONE_ONLY;

  const archivedItemIds = useMemo(() => new Set(budgetItems.filter((item) => item.status === budgetItemStatus.enum.archived).map((item) => item.id)), [budgetItems]);

  const handleDeleteRule = async (rule: BudgetItemMatchingRule) => {
    const confirmed = await confirmAsync({
      title: 'Delete matching rule',
      message: `Are you sure you want to delete this budget matching rule?\n\nRule: ${rule.method} "${rule.matching_text || 'N/A'}"\nBudget item: ${rule.budget_item_name}`,
      variant: 'danger',
      confirmText: 'Delete rule',
      cancelText: 'Keep rule',
      icon: <Trash2 size={24} />,
      details: [
        'This will stop automatic assignment for matching transactions',
        'Existing transaction assignments will not be affected',
        'This action cannot be undone. To stop a rule for a while, pause it instead',
      ],
    });
    if (!confirmed) return;

    try {
      await deleteRuleMutation.mutateAsync(rule.uuid);
      toast.success('Budget matching rule deleted successfully');
    } catch (error) {
      toast.error(errorMessage(error, 'Failed to delete rule'));
    }
  };

  /** A rule's warning, when it is in a conflict. */
  const conflictOf = (rule: BudgetItemMatchingRule) => {
    const entry = conflictMap.get(rule.uuid);
    return entry ? <RuleConflictNote entry={entry} /> : null;
  };

  /** The budget item a rule files under: its colour and a link to its own rules. */
  const budgetItemOf = (rule: BudgetItemMatchingRule) => (
    <Flex align="center" gap="2">
      <Box
        width="10px"
        height="10px"
        flexShrink="0"
        aria-hidden="true"
        className="rounded-[2px]"
        style={{ /* lint:guard colour: the budget item's own colour */ backgroundColor: rule.budget_item_color || 'var(--accent-9)' }}
      />
      {rule.budget_item_uuid ? (
        <RowLink to={`/budget-items/${rule.budget_item_uuid}/rules`} title={`View rules for ${rule.budget_item_name}`}>
          {rule.budget_item_name || 'Unknown'}
        </RowLink>
      ) : (
        <Text>{rule.budget_item_name || 'Unknown'}</Text>
      )}
    </Flex>
  );

  const search = (
    <FilterSearch
      label="Search rules"
      value={searchTerm}
      onChange={(text) => {
        setSearchTerm(text);
        setPage(1);
      }}
    />
  );
  const statusField = (
    <FilterField label="Status" htmlFor={`${filterId}-status`}>
      <Select.Root
        size="2"
        value={status}
        onValueChange={(value) => {
          setStatus(value as StatusFilter);
          setPage(1);
        }}
      >
        <Select.Trigger id={`${filterId}-status`} />
        <Select.Content>
          {STATUS_FILTERS.map((option) => (
            <Select.Item key={option.value} value={option.value}>
              {option.label}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </FilterField>
  );

  const empty =
    filteredRules.length > 0 ? undefined : filtering ? (
      <EmptyState bare title="No rules match" description="Try other words, or clear the filters." />
    ) : (
      <EmptyState
        bare
        title="No matching rules yet"
        description={
          scopeItem
            ? `Add a rule to file imported transactions under ${scopeItem.name} automatically.`
            : 'Add a rule to file imported transactions under a budget item automatically.'
        }
        action={
          <Button variant="soft" color="gray" onClick={onAdd}>
            Add your first rule
          </Button>
        }
      />
    );

  const footer =
    filteredRules.length === 0 ? undefined : totalPages > 1 ? (
      <SharedPagination
        variant="footer"
        currentPage={currentPage}
        totalPages={totalPages}
        totalItems={filteredRules.length}
        itemsPerPage={PAGE_SIZE}
        onPageChange={setPage}
        itemLabel="rules"
      />
    ) : (
      <Flex align="center" justify="between" gap="3" wrap="wrap">
        <Text color="gray" className={SMALL_TEXT}>
          {filtering ? `Showing ${filteredRules.length} of ${scoped.length} rules` : `${scoped.length} ${scoped.length === 1 ? 'rule' : 'rules'}`}
        </Text>
        <Text color="gray" className={SMALL_TEXT}>
          {activeCount} active · {filteredRules.length - activeCount} paused
        </Text>
      </Flex>
    );

  return (
    <>
      <DetailLayout
        side={
          <BudgetRuleTestPanel
            title={scopeItem ? 'Test these rules' : 'Test all rules'}
            rules={rules}
            archivedItemIds={archivedItemIds}
            focusItem={scopeItem ? { id: scopeItem.id, name: scopeItem.name, uuid: scopeItem.uuid } : undefined}
          />
        }
      >
        {scopeItem?.status === budgetItemStatus.enum.archived && (
          <Notice tone="warn" title="This budget item is archived">
            Its rules are kept, but nothing new is filed under an archived item, so they don’t run.
          </Notice>
        )}
        {!scopeItem && (
          <FilterBar label="Filter rules">
            {search}
            <FilterField label="Budget item" htmlFor={`${filterId}-item`}>
              <Select.Root
                size="2"
                value={itemFilter}
                onValueChange={(value) => {
                  setItemFilter(value);
                  setPage(1);
                }}
              >
                <Select.Trigger id={`${filterId}-item`} />
                <Select.Content>
                  <Select.Item value={ALL_ITEMS}>All</Select.Item>
                  {itemChoices.map((item) => (
                    <Select.Item key={item.uuid} value={item.uuid}>
                      {item.name}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </FilterField>
            {statusField}
          </FilterBar>
        )}
        {reorder.available && (
          <Text as="p" color="gray" className={SMALL_TEXT}>
            {filtering
              ? 'Clear the search and status filter to change the order the rules are tried in.'
              : 'Rules are tried from the top (a merchant’s rules before the rules without one). Drag a rule to change the order, or use Move up and Move down in its menu.'}
          </Text>
        )}
        {conflicts && (
          <RuleConflictsNotice
            answer={conflicts.answer}
            failed={conflicts.failed}
            involved={conflictMap.size}
            onlyConflicts={conflictsOnly}
            onToggleOnly={() => {
              setOnlyConflicts(!conflictsOnly);
              setPage(1);
            }}
          />
        )}
        <Box className="@container">
        <TableCard
          label="Rules"
          minWidth="300px"
          {...(scopeItem && scoped.length > 0
            ? {
                toolbar: (
                  <FilterBar variant="row" label="Filter rules">
                    {search}
                    {statusField}
                  </FilterBar>
                ),
              }
            : selectedRules.length > 0
              ? { toolbar: <BudgetRuleBulkBar selected={selectedRules} onDone={clearSelection} /> }
              : {})}
          empty={empty}
          footer={footer}
        >
          <Table.Header>
            <Table.Row>
              {bulk && (
                <Table.ColumnHeaderCell width="1%">
                  <Flex align="center">
                    <Checkbox
                      aria-label="Select all rules on this page"
                      checked={allShownSelected ? true : selectedRules.length > 0 ? 'indeterminate' : false}
                      onCheckedChange={toggleAllShown}
                    />
                  </Flex>
                </Table.ColumnHeaderCell>
              )}
              <MoneyHeaderCell width="1%" className={notPhone}>Priority</MoneyHeaderCell>
              <Table.ColumnHeaderCell>Matches</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell className={WIDE_ONLY}>Text</Table.ColumnHeaderCell>
              {!scopeItem && <Table.ColumnHeaderCell className={notPhone}>Budget item</Table.ColumnHeaderCell>}
              <Table.ColumnHeaderCell className={WIDE_ONLY}>Merchant</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
              <ActionsHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {shownRules.map((rule) => {
              const range = amountRange(rule);
              const name = rule.matching_text || rule.merchant_name || RULE_METHOD_LABELS[rule.method];
              return (
                <TableRow key={rule.id} align="center" {...reorder.rowProps(rule)}>
                  {bulk && (
                    <Table.Cell>
                      <Flex align="center">
                        <Checkbox aria-label={`Select rule: ${name}`} checked={selected.has(rule.uuid)} onCheckedChange={() => toggleSelected(rule.uuid)} />
                      </Flex>
                    </Table.Cell>
                  )}
                  <Table.Cell justify="end" className={notPhone}>
                    <Flex align="center" justify="end" gap="1">
                      {reorder.enabled && <GripVertical size={14} aria-hidden="true" className="text-[var(--gray-8)]" />}
                      {rule.priority ?? '—'}
                    </Flex>
                  </Table.Cell>
                  <Table.RowHeaderCell {...(rule.notes ? { title: rule.notes } : {})}>
                    <Flex direction="column" minWidth="0">
                      <Text>{RULE_METHOD_LABELS[rule.method]}</Text>
                      {/* In a narrow card the Text and Merchant columns fold in here. */}
                      {rule.matching_text && (
                        <Text weight="medium" className={cx('break-words', NARROW_ONLY)}>
                          {rule.matching_text}
                        </Text>
                      )}
                      {rule.merchant_name && (
                        <Text weight={rule.method === 'merchant_exact' ? 'medium' : 'regular'} className={NARROW_ONLY}>
                          {rule.merchant_name}
                        </Text>
                      )}
                      {range && (
                        <Text color="gray" className={cx(SMALL_TEXT, NARROW_ONLY)}>
                          {range}
                        </Text>
                      )}
                      <Text color="gray" className={cx(SMALL_TEXT, phoneOnly)}>
                        Priority {rule.priority ?? '—'}
                      </Text>
                      {/* On a phone the Budget item column folds in too, so no cell wraps a word a line. */}
                      {!scopeItem && <Box mt="1" className={phoneOnly}>{budgetItemOf(rule)}</Box>}
                      {conflictOf(rule)}
                    </Flex>
                  </Table.RowHeaderCell>
                  <Table.Cell className={WIDE_ONLY} {...(rule.notes ? { title: rule.notes } : {})}>
                    <Flex direction="column" minWidth="0">
                      {rule.matching_text ? (
                        <Text weight="medium" className="break-words">
                          {rule.matching_text}
                        </Text>
                      ) : (
                        <Text color="gray">—</Text>
                      )}
                      {range && (
                        <Text color="gray" className={SMALL_TEXT}>
                          {range}
                        </Text>
                      )}
                    </Flex>
                  </Table.Cell>
                  {!scopeItem && <Table.Cell className={notPhone}>{budgetItemOf(rule)}</Table.Cell>}
                  <Table.Cell className={WIDE_ONLY}>{rule.merchant_name ? <Text>{rule.merchant_name}</Text> : <Text color="gray">—</Text>}</Table.Cell>
                  <Table.Cell className="whitespace-nowrap">
                    <MatchingRuleStatusBadge active={rule.is_active} />
                  </Table.Cell>
                  <ActionsCell>
                    <IconButton variant="ghost" color="gray" aria-label="Edit rule" title={`Edit rule: ${name}`} onClick={() => onEdit(rule)}>
                      <Pencil size={15} />
                    </IconButton>
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger>
                        <IconButton variant="ghost" color="gray" aria-label="More actions" title={`More for rule: ${name}`}>
                          <MoreHorizontal size={16} />
                        </IconButton>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Content align="end">
                        <DropdownMenu.Item onSelect={() => onEdit(rule)}>Edit rule</DropdownMenu.Item>
                        <DropdownMenu.Item onSelect={() => void toggleActive(rule)}>{rule.is_active ? 'Pause rule' : 'Resume rule'}</DropdownMenu.Item>
                        {reorder.available && (
                          <>
                            <DropdownMenu.Item disabled={!reorder.canMove(rule, -1)} onSelect={() => reorder.move(rule, -1)}>
                              Move up
                            </DropdownMenu.Item>
                            <DropdownMenu.Item disabled={!reorder.canMove(rule, 1)} onSelect={() => reorder.move(rule, 1)}>
                              Move down
                            </DropdownMenu.Item>
                          </>
                        )}
                        <DropdownMenu.Separator />
                        <DropdownMenu.Item color="red" onSelect={() => void handleDeleteRule(rule)}>
                          Delete rule
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Root>
                  </ActionsCell>
                </TableRow>
              );
            })}
          </Table.Body>
        </TableCard>
        </Box>
      </DetailLayout>

      <BudgetRuleDialog mode={editor} budgetItems={budgetItems} merchants={merchants} onClose={onCloseEditor} />
      <ConfirmationDialog {...dialogProps} />
    </>
  );
};

export default BudgetRulesManager;
