import React, { useState } from 'react';
import { Button, DropdownMenu, Flex, IconButton, Table, Text } from '@radix-ui/themes';
import { MoreHorizontal, Plus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { fixedTreatment, treatmentAllowed, type PaycheckCategoryNode, type PaycheckGroupNode, type PaycheckRestoreDefaultsResponse } from '@nuggets/shared';
import { useAuth } from '../contexts/AuthContext';
import {
  useDeletePaycheckCategoryMutation,
  usePaycheckCategoriesQuery,
  useReorderPaycheckCategoriesMutation,
  useRestorePaycheckCategoryDefaultsMutation,
} from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import { EMPTY_LIST } from '../utils/emptyList';
import { logger } from '../utils/logger';
import { EFFECT_LABELS, categoriesWords, countsAsLabel, lineItemsWords, rulesWords, treatmentLabel } from '../utils/paychecks';
import PageContainer, { PageStack } from '../components/PageContainer';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import Notice from '../components/Notice';
import EmptyState from '../components/EmptyState';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../components/TableCard';
import ConfirmationDialog from '../components/ConfirmationDialog';
import { SMALL_TEXT } from '../components/templateStyles';
import {
  CategoryDialog,
  GroupDialog,
  MergeDialog,
  categoryRefusalMessage,
  type CategoryDialogMode,
  type GroupDialogMode,
  type MergeSubject,
} from '../components/paychecks/PaycheckCategoryDialogs';

/** Columns a phone's table leaves out; they move under the category's name there. */
const DESKTOP_ONLY = 'max-sm:hidden';
const PHONE_ONLY = 'sm:hidden';

/** "12 line items are", "1 line item is". */
const lineItemsAre = (count: number) => `${lineItemsWords(count)} ${count === 1 ? 'is' : 'are'}`;

/** A category's treatment as its row says it: its own, and "fixed" where what it counts as fixes it. */
function treatmentText(category: PaycheckCategoryNode): string {
  const words = treatmentLabel(category.tax_treatment);
  return fixedTreatment(category.counts_as) !== undefined ? `${words} (fixed)` : words;
}

/** Why "Restore defaults" left a default out, in words. */
const SKIP_REASONS: Readonly<Record<PaycheckRestoreDefaultsResponse['skipped'][number]['reason'], string>> = {
  name_taken: 'another of that name is there already',
  effect_differs: 'its group’s effect on pay isn’t the default’s any more',
};

/** What "Restore defaults" added, in a sentence. */
function restoredText(result: PaycheckRestoreDefaultsResponse): string {
  const added = [
    result.groups_added > 0 ? `${result.groups_added} ${result.groups_added === 1 ? 'group' : 'groups'}` : null,
    result.categories_added > 0 ? categoriesWords(result.categories_added) : null,
  ].filter(Boolean);
  if (added.length > 0) return `Added ${added.join(' and ')}.`;
  return result.skipped.length === 0 ? 'Every default is here already: nothing was added.' : 'Nothing was added.';
}

/** The list with the item at `from` moved to `to`, as a reorder sends it. */
const moved = <T,>(list: readonly T[], from: number, to: number): T[] => {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
};

/**
 * Settings → This ledger → Paycheck categories: the ledger's own two levels, Group › Category,
 * that every paycheck line item is filed under. A group's effect on pay decides how its line
 * items count (adding to gross pay, coming off it, or neither); a category's tax treatment and
 * what it counts as (the retirement plan reads pay, deferrals and premiums by it) are its own.
 * The ledger starts with a default set, and "Restore defaults" adds back the ones missing.
 * Changing it is for the ledger's admins (the writes are requireTenantAdmin); members see it as
 * it is.
 */
const PaycheckCategoriesPage: React.FC = () => {
  const { tenantRole, orgRole, isDeploymentAdmin } = useAuth();
  const canEdit = tenantRole === 'admin' || orgRole === 'admin' || isDeploymentAdmin;
  const query = usePaycheckCategoriesQuery();
  const tree = query.data;
  const groups = tree?.groups ?? EMPTY_LIST;
  const deleteMutation = useDeletePaycheckCategoryMutation();
  const reorder = useReorderPaycheckCategoriesMutation();
  const restore = useRestorePaycheckCategoryDefaultsMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [groupDialog, setGroupDialog] = useState<GroupDialogMode | null>(null);
  const [categoryDialog, setCategoryDialog] = useState<CategoryDialogMode | null>(null);
  const [merging, setMerging] = useState<MergeSubject | null>(null);
  const [restored, setRestored] = useState<PaycheckRestoreDefaultsResponse | null>(null);

  const remove = async (uuid: string, name: string) => {
    try {
      await deleteMutation.mutateAsync(uuid);
      toast.success(`${name} deleted`);
    } catch (error) {
      logger.error({ err: error, uuid }, 'Failed to delete paycheck category');
      toast.error(categoryRefusalMessage(error, 'Failed to delete it'));
      void query.refetch();
    }
  };

  const requestDeleteCategory = async (category: PaycheckCategoryNode) => {
    if (category.line_count > 0) {
      await confirmAsync({
        title: `“${category.name}” can’t be deleted yet`,
        message: `${lineItemsAre(category.line_count)} filed under it. Merge it into another category instead: they move there.`,
        confirmText: 'OK',
        variant: 'info',
      });
      return;
    }
    const rules = category.rule_count > 0 ? ` Its ${rulesWords(category.rule_count)} go with it.` : '';
    const confirmed = await confirmAsync({
      title: 'Delete category',
      message: `Delete “${category.path}”? Nothing is filed under it.${rules}`,
      confirmText: 'Delete',
      variant: 'danger',
      icon: <Trash2 size={24} />,
    });
    if (confirmed) await remove(category.uuid, category.name);
  };

  const requestDeleteGroup = async (group: PaycheckGroupNode) => {
    if (group.categories.length > 0) {
      await confirmAsync({
        title: `“${group.name}” can’t be deleted yet`,
        message: 'It has categories: move, merge or delete them first, or merge the group into another group.',
        details: group.categories.map((category) => category.name),
        confirmText: 'OK',
        variant: 'info',
      });
      return;
    }
    const confirmed = await confirmAsync({
      title: 'Delete group',
      message: `Delete the group “${group.name}”? It has no categories.`,
      confirmText: 'Delete',
      variant: 'danger',
      icon: <Trash2 size={24} />,
    });
    if (confirmed) await remove(group.uuid, group.name);
  };

  /** Moves the item at `from` of `list` (every group, or every category of one group) to `to`. */
  const move = async (list: readonly { uuid: string }[], from: number, to: number) => {
    try {
      await reorder.mutateAsync({ uuids: moved(list, from, to).map((item) => item.uuid) });
    } catch (error) {
      logger.error({ err: error }, 'Failed to reorder paycheck categories');
      toast.error(categoryRefusalMessage(error, 'Failed to change the order'));
      void query.refetch();
    }
  };

  const restoreDefaults = async () => {
    const confirmed = await confirmAsync({
      title: 'Restore the default categories?',
      message:
        'The default groups and categories missing from this ledger are added back. Nothing here changes: renamed or moved ones stay as they are, and nothing is deleted.',
      confirmText: 'Restore defaults',
      variant: 'info',
    });
    if (!confirmed) return;
    try {
      const result = await restore.mutateAsync(undefined);
      setRestored(result);
      toast.success(restoredText(result));
    } catch (error) {
      logger.error({ err: error }, 'Failed to restore the default paycheck categories');
      toast.error(categoryRefusalMessage(error, 'Failed to restore the defaults'));
    }
  };

  const header = (
    <SettingsPageHeader
      eyebrow="Settings · This ledger"
      title="Paycheck categories"
      subtitle="Each paycheck line item is filed under a category, and each category is in a group: Group › Category, like Taxes › Federal income tax."
      {...(canEdit
        ? {
            primaryAction: { label: 'Add group', onClick: () => setGroupDialog({ kind: 'add' }) },
            secondaryAction: { label: 'Restore defaults', onClick: () => void restoreDefaults() },
          }
        : {})}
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

  const groupMenu = (group: PaycheckGroupNode, at: number) => (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        <IconButton variant="ghost" color="gray" aria-label={`More for the group ${group.name}`}>
          <MoreHorizontal size={16} />
        </IconButton>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end">
        <DropdownMenu.Item onSelect={() => setGroupDialog({ kind: 'edit', group })}>Edit group…</DropdownMenu.Item>
        <DropdownMenu.Item disabled={at === 0} onSelect={() => void move(groups, at, at - 1)}>
          Move up
        </DropdownMenu.Item>
        <DropdownMenu.Item disabled={at === groups.length - 1} onSelect={() => void move(groups, at, at + 1)}>
          Move down
        </DropdownMenu.Item>
        <DropdownMenu.Item onSelect={() => setMerging({ kind: 'group', group })}>Merge into…</DropdownMenu.Item>
        <DropdownMenu.Separator />
        <DropdownMenu.Item color="red" onSelect={() => void requestDeleteGroup(group)}>
          Delete group…
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );

  const categoryMenu = (group: PaycheckGroupNode, category: PaycheckCategoryNode, at: number) => (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        <IconButton variant="ghost" color="gray" aria-label={`More for ${category.path}`}>
          <MoreHorizontal size={16} />
        </IconButton>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end">
        <DropdownMenu.Item onSelect={() => setCategoryDialog({ kind: 'edit', category })}>Edit…</DropdownMenu.Item>
        <DropdownMenu.Item disabled={at === 0} onSelect={() => void move(group.categories, at, at - 1)}>
          Move up
        </DropdownMenu.Item>
        <DropdownMenu.Item disabled={at === group.categories.length - 1} onSelect={() => void move(group.categories, at, at + 1)}>
          Move down
        </DropdownMenu.Item>
        <DropdownMenu.Item onSelect={() => setMerging({ kind: 'category', category })}>Merge into…</DropdownMenu.Item>
        <DropdownMenu.Separator />
        <DropdownMenu.Item color="red" onSelect={() => void requestDeleteCategory(category)}>
          Delete…
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );

  return (
    <PageContainer>
      {header}
      {query.isLoading ? (
        <PageLoader label="Loading paycheck categories" />
      ) : (
        <PageStack>
          <Notice title="Groups and categories">
            A group&apos;s effect on pay decides how its line items count: they add up to gross pay, come off it to make net pay, or count in
            neither (what the employer pays on top). A category can have a tax treatment, under a group that comes off pay, and can count as
            something the retirement plan reads: pay, retirement deferrals, health premiums.
            {canEdit ? ' Restore defaults adds back the default ones missing, and changes nothing here.' : ' Only ledger admins can change them.'}
          </Notice>

          {restored && (
            <Notice
              tone={restored.skipped.length > 0 ? 'neutral' : 'success'}
              title="Defaults restored"
              actions={
                <Button size="1" variant="soft" color="gray" onClick={() => setRestored(null)}>
                  Dismiss
                </Button>
              }
            >
              <Text as="span" className="block">
                {restoredText(restored)}
                {restored.skipped.length > 0 && ' Left out, since the ledger has changed:'}
              </Text>
              {restored.skipped.map((skip) => (
                <Text as="span" className="block" key={skip.default_key}>
                  “{skip.name}”: {SKIP_REASONS[skip.reason]}.
                </Text>
              ))}
            </Notice>
          )}

          {groups.length === 0 && (
            <EmptyState
              title="No groups yet"
              description={canEdit ? 'Add a group, or restore the default ones, to file paycheck line items under.' : 'A ledger admin adds them, or restores the default ones.'}
            />
          )}

          {groups.map((group, groupAt) => {
            const treated = treatmentAllowed(group.effect);
            return (
              <TableCard
                key={group.uuid}
                title={group.name}
                description={`${EFFECT_LABELS[group.effect]} · ${categoriesWords(group.categories.length)} · ${lineItemsWords(group.line_count)}`}
                minWidth="0"
                {...(canEdit
                  ? {
                      actions: (
                        <Flex align="center" gap="3">
                          <Button size="1" variant="soft" onClick={() => setCategoryDialog({ kind: 'add', group })} aria-label={`Add a category to ${group.name}`}>
                            <Plus size={14} aria-hidden="true" />
                            Add category
                          </Button>
                          {groupMenu(group, groupAt)}
                        </Flex>
                      ),
                    }
                  : {})}
                {...(group.categories.length === 0
                  ? {
                      empty: (
                        <EmptyState
                          bare
                          compact
                          level="none"
                          title="No categories in this group"
                          description={canEdit ? 'Add one, or delete or merge the group.' : 'A ledger admin adds them.'}
                        />
                      ),
                    }
                  : {})}
              >
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Category</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Counts as</Table.ColumnHeaderCell>
                    {treated && <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Tax treatment</Table.ColumnHeaderCell>}
                    <MoneyHeaderCell>Line items</MoneyHeaderCell>
                    {canEdit && <ActionsHeaderCell />}
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {group.categories.map((category, at) => {
                    const phoneNote = [category.counts_as ? countsAsLabel(category.counts_as) : null, treated ? treatmentText(category) : null].filter(Boolean).join(' · ');
                    return (
                      <TableRow key={category.uuid} align="center">
                        <Table.RowHeaderCell>
                          <Flex direction="column" minWidth="0">
                            <Text weight="medium">{category.name}</Text>
                            {phoneNote && (
                              <Text color="gray" weight="regular" className={`${SMALL_TEXT} ${PHONE_ONLY}`}>
                                {phoneNote}
                              </Text>
                            )}
                          </Flex>
                        </Table.RowHeaderCell>
                        <Table.Cell className={DESKTOP_ONLY}>
                          <Text color="gray">{category.counts_as ? countsAsLabel(category.counts_as) : '—'}</Text>
                        </Table.Cell>
                        {treated && (
                          <Table.Cell className={DESKTOP_ONLY}>
                            <Text color="gray">{treatmentText(category)}</Text>
                          </Table.Cell>
                        )}
                        <MoneyCell>
                          <Text {...(category.line_count === 0 ? { color: 'gray' as const, weight: 'regular' as const } : {})} aria-label={lineItemsWords(category.line_count)}>
                            {category.line_count}
                          </Text>
                        </MoneyCell>
                        {canEdit && <ActionsCell>{categoryMenu(group, category, at)}</ActionsCell>}
                      </TableRow>
                    );
                  })}
                </Table.Body>
              </TableCard>
            );
          })}

          <Text as="p" size="2" color="gray">
            A category with line items filed under it can&apos;t be deleted, nor a group with categories: merge it into another of the same effect
            on pay instead. A group&apos;s effect stays as it is while line items are filed under it, since their saved totals count by it.
          </Text>
        </PageStack>
      )}

      <GroupDialog mode={groupDialog} onClose={() => setGroupDialog(null)} />
      <CategoryDialog mode={categoryDialog} groups={groups} onClose={() => setCategoryDialog(null)} />
      <MergeDialog subject={merging} tree={tree} onClose={() => setMerging(null)} />
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default PaycheckCategoriesPage;
