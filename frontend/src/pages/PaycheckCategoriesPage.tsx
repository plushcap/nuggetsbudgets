import React, { useMemo, useState } from 'react';
import { Badge, DropdownMenu, Flex, IconButton, Table, Text } from '@radix-ui/themes';
import { CornerDownRight, MoreHorizontal, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { isTreatedGroup, type PaycheckCategoryNode } from '@nuggets/shared';
import { useAuth } from '../contexts/AuthContext';
import { useDeletePaycheckCategoryMutation, usePaycheckCategoriesQuery } from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import { EMPTY_LIST } from '../utils/emptyList';
import { logger } from '../utils/logger';
import { PAYCHECK_GROUPS, categoryChoice, treatmentLabel } from '../utils/paychecks';
import PageContainer, { PageStack } from '../components/PageContainer';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import Notice from '../components/Notice';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../components/TableCard';
import ConfirmationDialog from '../components/ConfirmationDialog';
import { SMALL_TEXT } from '../components/templateStyles';
import {
  MergeCategoryDialog,
  MoveDetailDialog,
  PaycheckCategoryDialog,
  categoryRefusalMessage,
  parentOf,
  type CategoryDialogMode,
} from '../components/paychecks/PaycheckCategoryDialogs';

const linesWords = (count: number) => `${count} ${count === 1 ? 'line' : 'lines'}`;

/** A node's treatment as the table says it: its own, its type's ("from its type"), and whether the type fixes it. */
function treatmentText(node: PaycheckCategoryNode): string {
  if (!isTreatedGroup(node.line_group)) return '—';
  const words = treatmentLabel(node.effective_treatment);
  if (node.level === 'detail' && node.tax_treatment === null) return `${words} (its category’s)`;
  return node.treatment_fixed ? `${words}, fixed` : words;
}

/**
 * Settings → Paycheck categories: the tree every paycheck line is filed under, by group. The
 * built-in types are the app's (their meaning is what the reports and the retirement plan read):
 * they can't be renamed, moved or deleted, but take details under them. The ledger's own types
 * and details can be renamed, given a treatment, moved (a detail, to another type of its group),
 * merged into another category of the group, and deleted while nothing is filed under them.
 * Changing the tree is for the ledger's admins; members see it as it is.
 */
const PaycheckCategoriesPage: React.FC = () => {
  const { tenantRole, orgRole, isDeploymentAdmin } = useAuth();
  const canEdit = tenantRole === 'admin' || orgRole === 'admin' || isDeploymentAdmin;
  const query = usePaycheckCategoriesQuery();
  const nodes = query.data ?? EMPTY_LIST;
  const deleteMutation = useDeletePaycheckCategoryMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [dialog, setDialog] = useState<CategoryDialogMode | null>(null);
  const [moving, setMoving] = useState<PaycheckCategoryNode | null>(null);
  const [merging, setMerging] = useState<PaycheckCategoryNode | null>(null);

  const byGroup = useMemo(() => PAYCHECK_GROUPS.map(({ group, name }) => ({ group, name, nodes: nodes.filter((node) => node.line_group === group) })), [nodes]);
  const detailsOf = (node: PaycheckCategoryNode) => nodes.filter((other) => other.level === 'detail' && parentOf(other, nodes) === node);

  const requestDelete = async (node: PaycheckCategoryNode) => {
    const details = node.level === 'type' ? detailsOf(node) : [];
    if (details.length > 0 || node.line_count > 0) {
      await confirmAsync({
        title: `“${node.name}” can’t be deleted yet`,
        message:
          details.length > 0
            ? 'It has subcategories: delete them, or move them under another category, first.'
            : `${linesWords(node.line_count)} ${node.line_count === 1 ? 'is' : 'are'} filed under it. Merge it into another category of its group instead: its lines move there.`,
        ...(details.length > 0 ? { details: details.map((detail) => detail.name) } : {}),
        confirmText: 'OK',
        variant: 'info',
      });
      return;
    }
    const confirmed = await confirmAsync({
      title: 'Delete category',
      message: `Delete “${node.name}”? Nothing is filed under it.`,
      confirmText: 'Delete',
      variant: 'danger',
      icon: <Trash2 size={24} />,
    });
    if (!confirmed || !node.uuid) return;
    try {
      await deleteMutation.mutateAsync(node.uuid);
      toast.success(`${node.name} deleted`);
    } catch (error) {
      logger.error({ err: error, uuid: node.uuid }, 'Failed to delete paycheck category');
      toast.error(categoryRefusalMessage(error, 'Failed to delete the category'));
      void query.refetch();
    }
  };

  // A category with subcategories isn't merged (the server refuses it): they move, merge or go first.
  const requestMerge = async (node: PaycheckCategoryNode) => {
    const details = node.level === 'type' ? detailsOf(node) : [];
    if (details.length === 0) {
      setMerging(node);
      return;
    }
    await confirmAsync({
      title: `“${node.name}” can’t be merged yet`,
      message: 'It has subcategories, which would be left without it. Move them under another category, or merge or delete them, first.',
      details: details.map((detail) => detail.name),
      confirmText: 'OK',
      variant: 'info',
    });
  };

  const header = (
    <SettingsPageHeader
      eyebrow="Settings · This ledger"
      title="Paycheck categories"
      subtitle="What each paycheck line is: its group, its category and, if you like, a subcategory. Totals add up across people and employers by them."
      {...(canEdit ? { primaryAction: { label: 'Add category', onClick: () => setDialog({ kind: 'add-type' }) } } : {})}
    />
  );

  if (query.isError && !query.data) {
    return (
      <LoadError
        title="Couldn’t load the paycheck categories"
        message="The server didn’t answer, or failed to. Try again in a moment."
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }

  return (
    <PageContainer>
      {header}
      {query.isLoading ? (
        <PageLoader label="Loading paycheck categories" />
      ) : (
        <PageStack>
          <Notice title="Groups, categories and subcategories">
            The group decides how a line counts: earnings add up to gross pay, taxes and the deduction groups come off it to make net pay, and
            employer-paid lines count toward neither. Built-in categories are the app&apos;s and keep their names; add subcategories under them
            (Medical › Anthem PPO), or categories of your own.
            {!canEdit && ' Only ledger admins can change the categories.'}
          </Notice>

          {byGroup.map(({ group, name, nodes: groupNodes }) => (
            <TableCard key={group} title={name} minWidth="0">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Category</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell className="max-sm:hidden">Treatment</Table.ColumnHeaderCell>
                  <MoneyHeaderCell>Lines</MoneyHeaderCell>
                  {canEdit && <ActionsHeaderCell />}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {groupNodes.map((node) => {
                  const detail = node.level === 'detail';
                  const label = node.path;
                  return (
                    <TableRow key={categoryChoice(node) ?? node.path} align="center">
                      <Table.RowHeaderCell>
                        <Flex align="center" gap="2" minWidth="0" pl={detail ? '5' : '0'}>
                          {detail && <CornerDownRight aria-hidden size={14} className="shrink-0 text-[var(--gray-9)]" />}
                          <Flex direction="column" minWidth="0">
                            <Flex align="center" gap="2" wrap="wrap">
                              <Text weight={detail ? 'regular' : 'medium'}>{node.name}</Text>
                              {node.builtin && (
                                <Badge color="gray" variant="soft" size="1">
                                  Built-in
                                </Badge>
                              )}
                            </Flex>
                            {isTreatedGroup(group) && (
                              <Text color="gray" weight="regular" className={`${SMALL_TEXT} sm:hidden`}>
                                {treatmentText(node)}
                              </Text>
                            )}
                          </Flex>
                        </Flex>
                      </Table.RowHeaderCell>
                      <Table.Cell className="max-sm:hidden">
                        <Text color="gray">{treatmentText(node)}</Text>
                      </Table.Cell>
                      <MoneyCell>
                        <Text {...(node.line_count === 0 ? { color: 'gray' as const, weight: 'regular' as const } : {})} aria-label={linesWords(node.line_count)}>
                          {node.line_count}
                        </Text>
                      </MoneyCell>
                      {canEdit && (
                        <ActionsCell>
                          <DropdownMenu.Root>
                            <DropdownMenu.Trigger>
                              <IconButton variant="ghost" color="gray" aria-label={`More for ${label}`}>
                                <MoreHorizontal size={16} />
                              </IconButton>
                            </DropdownMenu.Trigger>
                            <DropdownMenu.Content align="end">
                              {!detail && <DropdownMenu.Item onSelect={() => setDialog({ kind: 'add-detail', parent: node })}>Add subcategory</DropdownMenu.Item>}
                              {!node.builtin && (
                                <>
                                  <DropdownMenu.Item onSelect={() => setDialog({ kind: 'edit', node, parent: parentOf(node, nodes) })}>Edit…</DropdownMenu.Item>
                                  {detail && <DropdownMenu.Item onSelect={() => setMoving(node)}>Move to…</DropdownMenu.Item>}
                                  <DropdownMenu.Item onSelect={() => void requestMerge(node)}>Merge into…</DropdownMenu.Item>
                                  <DropdownMenu.Separator />
                                  <DropdownMenu.Item color="red" onSelect={() => void requestDelete(node)}>
                                    Delete…
                                  </DropdownMenu.Item>
                                </>
                              )}
                            </DropdownMenu.Content>
                          </DropdownMenu.Root>
                        </ActionsCell>
                      )}
                    </TableRow>
                  );
                })}
              </Table.Body>
            </TableCard>
          ))}

          <Text as="p" size="2" color="gray">
            A category with lines filed under it, or subcategories under it, can&apos;t be deleted: merge it into another category of its group,
            or move or delete its subcategories, first. Pre-tax or after-tax belongs to the category: a subcategory takes its category&apos;s
            unless it sets its own, and can&apos;t where the category fixes it (a Roth deferral is after-tax).
          </Text>
        </PageStack>
      )}

      <PaycheckCategoryDialog mode={dialog} onClose={() => setDialog(null)} />
      <MoveDetailDialog node={moving} nodes={nodes} onClose={() => setMoving(null)} />
      <MergeCategoryDialog node={merging} nodes={nodes} onClose={() => setMerging(null)} />
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default PaycheckCategoriesPage;
