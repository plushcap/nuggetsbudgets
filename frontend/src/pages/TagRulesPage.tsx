import React from 'react';
import { Link as RouterLink, Route, Routes, useNavigate } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { Button, Callout, Flex, IconButton, Switch, Table, Text, Tooltip } from '@radix-ui/themes';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { TAG_RULE_PROBLEM_LABELS, tagRuleAppliesTo, tagRuleMode } from '@nuggets/shared';
import {
  useDeleteTagRuleMutation,
  useFetchAllTagRules,
  useReorderTagRulesMutation,
  useTagRulesQuery,
  useUpdateTagRuleMutation,
} from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import type { TagRule } from '../services/api/tagRules';
import PageContainer, { PageStack } from '../components/PageContainer';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import SectionCard from '../components/SectionCard';
import ConfirmationDialog from '../components/ConfirmationDialog';
import TableCard, { ActionsCell, ActionsHeaderCell, RowLink, TableRow } from '../components/TableCard';
import RuleTagBadge from '../components/tagRules/RuleTagBadge';
import { conditionsForWrite, namesDeletedRows } from '../components/tagRules/ruleDraft';
import {
  APPLIES_TO_LABELS,
  CATEGORY_FALLBACK,
  CATEGORY_MODE_HINTS,
  CATEGORY_ORDER_NOTE,
  CATEGORY_PERSON_WINS,
  MODE_HINTS,
  MODE_LABELS,
  ORDER_NOTE,
  describeGroup,
} from '../components/tagRules/ruleText';
import { ruleKindOf, rulePathsOf, type RuleKind } from '../components/tagRules/tagRulePaths';
import { TAKEN_OFF_STAYS_OFF } from '../components/tagRules/tagOrigin';
import NotFoundPage from './NotFoundPage';
import TagRuleEditorPage from './TagRuleEditorPage';
import { EMPTY_LIST } from '../utils/emptyList';
import { apiErrorMessage } from '../utils/errors';

/**
 * Settings → Tag rules (`/settings/tag-rules/*`): the ledger's rules that give tags in their order
 * (the list), a new rule (`…/add`, which may start from a row: `?budget_item=`, `?merchant=`) and
 * one rule's editor (`…/:uuid/edit`). Category rules have a page of their own (CategoryRulesPage).
 */
const TagRulesPage: React.FC = () => (
  <Routes>
    <Route index element={<RulesList kind="tag" />} />
    <Route path="add" element={<TagRuleEditorPage kind="tag" />} />
    <Route path=":uuid/edit" element={<TagRuleEditorPage kind="tag" />} />
    <Route path="*" element={<NotFoundPage />} />
  </Routes>
);

/** A rule as a write sends it back whole, with `changes` (the list's on/off switch): what it gives, its tag or its category. */
const ruleWrite = (rule: TagRule, changes: { is_active: boolean }) => ({
  name: rule.name,
  ...(rule.category ? { category_uuid: rule.category.uuid } : { tag_uuid: rule.tag?.uuid ?? null }),
  applies_to: rule.applies_to,
  mode: rule.mode,
  is_active: changes.is_active,
  conditions: conditionsForWrite(rule.conditions),
});

/** A count with its noun: "1 transaction", "12 budget items". */
const counted = (count: number, one: string, many: string): string => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** What carries the rule's tag (or category) because of it now. */
const tagged = (rule: TagRule): string => {
  const parts = [counted(rule.tagged.transactions, 'transaction', 'transactions')];
  if (rule.applies_to === tagRuleAppliesTo.enum.budget_items) parts.push(counted(rule.tagged.budget_items, 'budget item', 'budget items'));
  return parts.join(', ');
};

/** What a rules page says, for the rules giving tags and those giving categories. */
const KIND_TEXT: Record<
  RuleKind,
  { title: string; subtitle: string; empty: string; emptyDescription: string; target: string; given: string; didntLoad: string; loading: string }
> = {
  tag: {
    title: 'Tag rules',
    subtitle: 'Rules that tag transactions and budget items as they come in and change.',
    empty: 'No tag rules yet',
    emptyDescription: 'A rule tags what matches its conditions: a merchant’s transactions, a budget item and what is filed under it, an amount, a description.',
    target: 'Tag',
    given: 'Tagged now',
    didntLoad: 'The tag rules didn’t load.',
    loading: 'Loading tag rules…',
  },
  category: {
    title: 'Category rules',
    subtitle: 'Rules that give transactions their category as they come in and change.',
    empty: 'No category rules yet',
    emptyDescription: 'A rule gives a category to the transactions that match its conditions: a merchant’s, a budget item’s, an amount, a description.',
    target: 'Category',
    given: 'Given now',
    didntLoad: 'The category rules didn’t load.',
    loading: 'Loading category rules…',
  },
};

/** What the page says about how its rules work, a line each. */
const howItWorks = (kind: RuleKind): React.ReactNode[] =>
  kind === 'category'
    ? [
        CATEGORY_ORDER_NOTE,
        CATEGORY_PERSON_WINS,
        CATEGORY_FALLBACK,
        <>
          <Text weight="medium">{MODE_LABELS.two_way}:</Text> {CATEGORY_MODE_HINTS.two_way}
        </>,
        <>
          <Text weight="medium">{MODE_LABELS.one_way}:</Text> {CATEGORY_MODE_HINTS.one_way}
        </>,
      ]
    : [
        <>
          <Text weight="medium">{MODE_LABELS.two_way}:</Text> {MODE_HINTS.two_way}
        </>,
        <>
          <Text weight="medium">{MODE_LABELS.one_way}:</Text> {MODE_HINTS.one_way}
        </>,
        ORDER_NOTE,
        TAKEN_OFF_STAYS_OFF,
      ];

/**
 * The order PUT /tag-rules/order takes (every rule of the ledger, tag and category rules both)
 * with `moved` put where `other` is among the rules of its kind and `other` where it was: the
 * other kind's rules keep their places. Null when either isn't in the ledger's rules any more.
 */
export function swappedOrder(all: readonly TagRule[], kind: RuleKind, moved: string, other: string): string[] | null {
  const ofKind = all.filter((rule) => ruleKindOf(rule) === kind).map((rule) => rule.uuid);
  const from = ofKind.indexOf(moved);
  const to = ofKind.indexOf(other);
  if (from < 0 || to < 0) return null;
  ofKind[from] = other;
  ofKind[to] = moved;
  let next = 0;
  return all.map((rule) => (ruleKindOf(rule) === kind ? (ofKind[next++] ?? rule.uuid) : rule.uuid));
}

/**
 * One kind's rules in their order: each one's name and conditions, its tag (or category), kind,
 * mode, what it gives now, on or off, its place and delete. Moving a rule up or down moves it
 * among the rules of its kind; the ledger's order of every rule is what is sent.
 */
export const RulesList: React.FC<{ kind: RuleKind }> = ({ kind }) => {
  const navigate = useNavigate();
  const text = KIND_TEXT[kind];
  const paths = rulePathsOf(kind);
  const rulesQuery = useTagRulesQuery({ gives: kind }, { meta: { suppressErrorToast: true } });
  const rules = rulesQuery.data ?? EMPTY_LIST;
  const update = useUpdateTagRuleMutation();
  const reorder = useReorderTagRulesMutation();
  const remove = useDeleteTagRuleMutation();
  const fetchAll = useFetchAllTagRules();
  const { confirmAsync, dialogProps } = useConfirmation();

  const toggle = async (rule: TagRule, isActive: boolean) => {
    try {
      await update.mutateAsync({ uuid: rule.uuid, rule: ruleWrite(rule, { is_active: isActive }) });
      toast.success(isActive ? `“${rule.name}” is on` : `“${rule.name}” is off`);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Could not change the rule'));
    }
  };

  const move = async (at: number, by: -1 | 1) => {
    const moved = rules[at];
    const other = rules[at + by];
    if (!moved || !other) return;
    try {
      // The whole order as the server has it now: the other kind's rules aren't on this page.
      const order = swappedOrder(await fetchAll(), kind, moved.uuid, other.uuid);
      if (!order) {
        toast.error('The rules changed meanwhile: look at their order again.');
        void rulesQuery.refetch();
        return;
      }
      await reorder.mutateAsync(order);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Could not change the order'));
    }
  };

  const confirmDelete = async (rule: TagRule) => {
    const confirmed = await confirmAsync({
      title: `Delete “${rule.name}”?`,
      message:
        kind === 'category'
          ? rule.mode === tagRuleMode.enum.two_way
            ? `The transactions it gave their category (${tagged(rule)}) go to the next matching rule’s category, or their budget item’s. Categories chosen by hand stay.`
            : 'The categories it gave stay where they are: a one-way rule’s category is as if a person chose it.'
          : rule.mode === tagRuleMode.enum.two_way
            ? `Its tag comes off everything it tagged (${tagged(rule)}). Tags put on by hand stay.`
            : 'The tags it added stay where they are: a one-way rule’s tags are as if put on by hand.',
      confirmText: 'Delete rule',
      cancelText: 'Cancel',
      variant: 'danger',
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(rule.uuid);
      toast.success(`Deleted “${rule.name}”`);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Could not delete the rule'));
    }
  };

  const header = (
    <SettingsPageHeader
      eyebrow="Settings · This ledger"
      title={text.title}
      subtitle={text.subtitle}
      primaryAction={{ label: 'Add rule', icon: <Plus aria-hidden size={16} />, onClick: () => navigate(paths.add) }}
    />
  );

  if (rulesQuery.isLoading) {
    return (
      <PageContainer>
        {header}
        <PageLoader label={text.loading} />
      </PageContainer>
    );
  }

  if (rulesQuery.isError) {
    return (
      <PageContainer>
        <LoadError
          title={text.title}
          message={text.didntLoad}
          error={rulesQuery.error}
          onRetry={() => void rulesQuery.refetch()}
          retrying={rulesQuery.isRefetching}
        />
      </PageContainer>
    );
  }

  const busy = reorder.isPending;

  return (
    <PageContainer>
      {header}
      <PageStack>
        <SectionCard label={kind === 'category' ? 'How category rules work' : 'How tag rules work'} padded>
          <Flex direction="column" gap="2" asChild>
            <ul>
              {howItWorks(kind).map((line, at) => (
                <Text as="span" key={at} size="2" asChild>
                  <li>{line}</li>
                </Text>
              ))}
            </ul>
          </Flex>
        </SectionCard>

        <TableCard
          title="Rules"
          note={rules.length > 0 ? `${rules.length} ${rules.length === 1 ? 'rule' : 'rules'}, in order` : undefined}
          minWidth={kind === 'category' ? '760px' : '880px'}
          empty={
            rules.length === 0 ? (
              <EmptyState
                bare
                title={text.empty}
                description={text.emptyDescription}
                action={
                  <Button asChild>
                    <RouterLink to={paths.add}>Add rule</RouterLink>
                  </Button>
                }
              />
            ) : undefined
          }
        >
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell width="1%">Order</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Rule</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>{text.target}</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>{kind === 'category' ? 'Mode' : 'Tags'}</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>{text.given}</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>On</Table.ColumnHeaderCell>
              <ActionsHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rules.map((rule, at) => {
              const stale = namesDeletedRows(rule.conditions);
              const problemId = `tag-rule-problem-${rule.uuid}`;
              return (
                <TableRow key={rule.uuid}>
                  <Table.Cell>
                    <Text color="gray">{at + 1}</Text>
                  </Table.Cell>
                  <Table.RowHeaderCell>
                    <Flex direction="column" gap="1" minWidth="0">
                      <RowLink to={paths.edit(rule.uuid)}>{rule.name}</RowLink>
                      <Text size="1" color="gray">
                        {describeGroup(rule.conditions)}
                      </Text>
                      {rule.problem && (
                        <Callout.Root color="red" size="1" id={problemId}>
                          <Callout.Text>{TAG_RULE_PROBLEM_LABELS[rule.problem]} Edit it to choose another, then turn it on.</Callout.Text>
                        </Callout.Root>
                      )}
                    </Flex>
                  </Table.RowHeaderCell>
                  <Table.Cell>
                    <Flex direction="column" gap="1" align="start">
                      <RuleTagBadge rule={rule} />
                      {rule.tag?.report_root && (
                        <Text size="1" color="gray">
                          In the report root {rule.tag.report_root.name}: order counts
                        </Text>
                      )}
                    </Flex>
                  </Table.Cell>
                  <Table.Cell>
                    {kind === 'category' ? (
                      <Text size="2">{MODE_LABELS[rule.mode]}</Text>
                    ) : (
                      <Flex direction="column" gap="1">
                        <Text size="2">{APPLIES_TO_LABELS[rule.applies_to]}</Text>
                        <Text size="1" color="gray">
                          {MODE_LABELS[rule.mode]}
                        </Text>
                      </Flex>
                    )}
                  </Table.Cell>
                  <Table.Cell>
                    <Text size="2">{tagged(rule)}</Text>
                  </Table.Cell>
                  <Table.Cell>
                    <Switch
                      checked={rule.is_active}
                      disabled={stale || update.isPending}
                      onCheckedChange={(checked) => void toggle(rule, checked)}
                      aria-label={`${rule.name}: on`}
                      {...(rule.problem ? { 'aria-describedby': problemId } : {})}
                    />
                  </Table.Cell>
                  <ActionsCell>
                    <Tooltip content="Move up">
                      <IconButton
                        type="button"
                        size="1"
                        variant="ghost"
                        color="gray"
                        aria-label={`Move ${rule.name} up`}
                        disabled={at === 0 || busy}
                        onClick={() => void move(at, -1)}
                      >
                        <ArrowUp aria-hidden size={14} />
                      </IconButton>
                    </Tooltip>
                    <Tooltip content="Move down">
                      <IconButton
                        type="button"
                        size="1"
                        variant="ghost"
                        color="gray"
                        aria-label={`Move ${rule.name} down`}
                        disabled={at === rules.length - 1 || busy}
                        onClick={() => void move(at, 1)}
                      >
                        <ArrowDown aria-hidden size={14} />
                      </IconButton>
                    </Tooltip>
                    <Tooltip content="Delete">
                      <IconButton
                        type="button"
                        size="1"
                        variant="ghost"
                        color="red"
                        aria-label={`Delete ${rule.name}`}
                        onClick={() => void confirmDelete(rule)}
                      >
                        <Trash2 aria-hidden size={14} />
                      </IconButton>
                    </Tooltip>
                  </ActionsCell>
                </TableRow>
              );
            })}
          </Table.Body>
        </TableCard>
      </PageStack>
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

/** The tag rules' list (Settings → Tag rules). */
export const TagRulesList: React.FC = () => <RulesList kind="tag" />;

export default TagRulesPage;
