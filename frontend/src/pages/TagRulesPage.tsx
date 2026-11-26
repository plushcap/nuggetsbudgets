import React from 'react';
import { Link as RouterLink, Route, Routes, useNavigate } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { Button, Callout, Flex, IconButton, Switch, Table, Text, Tooltip } from '@radix-ui/themes';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { TAG_RULE_PROBLEM_LABELS, tagRuleAppliesTo, tagRuleMode } from '@nuggets/shared';
import {
  useDeleteTagRuleMutation,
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
import { APPLIES_TO_LABELS, MODE_HINTS, MODE_LABELS, ORDER_NOTE, describeGroup } from '../components/tagRules/ruleText';
import { tagRulePaths } from '../components/tagRules/tagRulePaths';
import { TAKEN_OFF_STAYS_OFF } from '../components/tagRules/tagOrigin';
import NotFoundPage from './NotFoundPage';
import TagRuleEditorPage from './TagRuleEditorPage';
import { EMPTY_LIST } from '../utils/emptyList';
import { apiErrorMessage } from '../utils/errors';

/**
 * Settings → Tag rules (`/settings/tag-rules/*`): the ledger's rules in their order (the list),
 * a new rule (`…/add`, which may start from a row: `?budget_item=`, `?merchant=`) and one rule's
 * editor (`…/:uuid/edit`).
 */
const TagRulesPage: React.FC = () => (
  <Routes>
    <Route index element={<TagRulesList />} />
    <Route path="add" element={<TagRuleEditorPage />} />
    <Route path=":uuid/edit" element={<TagRuleEditorPage />} />
    <Route path="*" element={<NotFoundPage />} />
  </Routes>
);

/** A rule as a write sends it back whole, with `changes` (the list's on/off switch). */
const ruleWrite = (rule: TagRule, changes: { is_active: boolean }) => ({
  name: rule.name,
  tag_uuid: rule.tag.uuid,
  applies_to: rule.applies_to,
  mode: rule.mode,
  is_active: changes.is_active,
  conditions: conditionsForWrite(rule.conditions),
});

/** A count with its noun: "1 transaction", "12 budget items". */
const counted = (count: number, one: string, many: string): string => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** What carries the rule's tag because of it now. */
const tagged = (rule: TagRule): string => {
  const parts = [counted(rule.tagged.transactions, 'transaction', 'transactions')];
  if (rule.applies_to === tagRuleAppliesTo.enum.budget_items) parts.push(counted(rule.tagged.budget_items, 'budget item', 'budget items'));
  return parts.join(', ');
};

/** The rules in their order: each one's name and conditions, tag, kind, mode, what it tags, on or off, its place and delete. */
export const TagRulesList: React.FC = () => {
  const navigate = useNavigate();
  const rulesQuery = useTagRulesQuery({}, { meta: { suppressErrorToast: true } });
  const rules = rulesQuery.data ?? EMPTY_LIST;
  const update = useUpdateTagRuleMutation();
  const reorder = useReorderTagRulesMutation();
  const remove = useDeleteTagRuleMutation();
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
    const order = rules.map((rule) => rule.uuid);
    const [moved] = order.splice(at, 1);
    if (!moved) return;
    order.splice(at + by, 0, moved);
    try {
      await reorder.mutateAsync(order);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Could not change the order'));
    }
  };

  const confirmDelete = async (rule: TagRule) => {
    const confirmed = await confirmAsync({
      title: `Delete “${rule.name}”?`,
      message:
        rule.mode === tagRuleMode.enum.two_way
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
      title="Tag rules"
      subtitle="Rules that tag transactions and budget items as they come in and change."
      primaryAction={{ label: 'Add rule', icon: <Plus aria-hidden size={16} />, onClick: () => navigate(tagRulePaths.add) }}
    />
  );

  if (rulesQuery.isLoading) {
    return (
      <PageContainer>
        {header}
        <PageLoader label="Loading tag rules…" />
      </PageContainer>
    );
  }

  if (rulesQuery.isError) {
    return (
      <PageContainer>
        <LoadError
          title="Tag rules"
          message="The tag rules didn’t load."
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
        <SectionCard label="How tag rules work" padded>
          <Flex direction="column" gap="2" asChild>
            <ul>
              {[
                <>
                  <Text weight="medium">{MODE_LABELS.two_way}:</Text> {MODE_HINTS.two_way}
                </>,
                <>
                  <Text weight="medium">{MODE_LABELS.one_way}:</Text> {MODE_HINTS.one_way}
                </>,
                ORDER_NOTE,
                TAKEN_OFF_STAYS_OFF,
              ].map((line, at) => (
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
          minWidth="880px"
          empty={
            rules.length === 0 ? (
              <EmptyState
                bare
                title="No tag rules yet"
                description="A rule tags what matches its conditions: a merchant’s transactions, a budget item and what is filed under it, an amount, a description."
                action={
                  <Button asChild>
                    <RouterLink to={tagRulePaths.add}>Add rule</RouterLink>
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
              <Table.ColumnHeaderCell>Tag</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Tags</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Tagged now</Table.ColumnHeaderCell>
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
                      <RowLink to={tagRulePaths.edit(rule.uuid)}>{rule.name}</RowLink>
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
                      <RuleTagBadge tag={rule.tag} />
                      {rule.tag.report_root && (
                        <Text size="1" color="gray">
                          In the report root {rule.tag.report_root.name}: order counts
                        </Text>
                      )}
                    </Flex>
                  </Table.Cell>
                  <Table.Cell>
                    <Flex direction="column" gap="1">
                      <Text size="2">{APPLIES_TO_LABELS[rule.applies_to]}</Text>
                      <Text size="1" color="gray">
                        {MODE_LABELS[rule.mode]}
                      </Text>
                    </Flex>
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

export default TagRulesPage;
