import type { RetirementModelSpendingItem, RetirementModelSpendingMeta } from '@nuggets/shared';

/**
 * The Spending tab's items by category: each top-level category, with the items in it directly
 * and then each of its subcategories' items; the items without a category last, as
 * "Uncategorized". Subtotals add each line's figure today and at retirement, essential and
 * optional apart.
 */

/** What a group's heading says of the items without a category. */
export const UNCATEGORIZED = 'Uncategorized';

/** The items of one subcategory, or (`name` null) the items in the top-level category itself. */
export interface SpendingSubgroup {
  key: string;
  /** The subcategory's name; null for the items in the top-level category itself. */
  name: string | null;
  items: RetirementModelSpendingMeta[];
}

/** A top-level category (or Uncategorized) and its items, by subcategory. */
export interface SpendingGroup {
  key: string;
  name: string;
  uncategorized: boolean;
  subgroups: SpendingSubgroup[];
  /** Every item of the group, in the order shown. */
  items: RetirementModelSpendingMeta[];
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });

/**
 * The items grouped by category › subcategory. A group is keyed by its top-level category's uuid
 * (two categories may share a name only under different parents, so a name can't key a subgroup
 * across groups). Groups by name, Uncategorized last; in each, the items in the category itself
 * first, then its subcategories by name; the items keep the order given within each.
 */
export function spendingGroups(spending: readonly RetirementModelSpendingMeta[]): SpendingGroup[] {
  const groups = new Map<string, { name: string; uncategorized: boolean; subgroups: Map<string, SpendingSubgroup> }>();
  for (const meta of spending) {
    const sub = meta.parent_category_uuid != null;
    const topUuid = sub ? meta.parent_category_uuid : (meta.category_uuid ?? null);
    const topName = sub ? (meta.parent_category_name ?? '') : (meta.category_name ?? null);
    // By uuid; by name only for an answer without one (an older server's).
    const groupKey = topUuid ?? (topName === null ? 'uncategorized' : `name:${topName}`);
    let group = groups.get(groupKey);
    if (!group) {
      group = { name: topName ?? UNCATEGORIZED, uncategorized: topUuid === null && topName === null, subgroups: new Map() };
      groups.set(groupKey, group);
    }
    const subKey = sub ? (meta.category_uuid ?? `name:${meta.category_name ?? ''}`) : '';
    let subgroup = group.subgroups.get(subKey);
    if (!subgroup) {
      subgroup = { key: `${groupKey}:${subKey}`, name: sub ? (meta.category_name ?? '') : null, items: [] };
      group.subgroups.set(subKey, subgroup);
    }
    subgroup.items.push(meta);
  }
  return [...groups.entries()]
    .map(([key, group]) => {
      const subgroups = [...group.subgroups.values()].sort((a, b) => (a.name === null ? -1 : b.name === null ? 1 : byName(a.name, b.name)));
      return { key, name: group.name, uncategorized: group.uncategorized, subgroups, items: subgroups.flatMap((s) => s.items) };
    })
    .sort((a, b) => (a.uncategorized !== b.uncategorized ? (a.uncategorized ? 1 : -1) : byName(a.name, b.name)));
}

/** A set of lines' figures a month, in cents: today and at retirement, all, essential and optional. */
export interface SpendingTotals {
  today: number;
  essentialToday: number;
  optionalToday: number;
  retired: number;
  essentialRetired: number;
  optionalRetired: number;
}

/**
 * A line's figure today, as the "Spending today" band counts it: its monthly figure, unless it is
 * left out of the plan or starts later (not spent yet).
 */
export const todayCents = (item: RetirementModelSpendingItem | undefined): number =>
  !item || item.fate === 'excluded' || item.fate === 'starts' ? 0 : item.monthly_cents;

/** The totals of the items `uuids` names: `lineOf` gives each one's line, `atRetirement` its figure then (spendingAtRetirementCents). */
export function spendingTotals(
  uuids: readonly string[],
  lineOf: ReadonlyMap<string, RetirementModelSpendingItem>,
  atRetirement: ReadonlyMap<string, number>,
): SpendingTotals {
  const totals: SpendingTotals = { today: 0, essentialToday: 0, optionalToday: 0, retired: 0, essentialRetired: 0, optionalRetired: 0 };
  for (const uuid of uuids) {
    const line = lineOf.get(uuid);
    const today = todayCents(line);
    const retired = atRetirement.get(uuid) ?? 0;
    totals.today += today;
    totals.retired += retired;
    if (line?.essential) {
      totals.essentialToday += today;
      totals.essentialRetired += retired;
    } else {
      totals.optionalToday += today;
      totals.optionalRetired += retired;
    }
  }
  return totals;
}
