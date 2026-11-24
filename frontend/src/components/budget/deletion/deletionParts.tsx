import React from 'react';
import { Text, VisuallyHidden } from '@radix-ui/themes';
import { MAX_BUDGET_ITEMS_PER_DELETE, budgetItemStatus, sameBudgetItemKind, type BudgetItemDeletionReportItem } from '@nuggets/shared';
import { API_BASE_URL, type BudgetItem } from '../../../services/api';
import { ledgerMoney } from '../../LedgerMoneyFormat';

export type DeletionItem = BudgetItemDeletionReportItem;

/** "1 transaction", "3 transactions". */
export const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** The names joined as a sentence says them: "A", "A and B", "A, B and C". */
export const joinNames = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** An item's kind in words, as the pickers that take only its kind say it: "Expense · Monthly · rolls over". */
export const kindWords = (kind: DeletionItem['kind']): string =>
  [kind.expense_type ?? 'No type', kind.type ?? 'no budget type', kind.rollover ? 'rolls over' : 'doesn’t roll over'].join(' · ');

/**
 * The items a fix may move an item's transactions, balance or budget moves to: the ones of its
 * own kind (the same expense_type, type and rollover: the server refuses any other, 409
 * BUDGET_ITEM_KIND_MISMATCH), not archived, not itself, and none of `excluded` (the other items
 * being deleted, which would only take the problem with them; a budget move's other side).
 */
export function sameKindTargets(items: readonly BudgetItem[], item: DeletionItem, excluded: readonly string[]): BudgetItem[] {
  return items.filter((candidate) =>
    candidate.uuid !== item.uuid
    && candidate.status !== budgetItemStatus.enum.archived
    && !excluded.includes(candidate.uuid)
    && sameBudgetItemKind(item.kind, candidate));
}

/** The items an attachment may move to: any but itself and the others being deleted (an attachment counts in no figure). */
export function attachmentTargets(items: readonly BudgetItem[], item: DeletionItem, excluded: readonly string[]): BudgetItem[] {
  return items.filter((candidate) => candidate.uuid !== item.uuid && candidate.status !== budgetItemStatus.enum.archived && !excluded.includes(candidate.uuid));
}

/** A figure before and after a change: "$300.00 → $0.00", read as "$300.00 to $0.00". */
export const BeforeAfter: React.FC<{ value: { before: number; after: number } }> = ({ value }) => (
  <Text as="span" className="tabular-nums whitespace-nowrap">
    {ledgerMoney(value.before)}
    <Text as="span" color="gray" aria-hidden="true">{' → '}</Text>
    <VisuallyHidden>{' to '}</VisuallyHidden>
    {ledgerMoney(value.after)}
  </Text>
);

/** An attachment's file, opened as the attachment cards open one. */
export const attachmentHref = (uuid: string): string => `${API_BASE_URL}/attachments/file/${encodeURIComponent(uuid)}`;

/** A budget move as this item's side of it reads: "$50.00 from Dining", "$20.00 to Gifts". */
export const moveWords = (move: DeletionItem['blockers']['moves'][number]): string =>
  `${ledgerMoney(move.amount)} ${move.direction === 'in' ? 'from' : 'to'} ${move.other_item.name}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The budget items a delete page's address names (`items=<uuid>,<uuid>`): each once, at most the most one delete takes. */
export function itemsFromParam(value: string | null): string[] {
  const uuids = (value ?? '').split(',').map((part) => part.trim().toLowerCase()).filter((part) => UUID.test(part));
  return [...new Set(uuids)].slice(0, MAX_BUDGET_ITEMS_PER_DELETE);
}

/** The delete page for these budget items. */
export const deletePageHref = (uuids: readonly string[]): string => `/budget-items/delete?items=${uuids.join(',')}`;
