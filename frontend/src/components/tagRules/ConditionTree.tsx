import React from 'react';
import { Box, Button, DropdownMenu, Flex, IconButton, SegmentedControl, Select, Text, TextField, VisuallyHidden } from '@radix-ui/themes';
import { ChevronDown, Plus, Trash2 } from 'lucide-react';
import {
  TAG_RULE_AMOUNT_DIRECTIONS,
  TAG_RULE_AMOUNT_DIRECTION_LABELS,
  TAG_RULE_FIELD_LABELS,
  TAG_RULE_MAX_DEPTH,
  TAG_RULE_TEXT_METHODS,
  TAG_RULE_TEXT_METHOD_LABELS,
  tagRuleAmountDirection,
  tagRuleTextMethod,
  type TagRuleAppliesTo,
  type TagRuleField,
} from '@nuggets/shared';
import CurrencyInput from '../CurrencyInput';
import ReferenceField, { type RuleChoices } from './ReferenceField';
import {
  fieldsFor,
  fieldWord,
  mayAddCondition,
  mayNest,
  type DraftAction,
  type DraftAmountLeaf,
  type DraftCheck,
  type DraftGroup,
  type DraftLeaf,
  type DraftNode,
  type DraftTextLeaf,
} from './ruleDraft';
import { GROUP_CHOICES, GROUP_CHOICE_LABELS, groupChoice, groupOfChoice, type GroupChoice } from './ruleText';

/** "is" or "is not": a condition's `not`, as its select names it. */
const NEGATIONS = ['is', 'not'] as const;
type Negation = (typeof NEGATIONS)[number];
const NEGATION_LABELS: Record<Negation, string> = { is: 'is', not: 'is not' };

interface TreeContext {
  appliesTo: TagRuleAppliesTo;
  choices: RuleChoices;
  check: DraftCheck;
  /** Show the problems of what isn't finished yet (a save was tried). */
  showIncomplete: boolean;
  /** Whether the rule may take another condition (TAG_RULE_MAX_LEAVES). */
  canAdd: boolean;
  dispatch: React.Dispatch<DraftAction>;
}

/** A node's problem as shown: a wrong one always, an unfinished one once a save was tried. */
const shownProblem = (context: TreeContext, key: string): string | null => {
  const problem = context.check.nodes.get(key);
  if (!problem || (problem.incomplete && !context.showIncomplete)) return null;
  return problem.message;
};

/** The "Add a condition" and "Add a group" menus at a group's foot. */
const AddMenus: React.FC<{ group: DraftGroup; depth: number; context: TreeContext; label: string }> = ({ group, depth, context, label }) => {
  const fields = fieldsFor(context.appliesTo);
  const menu = (text: string, name: string, onPick: (field: TagRuleField) => void) => (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger disabled={!context.canAdd}>
        <Button type="button" size="2" variant="soft" color="gray" aria-label={name}>
          <Plus aria-hidden size={14} />
          {text}
          <ChevronDown aria-hidden size={14} />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start">
        {fields.map((field) => (
          <DropdownMenu.Item key={field} onSelect={() => onPick(field)}>
            {TAG_RULE_FIELD_LABELS[field]}
          </DropdownMenu.Item>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
  return (
    <Flex gap="2" wrap="wrap" align="center">
      {menu('Add a condition', `Add a condition to ${label}`, (field) => context.dispatch({ type: 'addLeaf', groupKey: group.key, field }))}
      {mayNest(depth) &&
        menu('Add a group', `Add a group to ${label}`, (field) => context.dispatch({ type: 'addGroup', groupKey: group.key, field }))}
      {!context.canAdd && (
        <Text size="1" color="gray">
          A rule has as many conditions as it can take.
        </Text>
      )}
    </Flex>
  );
};

/** An amount condition: money out, in or either, between two optional bounds without their sign. */
const AmountField: React.FC<{ leaf: DraftAmountLeaf; onChange: (leaf: DraftAmountLeaf) => void; name: string; describedBy?: string | undefined }> = ({
  leaf,
  onChange,
  name,
  describedBy,
}) => (
  <Flex direction="column" gap="2">
    <SegmentedControl.Root
      size="2"
      value={leaf.direction}
      onValueChange={(value) => onChange({ ...leaf, direction: tagRuleAmountDirection.parse(value) })}
      aria-label={`${name}: money out or in`}
    >
      {TAG_RULE_AMOUNT_DIRECTIONS.map((direction) => (
        <SegmentedControl.Item key={direction} value={direction}>
          {TAG_RULE_AMOUNT_DIRECTION_LABELS[direction]}
        </SegmentedControl.Item>
      ))}
    </SegmentedControl.Root>
    <Flex gap="2" align="start" wrap="wrap">
      <Box flexGrow="1" minWidth="140px">
        <CurrencyInput
          size="2"
          aria-label={`${name}: at least`}
          placeholder="At least"
          value={leaf.min}
          onChange={(min, unreadable) => onChange({ ...leaf, min, minUnreadable: unreadable })}
          {...(describedBy ? { 'aria-describedby': describedBy } : {})}
        />
      </Box>
      <Box flexGrow="1" minWidth="140px">
        <CurrencyInput
          size="2"
          aria-label={`${name}: at most`}
          placeholder="At most"
          value={leaf.max}
          onChange={(max, unreadable) => onChange({ ...leaf, max, maxUnreadable: unreadable })}
          {...(describedBy ? { 'aria-describedby': describedBy } : {})}
        />
      </Box>
    </Flex>
  </Flex>
);

/** A description condition: how the text is compared, and the text. */
const DescriptionField: React.FC<{ leaf: DraftTextLeaf; onChange: (leaf: DraftTextLeaf) => void; name: string; describedBy?: string | undefined }> = ({
  leaf,
  onChange,
  name,
  describedBy,
}) => (
  <Flex gap="2" align="start" wrap="wrap">
    <Select.Root size="2" value={leaf.method} onValueChange={(value) => onChange({ ...leaf, method: tagRuleTextMethod.parse(value) })}>
      <Select.Trigger aria-label={`${name}: how the text is compared`} />
      <Select.Content>
        {TAG_RULE_TEXT_METHODS.map((method) => (
          <Select.Item key={method} value={method}>
            {TAG_RULE_TEXT_METHOD_LABELS[method]}
          </Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
    <Flex direction="column" gap="1" flexGrow="1" minWidth="160px">
      <TextField.Root
        size="2"
        aria-label={`${name}: text`}
        placeholder={leaf.method === 'regex' ? 'A regular expression' : 'Text'}
        value={leaf.text}
        onChange={(event) => onChange({ ...leaf, text: event.target.value })}
        {...(describedBy ? { 'aria-describedby': describedBy, 'aria-invalid': true } : {})}
      />
    </Flex>
  </Flex>
);

/** One condition: what it compares, "is" or "is not", its value, its problem, and its remove button. */
const LeafEditor: React.FC<{ leaf: DraftLeaf; path: string; context: TreeContext }> = ({ leaf, path, context }) => {
  const label = TAG_RULE_FIELD_LABELS[leaf.field];
  const name = `Condition ${path}: ${label}`;
  const nameId = `tag-rule-condition-${leaf.key}`;
  const fullNameId = `${nameId}-name`;
  const problemId = `${nameId}-problem`;
  const problem = shownProblem(context, leaf.key);
  const describedBy = problem ? problemId : undefined;
  const outside = !fieldsFor(context.appliesTo).includes(leaf.field);
  const replace = (node: DraftLeaf) => context.dispatch({ type: 'replace', node });

  return (
    <Box
      role="group"
      aria-label={name}
      p="3"
      className={`rounded-[var(--radius-2)] border ${problem ? 'border-[var(--red-7)]' : 'border-[var(--hairline)]'}`}
    >
      <Flex direction="column" gap="2">
        <Flex align="center" gap="2" wrap="wrap">
          <Text id={nameId} weight="medium" size="2">
            {label}
          </Text>
          <VisuallyHidden id={fullNameId}>{name}</VisuallyHidden>
          <Select.Root size="1" value={leaf.not ? 'not' : 'is'} onValueChange={(value) => replace({ ...leaf, not: value === 'not' })}>
            <Select.Trigger aria-label={`${name}: is or is not`} />
            <Select.Content>
              {NEGATIONS.map((negation) => (
                <Select.Item key={negation} value={negation}>
                  {NEGATION_LABELS[negation]}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
          <Box flexGrow="1" />
          <IconButton
            type="button"
            size="1"
            variant="ghost"
            color="gray"
            aria-label={`Remove condition ${path} (${fieldWord(leaf.field)})`}
            onClick={() => context.dispatch({ type: 'remove', key: leaf.key })}
          >
            <Trash2 aria-hidden size={14} />
          </IconButton>
        </Flex>
        {'uuids' in leaf ? (
          <ReferenceField
            leaf={leaf}
            onChange={replace}
            choices={context.choices}
            labelledBy={fullNameId}
            conditionName={name}
            describedBy={describedBy}
          />
        ) : leaf.field === 'amount' ? (
          <AmountField leaf={leaf} onChange={replace} name={name} describedBy={describedBy} />
        ) : (
          <DescriptionField leaf={leaf} onChange={replace} name={name} describedBy={describedBy} />
        )}
        {problem && (
          <Text as="p" id={problemId} size="1" color="red">
            {problem}
            {outside && ': remove this condition, or make the rule one for transactions.'}
          </Text>
        )}
      </Flex>
    </Box>
  );
};

/** A group: all, any, none or not all of its conditions, each listed, and the menus that add more. */
const GroupEditor: React.FC<{ group: DraftGroup; depth: number; path: string; context: TreeContext }> = ({ group, depth, path, context }) => {
  const top = depth === 1;
  const label = top ? 'the rule' : `group ${path}`;
  const problem = shownProblem(context, group.key);
  return (
    <Flex
      direction="column"
      gap="3"
      role="group"
      aria-label={top ? 'Conditions' : `Group ${path}`}
      {...(top ? {} : { p: '3', className: 'rounded-[var(--radius-3)] border border-dashed border-[var(--gray-7)] bg-[var(--gray-a2)]' })}
    >
      <Flex align="center" gap="2" wrap="wrap">
        <Text size="2" color="gray">
          {top ? 'Tag what matches' : 'Matches'}
        </Text>
        <Select.Root
          size="2"
          value={groupChoice(group)}
          onValueChange={(value) => {
            const choice = GROUP_CHOICES.find((c) => c === value) as GroupChoice | undefined;
            if (choice) context.dispatch({ type: 'replace', node: { ...group, ...groupOfChoice(choice) } });
          }}
        >
          <Select.Trigger aria-label={top ? 'How the conditions combine' : `How group ${path} combines`} />
          <Select.Content>
            {GROUP_CHOICES.map((choice) => (
              <Select.Item key={choice} value={choice}>
                {GROUP_CHOICE_LABELS[choice]}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
        {!top && (
          <>
            <Box flexGrow="1" />
            <IconButton
              type="button"
              size="1"
              variant="ghost"
              color="gray"
              aria-label={`Remove group ${path}`}
              onClick={() => context.dispatch({ type: 'remove', key: group.key })}
            >
              <Trash2 aria-hidden size={14} />
            </IconButton>
          </>
        )}
      </Flex>
      {group.conditions.map((child: DraftNode, at) => {
        const childPath = top ? `${at + 1}` : `${path}.${at + 1}`;
        return child.field === 'group' ? (
          <GroupEditor key={child.key} group={child} depth={depth + 1} path={childPath} context={context} />
        ) : (
          <LeafEditor key={child.key} leaf={child} path={childPath} context={context} />
        );
      })}
      {problem && (
        <Text as="p" size="1" color="red">
          {problem}
        </Text>
      )}
      <AddMenus group={group} depth={depth} context={context} label={label} />
    </Flex>
  );
};

export interface ConditionTreeProps {
  root: DraftGroup;
  appliesTo: TagRuleAppliesTo;
  choices: RuleChoices;
  check: DraftCheck;
  showIncomplete: boolean;
  dispatch: React.Dispatch<DraftAction>;
}

/**
 * The condition tree builder: the top group (all, any, none or not all of its conditions), its
 * conditions and groups nested up to TAG_RULE_MAX_DEPTH deep, each condition with "is" or "is
 * not", its value and a remove button. Only the fields the rule's kind compares are offered.
 */
const ConditionTree: React.FC<ConditionTreeProps> = ({ root, appliesTo, choices, check, showIncomplete, dispatch }) => {
  const context: TreeContext = { appliesTo, choices, check, showIncomplete, dispatch, canAdd: mayAddCondition(root) };
  const treeProblem = check.tree && (!check.tree.incomplete || showIncomplete) ? check.tree.message : null;
  return (
    <Flex direction="column" gap="3" gridColumn="1 / -1">
      <GroupEditor group={root} depth={1} path="" context={context} />
      {treeProblem && (
        <Text as="p" size="2" color="red" role="alert">
          {treeProblem}
        </Text>
      )}
      <Text size="1" color="gray">
        Groups nest up to {TAG_RULE_MAX_DEPTH} deep, the top one counted.
      </Text>
    </Flex>
  );
};

export default ConditionTree;
