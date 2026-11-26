import {
  BUDGET_ITEM_RULE_FIELDS,
  TAG_RULE_FIELDS,
  TAG_RULE_FIELD_LABELS,
  TAG_RULE_MAX_DEPTH,
  TAG_RULE_MAX_LEAVES,
  tagRuleAppliesTo,
  tagRuleConditionsProblem,
  tagRuleTestSchema,
  type TagRuleAmountDirection,
  type TagRuleAppliesTo,
  type TagRuleConditionInput,
  type TagRuleConditionResponse,
  type TagRuleField,
  type TagRuleGroupInput,
  type TagRuleGroupResponse,
  type TagRuleMatch,
  type TagRuleReferenceField,
  type TagRuleTestInput,
  type TagRuleTextMethod,
} from '@nuggets/shared';

/**
 * A tag rule's conditions as its editor holds them: the API's tree (`TagRuleGroupInput`), each node
 * with a key of its own (React's, and the reducer's handle on it), a reference leaf with the rows it
 * named that were deleted since (which must be removed before the rule is saved) and the names the
 * server gave the rest, and an amount leaf with its bounds as the amount boxes read them.
 */

export interface DraftReferenceLeaf {
  key: string;
  field: TagRuleReferenceField;
  not: boolean;
  /** The rows chosen, by uuid. */
  uuids: string[];
  /** How many rows it named were deleted since: shown as "deleted" chips, to be removed. */
  deleted: number;
  /** The names the server gave the rows (a row the pickers don't list, an archived item, still shows its name). */
  names: Record<string, string>;
  /** A category leaf: a category named counts the categories under it, at any level. */
  subcategories: boolean;
}

export interface DraftAmountLeaf {
  key: string;
  field: 'amount';
  not: boolean;
  direction: TagRuleAmountDirection;
  /** Dollars, without a sign; null for no bound. */
  min: number | null;
  max: number | null;
  /** The box holds text that isn't an amount (CurrencyInput reports it as null). */
  minUnreadable: boolean;
  maxUnreadable: boolean;
}

export interface DraftTextLeaf {
  key: string;
  field: 'description';
  not: boolean;
  method: TagRuleTextMethod;
  text: string;
}

export type DraftLeaf = DraftReferenceLeaf | DraftAmountLeaf | DraftTextLeaf;

export interface DraftGroup {
  key: string;
  field: 'group';
  not: boolean;
  match: TagRuleMatch;
  conditions: DraftNode[];
}

export type DraftNode = DraftLeaf | DraftGroup;

let lastKey = 0;
const newKey = (): string => `condition-${++lastKey}`;

/** A new, empty condition comparing `field`. */
export function newLeaf(field: TagRuleField): DraftLeaf {
  if (field === 'amount') {
    return { key: newKey(), field, not: false, direction: 'spending', min: null, max: null, minUnreadable: false, maxUnreadable: false };
  }
  if (field === 'description') return { key: newKey(), field, not: false, method: 'contains', text: '' };
  return { key: newKey(), field, not: false, uuids: [], deleted: 0, names: {}, subcategories: true };
}

/** A group: all of `conditions` (none to start, for a new rule's top). */
export function newGroup(conditions: DraftNode[] = []): DraftGroup {
  return { key: newKey(), field: 'group', not: false, match: 'all', conditions };
}

/** A new rule's conditions: none, or the one row it starts from (`?merchant=`, `?budget_item=`). */
export function startingConditions(start?: { field: TagRuleReferenceField; uuid: string } | null): DraftGroup {
  if (!start) return newGroup();
  const leaf = newLeaf(start.field) as DraftReferenceLeaf;
  return newGroup([{ ...leaf, uuids: [start.uuid] }]);
}

/** A saved rule's conditions, as the editor holds them. */
export function draftFromConditions(group: TagRuleGroupResponse): DraftGroup {
  const node = (condition: TagRuleConditionResponse): DraftNode => {
    if (condition.field === 'group') {
      return { key: newKey(), field: 'group', not: condition.not, match: condition.match, conditions: condition.conditions.map(node) };
    }
    if (condition.field === 'amount') {
      return {
        key: newKey(),
        field: 'amount',
        not: condition.not,
        direction: condition.direction,
        min: condition.min === null ? null : Number(condition.min),
        max: condition.max === null ? null : Number(condition.max),
        minUnreadable: false,
        maxUnreadable: false,
      };
    }
    if (condition.field === 'description') {
      return { key: newKey(), field: 'description', not: condition.not, method: condition.method, text: condition.text };
    }
    const names: Record<string, string> = {};
    for (const reference of condition.references) {
      if (reference.uuid && reference.name) names[reference.uuid] = reference.name;
    }
    return {
      key: newKey(),
      field: condition.field,
      not: condition.not,
      uuids: [...condition.uuids],
      deleted: condition.references.filter((reference) => reference.uuid === null).length,
      names,
      subcategories: condition.subcategories,
    };
  };
  return { key: newKey(), field: 'group', not: group.not, match: group.match, conditions: group.conditions.map(node) };
}

/** A dollar amount as the API takes a bound: two decimals; null for none. */
const bound = (value: number | null): string | null => (value === null ? null : value.toFixed(2));

/** One condition (or group) as the API takes it. */
export function conditionToInput(condition: DraftNode): TagRuleConditionInput {
  switch (condition.field) {
    case 'group':
      return { field: 'group', not: condition.not, match: condition.match, conditions: condition.conditions.map(conditionToInput) };
    case 'amount':
      return { field: 'amount', not: condition.not, direction: condition.direction, min: bound(condition.min), max: bound(condition.max) };
    case 'description':
      return { field: 'description', not: condition.not, method: condition.method, text: condition.text };
    default:
      return { field: condition.field, not: condition.not, uuids: condition.uuids, subcategories: condition.subcategories };
  }
}

/** The conditions as the API takes them. */
export const draftToConditions = (group: DraftGroup): TagRuleGroupInput => conditionToInput(group) as TagRuleGroupInput;

/** A saved rule's conditions as a write takes them back: the rows still there (a toggle on the list sends the rule whole). */
export function conditionsForWrite(group: TagRuleGroupResponse): TagRuleGroupInput {
  return draftToConditions(draftFromConditions(group));
}

/** Whether a saved rule names a row that was deleted since. */
export function namesDeletedRows(group: TagRuleGroupResponse): boolean {
  return group.conditions.some((condition) =>
    condition.field === 'group' ? namesDeletedRows(condition) : 'references' in condition && condition.references.some((reference) => reference.uuid === null),
  );
}

// ---- Editing the tree -----------------------------------------------------------------------

export type DraftAction =
  /** The whole tree (a rule loaded, a start from the address). */
  | { type: 'reset'; root: DraftGroup }
  /** One node as changed (a leaf's choice, a group's match): `node.key` names it. */
  | { type: 'replace'; node: DraftNode }
  /** A new condition comparing `field`, last in the group. */
  | { type: 'addLeaf'; groupKey: string; field: TagRuleField }
  /** A new group in the group, with one condition comparing `field`. */
  | { type: 'addGroup'; groupKey: string; field: TagRuleField }
  /** A condition or a group taken out (a group left empty goes with it, the top one aside). */
  | { type: 'remove'; key: string }
  /** Every condition comparing a field outside `keep` taken out (a budget items rule's). */
  | { type: 'keepFields'; keep: readonly TagRuleField[] };

/** The group with every group under it left empty taken out. */
const pruned = (group: DraftGroup): DraftGroup => ({
  ...group,
  conditions: group.conditions
    .map((child) => (child.field === 'group' ? pruned(child) : child))
    .filter((child) => child.field !== 'group' || child.conditions.length > 0),
});

const mapGroups = (group: DraftGroup, change: (group: DraftGroup) => DraftGroup): DraftGroup =>
  change({ ...group, conditions: group.conditions.map((child) => (child.field === 'group' ? mapGroups(child, change) : child)) });

export function draftReducer(root: DraftGroup, action: DraftAction): DraftGroup {
  switch (action.type) {
    case 'reset':
      return action.root;
    case 'replace': {
      if (action.node.key === root.key && action.node.field === 'group') return action.node;
      const replace = (group: DraftGroup): DraftGroup => ({
        ...group,
        conditions: group.conditions.map((child) =>
          child.key === action.node.key ? action.node : child.field === 'group' ? replace(child) : child,
        ),
      });
      return replace(root);
    }
    case 'addLeaf':
      return mapGroups(root, (group) => (group.key === action.groupKey ? { ...group, conditions: [...group.conditions, newLeaf(action.field)] } : group));
    case 'addGroup':
      return mapGroups(root, (group) =>
        group.key === action.groupKey ? { ...group, conditions: [...group.conditions, newGroup([newLeaf(action.field)])] } : group,
      );
    case 'remove':
      return pruned(mapGroups(root, (group) => ({ ...group, conditions: group.conditions.filter((child) => child.key !== action.key) })));
    case 'keepFields':
      return pruned(
        mapGroups(root, (group) => ({
          ...group,
          conditions: group.conditions.filter((child) => child.field === 'group' || action.keep.includes(child.field)),
        })),
      );
  }
}

// ---- Reading the tree -----------------------------------------------------------------------

/** The fields a rule of this kind may compare, in the order the editor offers them. */
export const fieldsFor = (appliesTo: TagRuleAppliesTo): readonly TagRuleField[] =>
  appliesTo === tagRuleAppliesTo.enum.budget_items ? BUDGET_ITEM_RULE_FIELDS : TAG_RULE_FIELDS;

/** Every condition (not group) in the tree. */
export function leavesOf(group: DraftGroup): DraftLeaf[] {
  return group.conditions.flatMap((child) => (child.field === 'group' ? leavesOf(child) : [child]));
}

/** The conditions a rule of this kind can't compare (a budget items rule's account, merchant, amount and description). */
export const leavesOutside = (group: DraftGroup, appliesTo: TagRuleAppliesTo): DraftLeaf[] =>
  leavesOf(group).filter((leaf) => !fieldsFor(appliesTo).includes(leaf.field));

/** Whether a group at `depth` (the top is 1) may hold another group. */
export const mayNest = (depth: number): boolean => depth < TAG_RULE_MAX_DEPTH;

/** Whether the tree may take another condition. */
export const mayAddCondition = (group: DraftGroup): boolean => leavesOf(group).length < TAG_RULE_MAX_LEAVES;

/** A field's row in a sentence: "merchant", "budget item", "category" (a budget item's). */
export const fieldWord = (field: TagRuleField): string => (field === 'category' ? 'category' : TAG_RULE_FIELD_LABELS[field].toLowerCase());

/** More than one of a field's rows: "merchants", "categories". */
export const fieldWords = (field: TagRuleField): string => (field === 'category' ? 'categories' : `${fieldWord(field)}s`);

/** The largest amount bound the API takes: ten digits of dollars. */
const LARGEST_BOUND = 9_999_999_999.99;

// ---- Checking the tree ----------------------------------------------------------------------

export interface DraftProblem {
  message: string;
  /** Not finished yet (nothing chosen, no text): shown once a save is tried, not as it is typed. */
  incomplete: boolean;
}

export interface DraftCheck {
  /** Each node's own problem, by its key. */
  nodes: ReadonlyMap<string, DraftProblem>;
  /** The tree's as a whole (none, too many, too deep), when no node's explains it. */
  tree: DraftProblem | null;
  /** The body of POST /tag-rules/test, when the server would take the conditions; null otherwise. */
  test: TagRuleTestInput | null;
}

const one = (leaf: TagRuleConditionInput): TagRuleGroupInput => ({ field: 'group', not: false, match: 'all', conditions: [leaf] });

/** The node a zod issue's path points at (`conditions`, `conditions`, 0, `uuids` → the first condition). */
function nodeAt(root: DraftGroup, path: readonly PropertyKey[]): DraftNode {
  let node: DraftNode = root;
  let at = 1;
  while (node.field === 'group' && path[at] === 'conditions' && typeof path[at + 1] === 'number') {
    const child: DraftNode | undefined = node.conditions[path[at + 1] as number];
    if (!child) break;
    node = child;
    at += 2;
  }
  return node;
}

/**
 * What is wrong with the conditions, by node, and the body to test them with when nothing is: the
 * server's own checks (tagRuleTestSchema, which runs tagRuleConditionsProblem), run here first so a
 * draft the server would refuse is never sent, and the editor's (a deleted row still named, an
 * amount box that can't be read).
 */
export function checkDraft(root: DraftGroup, appliesTo: TagRuleAppliesTo): DraftCheck {
  const nodes = new Map<string, DraftProblem>();
  // What a condition's own check says, whether or not it is the condition's first problem: the
  // server's check of the whole tree names one of these, and it belongs to its condition.
  const explained = new Set<string>();
  const note = (key: string, message: string, incomplete = false) => {
    if (!nodes.has(key)) nodes.set(key, { message, incomplete });
  };
  const allowed = fieldsFor(appliesTo);

  for (const leaf of leavesOf(root)) {
    // The condition on its own, as the server reads it (its text as typed): a field this kind of
    // rule can't compare, bounds the wrong way round, a pattern the server won't run.
    const input = conditionToInput(leaf);
    const own = tagRuleConditionsProblem(one(input), appliesTo);
    if (own) explained.add(own);

    if (!allowed.includes(leaf.field)) {
      note(leaf.key, own ?? 'A rule for budget items compares only budget items and categories');
      continue;
    }
    if ('uuids' in leaf) {
      if (leaf.deleted > 0) note(leaf.key, `Remove the deleted ${leaf.deleted === 1 ? fieldWord(leaf.field) : fieldWords(leaf.field)} first`);
      else if (leaf.uuids.length === 0) note(leaf.key, `Choose at least one ${fieldWord(leaf.field)}`, true);
    } else if (leaf.field === 'amount') {
      const bounds = [leaf.min, leaf.max].filter((value): value is number => value !== null);
      if (leaf.minUnreadable || leaf.maxUnreadable) note(leaf.key, 'Enter an amount, or leave the box empty');
      else if (bounds.some((value) => value < 0)) note(leaf.key, 'An amount here has no sign: choose Money out or Money in instead');
      else if (bounds.some((value) => value > LARGEST_BOUND)) note(leaf.key, 'An amount here is at most 9,999,999,999.99');
      else if (bounds.length === 0 && leaf.direction === 'either') note(leaf.key, 'Choose money out or in, or enter an amount', true);
    } else if (leaf.text.trim() === '') {
      note(leaf.key, 'Enter the text to look for', true);
    }
    if (own) note(leaf.key, own);
  }

  const conditions = draftToConditions(root);
  const parsed = tagRuleTestSchema.safeParse({ applies_to: appliesTo, conditions });
  let tree: DraftProblem | null = null;
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const node = nodeAt(root, issue.path);
      if (node.key !== root.key) {
        note(node.key, issue.message);
      } else if (!tree && !explained.has(issue.message) && ![...nodes.values()].some((problem) => problem.message === issue.message)) {
        const empty = root.conditions.length === 0;
        tree = { message: empty ? 'Add a condition' : issue.message, incomplete: empty };
      }
    }
  }
  if (!tree && root.conditions.length === 0) tree = { message: 'Add a condition', incomplete: true };

  return { nodes, tree, test: parsed.success && nodes.size === 0 && !tree ? parsed.data : null };
}
