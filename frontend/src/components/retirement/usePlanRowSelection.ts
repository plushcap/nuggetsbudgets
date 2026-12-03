import { useState } from 'react';

/** Whether every one of some rows is selected, some of them, or none. */
export type SelectionChecked = boolean | 'indeterminate';

/**
 * A retirement tab's rows selected for a change to several at once, and whether the dialog for
 * that change is open. The selection is the plan's: another plan starts with nothing selected
 * (the tab stays mounted while its model loads). `rows` are the rows the plan lists now, in the
 * table's order, and `selectedRows` the selected ones among them; the dialog closes when none of
 * them is left (a refetch without them), rather than open again on the next selection.
 */
export function usePlanRowSelection<Row>(planUuid: string, rows: readonly Row[], uuidOf: (row: Row) => string) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selectionPlan, setSelectionPlan] = useState(planUuid);
  if (selectionPlan !== planUuid) {
    setSelectionPlan(planUuid);
    setSelected(new Set());
    setDialogOpen(false);
  }
  const selectedRows = rows.filter((row) => selected.has(uuidOf(row)));
  if (dialogOpen && selectedRows.length === 0) setDialogOpen(false);
  const clear = () => setSelected(new Set());
  /** Add the rows to the selection, or take them out when every one is in it already. */
  const toggle = (uuids: readonly string[]) =>
    setSelected((current) => {
      const next = new Set(current);
      const all = uuids.every((uuid) => current.has(uuid));
      for (const uuid of uuids) {
        if (all) next.delete(uuid);
        else next.add(uuid);
      }
      return next;
    });
  /** A checkbox's state for these rows: checked when all are selected, indeterminate when some are. */
  const checkedOf = (uuids: readonly string[]): SelectionChecked => {
    const count = uuids.filter((uuid) => selected.has(uuid)).length;
    return count === 0 ? false : count === uuids.length ? true : 'indeterminate';
  };
  return { selected, selectedRows, dialogOpen, setDialogOpen, clear, toggle, checkedOf };
}
