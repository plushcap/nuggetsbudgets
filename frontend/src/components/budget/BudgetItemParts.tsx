import React from 'react';
import { Badge, Button, Text, TextField } from '@radix-ui/themes';
import type { BudgetPeriodItem } from '../../services/api';
import { formatCalendarDate } from '../../utils/dateUtils';
import { focusOnMount } from '../../utils/focusOnMount';
import { budgetItemStatus } from '@nuggets/shared';
import ProgressBar from '../ProgressBar';
import StatusDot from '../StatusDot';
import { cx } from '../templateStyles';
import { budgetEditLabel } from './budgetEditLabel';
import { budgetBar, envelopeTarget, rowKind, statusWord, styledAmount, type BudgetStatus } from './budgetFigures';
import type { InlineBudgetEdit } from './useInlineBudgetEdit';

/**
 * The pieces every line of the Budget page's list is built from: the columns, an item's status,
 * its notes, its bar and its editable budget. The wide list's rows and the phone's use the same.
 */

/**
 * The wide list's columns: the item, then Planned, Actual and Remaining, then the row's actions.
 * The headings, each group's totals and every row are grids of these, so a figure sits under
 * its heading whatever the line. The tracks' widths and the gap between them are the list's own
 * (WIDE_LIST_TRACKS): the design's 120px figures, 92px of actions and 16px between, in a card
 * with the room for them.
 */
export const BUDGET_COLUMNS = 'minmax(0, 1fr) repeat(3, var(--budget-figure-column, 120px)) var(--budget-actions-column, 92px)';
export const BUDGET_COLUMN_GAP = 'var(--budget-column-gap, 16px)';

/** The phone list's columns: the item, then what it has left and its menu. */
export const BUDGET_PHONE_COLUMNS = 'minmax(0, 1fr) auto';

/**
 * Which list shows: the phone's rows until the list's card is 620px wide, the wide grid from
 * there (the card is the container, so a narrow column beside the page's side panel counts as
 * narrow too). jsdom applies no CSS, so both are in the document in a test.
 */
export const PHONE_LIST_ONLY = '@min-[620px]:hidden';
export const WIDE_LIST_ONLY = 'hidden @min-[620px]:block';

/**
 * The wide list's tracks, by its card's width: tighter ones (104px figures, 84px of actions,
 * 12px between) until the card is the design's 740px, so that beside the side panel on a
 * laptop (a 1280px or 1366px screen) an item's name keeps the room the figures don't need.
 */
export const WIDE_LIST_TRACKS = cx(
  '[--budget-figure-column:calc(104px*var(--scaling))] [--budget-actions-column:calc(84px*var(--scaling))] [--budget-column-gap:calc(12px*var(--scaling))]',
  '@min-[740px]:[--budget-figure-column:calc(120px*var(--scaling))] @min-[740px]:[--budget-actions-column:calc(92px*var(--scaling))] @min-[740px]:[--budget-column-gap:calc(16px*var(--scaling))]',
);

/** Where the item stands, as a dot and a word ("On track", "Paid", "Over"). */
export const BudgetStatusWord: React.FC<{ status: BudgetStatus; item?: Pick<BudgetPeriodItem, 'subtype'> }> = ({ status, item }) => {
  const word = statusWord(status, item);
  return <StatusDot tone={word.tone}>{word.label}</StatusDot>;
};

/**
 * What stands beside an item's name: Archived, a goal's target date, an envelope's savings
 * against its target, each only when the item has it.
 */
export const BudgetItemNotes: React.FC<{ item: BudgetPeriodItem }> = ({ item }) => {
  const target = envelopeTarget(item);
  return (
    <>
      {item.status === budgetItemStatus.enum.archived && <Badge color="gray" size="1">Archived</Badge>}
      {rowKind(item) === 'goal' && item.goal_target_date && (
        <Text color="gray" className="note-text whitespace-nowrap">
          Target {formatCalendarDate(item.goal_target_date, undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
        </Text>
      )}
      {target && (
        <Text color="gray" className="note-text whitespace-nowrap">
          {`${target.saved} of ${target.target} · ${target.percent}%`}
        </Text>
      )}
    </>
  );
};

/** The thin bar under an item's row (budgetBar says what it measures for each kind of item). */
export const BudgetItemBar: React.FC<{ item: BudgetPeriodItem; budget: number; status: BudgetStatus }> = ({ item, budget, status }) => {
  const bar = budgetBar(item, budget, status);
  return <ProgressBar size="1" value={bar.percent} tone={bar.tone} over={bar.over} label={item.budget_item_name} />;
};

/**
 * The item's budget, a button that opens it for editing in place (named for the item), or the
 * open field. In the wide list it fills its column, its figure at the column's right edge; in
 * the phone list (`inline`) it sits in a line of text.
 */
export const BudgetAmountField: React.FC<{
  item: BudgetPeriodItem;
  edit: InlineBudgetEdit;
  /** The field's id, unique on the page (both lists are in the document). */
  fieldId: string;
  inline?: boolean;
  /** The period is closed: the budget shows as a figure, with nothing to press. */
  readOnly?: boolean;
}> = ({ item, edit, fieldId, inline = false, readOnly = false }) => {
  if (readOnly) {
    const amount = styledAmount(edit.budgetOf(item));
    return (
      <Text size="2" className={cx('tabular-nums', inline ? 'note-text' : 'w-full text-right', amount.className)}>
        {amount.text}
      </Text>
    );
  }
  if (edit.isEditing(item)) {
    return (
      <TextField.Root
        // The phone's field is a finger's target, as its card's was; the wide list's fits its row.
        size={inline ? '2' : '1'}
        type="text"
        id={fieldId}
        name={fieldId}
        aria-label={`Budget for ${item.budget_item_name}`}
        placeholder="0"
        value={edit.editingValue(item)}
        onChange={(e) => edit.change(item, e)}
        onKeyDown={(e) => edit.keyDown(item, e)}
        onBlur={() => edit.blur(item)}
        className={inline ? 'w-28 text-right' : 'w-full text-right'}
        ref={focusOnMount}
      >
        <TextField.Slot>$</TextField.Slot>
      </TextField.Root>
    );
  }
  const amount = styledAmount(edit.budgetOf(item));
  return (
    <Button
      variant="ghost"
      color="gray"
      size="2"
      title="Edit budget"
      onClick={() => edit.startEdit(item)}
      aria-label={budgetEditLabel(item.budget_item_name, amount.text)}
      // A ghost button's padding hangs outside its box: filling the column and ending its
      // content there puts the figure at the column's right edge, as the heading and totals are.
      className={cx('font-normal tabular-nums', inline ? 'note-text' : 'w-full justify-end', amount.className)}
    >
      {amount.text}
    </Button>
  );
};
