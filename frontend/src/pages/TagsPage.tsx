import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom';
import { useForm, useWatch, type Resolver } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Box, Flex, Button, Dialog, Kbd, Link, Select } from '@radix-ui/themes';
import { type Tag } from '../services/api/types';
import { TAG_DEEPEST_LEVEL, tagWriteSchema } from '@nuggets/shared';
import TagFormFields, { NO_PARENT, NO_PARENT_LABEL, TagReportNamespaceFields } from '../components/forms/TagFormFields';
import { useFormReset } from '../hooks/useFormReset';
import { createDefaultTagForm, type TagFormData } from '../types/forms';
import {
  useTagsQuery,
  useTagSummariesQuery,
  useBudgetPeriodsQuery,
  useCreateTagMutation,
  useUpdateTagMutation,
  useDeleteTagMutation,
  useUpdateTagReportRootMutation,
} from '../hooks/queries';
import { useBudgetPeriodSelection, periodLabel } from '../hooks/useBudgetPeriodSelection';
import { useConfirmation } from '../hooks/useConfirmation';
import { useHideGlobalSearch } from '../components/shell/pageChrome';
import ConfirmationDialog from '../components/ConfirmationDialog';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import FilterBar, { FilterChoice, FilterField, FilterSearch } from '../components/FilterBar';
import FormSection, { FormField } from '../components/FormSection';
import FormActions from '../components/FormActions';
import TagTree, { type TagFigures, type TagPeriodFigure, type TagTreeHandle } from '../components/tags/TagTree';
import toast from 'react-hot-toast';
import { logger } from '../utils/logger';
import { apiErrorMessage, errorMessage, errorStatus } from '../utils/errors';
import { EMPTY_LIST } from '../utils/emptyList';
import { mayMoveToTop, tagMoveTargets } from '../utils/tagMoveTargets';
import {
  branchIds,
  buildTagTree,
  filterTagTree,
  isBelow,
  showsEveryBranch,
  tagTreeRows,
  type TagActivityFilter,
  type TagTreeNode,
  type TagViewFilter,
} from '../utils/tagTree';
import { readStoredJson, writeStoredJson } from '../utils/storage';
import { oneOf } from '../utils/vocabularyOptions';
import PageContainer, { PageStack } from '../components/PageContainer';

/** Where the open branches are kept for the session. */
const EXPANDED_KEY = 'tags-expanded';

// Which tags show, by their active flag: the page's own choices, never sent to the server.
const ACTIVITIES = [
  { value: 'activeOnly', label: 'Active' },
  { value: 'inactiveOnly', label: 'Inactive' },
  { value: 'any', label: 'Any status' },
] as const satisfies readonly { value: TagActivityFilter; label: string }[];
const ACTIVITY_VALUES = ACTIVITIES.map((choice) => choice.value);

const VIEWS = [
  { value: 'all', label: 'All' },
  { value: 'namespaces', label: 'Namespaces' },
  { value: 'unused', label: 'Unused' },
] as const satisfies readonly { value: TagViewFilter; label: string }[];

/**
 * The tag dialogs' check: POST /api/tags' and PUT /api/tags/:uuid's own schema. Raw: the
 * values go as typed (the server trims the name), so they are the form's own.
 */
const tagFormResolver = zodResolver(tagWriteSchema, undefined, { raw: true }) as unknown as Resolver<TagFormData>;

/** A tag's form values, for its Edit dialog. */
const tagFormFrom = (tag: Tag): TagFormData => ({
  name: tag.name,
  color: tag.color ?? '',
  icon: tag.icon ?? '',
  description: tag.description || '',
  parent_id: tag.parent_id,
  is_active: tag.is_active ?? true,
  is_report_root: tag.is_report_root ?? false,
  report_flow_measure: tag.report_flow_measure ?? 'actual',
});

const TagsPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { confirmAsync, dialogProps } = useConfirmation();
  // The page has a search box of its own.
  useHideGlobalSearch();

  const { data: tags = EMPTY_LIST, isLoading: loading, isError, error, refetch, isRefetching } = useTagsQuery({ meta: { suppressErrorToast: true } });
  const createTagMutation = useCreateTagMutation();
  const updateTagMutation = useUpdateTagMutation();
  const deleteTagMutation = useDeleteTagMutation();
  const updateTagReportRootMutation = useUpdateTagReportRootMutation();

  // The figures beside each tag are for the period the header's stepper shows (all time in a
  // ledger with no periods). They are an extra: when they don't load, the tree shows each
  // tag's transaction count from the tag list instead, and says nothing.
  const { data: budgetPeriods = EMPTY_LIST, isPending: periodsPending } = useBudgetPeriodsQuery();
  const { currentPeriod, isCurrentMonth } = useBudgetPeriodSelection(budgetPeriods);
  const range = useMemo(
    () => (currentPeriod ? { start_date: currentPeriod.start_date, end_date: currentPeriod.end_date } : undefined),
    [currentPeriod],
  );
  const summariesQuery = useTagSummariesQuery(range, { enabled: !periodsPending, meta: { suppressErrorToast: true } });
  const summaries = summariesQuery.data;
  // Failed, or trying again after failing (a tag write refetches it): the columns stay as they are meanwhile.
  const summariesFailed = summariesQuery.isError || (summaries === undefined && summariesQuery.errorUpdateCount > 0);
  const figuresLabel = currentPeriod ? (isCurrentMonth ? 'This month' : periodLabel(currentPeriod, 'short')) : 'All time';
  const figures = useMemo<TagFigures>(() => {
    if (summariesFailed) return { kind: 'count' };
    const byUuid = summaries && new Map<string, TagPeriodFigure>(summaries.map((row) => [row.tag_uuid, { count: row.transaction_count, amount: row.total_amount }]));
    return { kind: 'period', label: figuresLabel, byUuid };
  }, [summaries, summariesFailed, figuresLabel]);

  // The open branches, kept for the session. A first visit opens the top level.
  const [expandedIds, setExpandedIds] = useState<Set<number> | null>(() => {
    const stored = readStoredJson<number[] | null>('session', EXPANDED_KEY, null);
    return stored ? new Set(stored) : null;
  });
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [editingTag, setEditingTag] = useState<Tag | null>(null);

  // What the tree shows.
  const [search, setSearch] = useState('');
  const [activity, setActivity] = useState<TagActivityFilter>('activeOnly');
  const [view, setView] = useState<TagViewFilter>('all');

  // The "Move to…" dialog: how a touch screen, which can't drag, moves a tag.
  const [movingTag, setMovingTag] = useState<Tag | null>(null);
  const [moveTargetId, setMoveTargetId] = useState<string>(NO_PARENT);
  // Where the keyboard goes when that dialog closes: the tag's row, or the nearest tag above
  // it that is shown when its new branch is folded away.
  const treeRef = useRef<TagTreeHandle>(null);
  const moveFocusIds = useRef<number[]>([]);

  // The New and Edit dialogs' form (react-hook-form, checked with tagWriteSchema
  // and sent as typed: the server trims the name). One dialog is open at a time; each starts
  // from its tag, or from a new one (under the parent of "Add sub-tag").
  const [addParentId, setAddParentId] = useState<number | null>(null);
  // Arriving with ?edit=<uuid> (e.g. from the tag detail page's "Edit tag" button) opens that
  // tag's Edit dialog: the form starts from it when its tags are there on the first render.
  const editParam = searchParams.get('edit');
  const tagFromUrl = editParam && !isEditDialogOpen ? tags.find(t => t.uuid === editParam) : undefined;
  const {
    control,
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<TagFormData>({
    defaultValues: tagFromUrl ? tagFormFrom(tagFromUrl) : createDefaultTagForm(),
    resolver: tagFormResolver,
  });
  useFormReset(
    reset,
    isEditDialogOpen && editingTag ? tagFormFrom(editingTag) : createDefaultTagForm(addParentId),
    [isAddDialogOpen, isEditDialogOpen, editingTag, addParentId],
  );
  const parentId = useWatch({ control, name: 'parent_id' });

  // The tree, rebuilt only when the tags change.
  const tagTree = useMemo(() => buildTagTree(tags), [tags]);
  /** A tree row's tag as the tag list answered it, without the tags under it: what a move or a toggle sends back. */
  const tagFields = (node: TagTreeNode): Tag => tags.find((tag) => tag.id === node.id) ?? node;
  const openIds = useMemo(() => expandedIds ?? new Set(tagTree.filter((root) => root.children.length > 0).map((root) => root.id)), [expandedIds, tagTree]);

  // Persist the open branches so they survive navigation and a refresh.
  useEffect(() => {
    if (expandedIds) writeStoredJson('session', EXPANDED_KEY, Array.from(expandedIds));
  }, [expandedIds]);

  // The ?edit= param is cleared once its dialog is open, so it doesn't reopen after the
  // dialog is closed.
  useEffect(() => {
    if (!editParam || !isEditDialogOpen) return;
    const next = new URLSearchParams(searchParams);
    next.delete('edit');
    setSearchParams(next, { replace: true });
  }, [editParam, isEditDialogOpen, searchParams, setSearchParams]);

  const toggleExpand = (tag: TagTreeNode) => {
    const next = new Set(openIds);
    if (!next.delete(tag.id)) next.add(tag.id);
    setExpandedIds(next);
  };

  /** Opens the branch a tag was just put under, so the tag is in view and not folded away. */
  const openBranch = (parentId: number | null) => {
    if (parentId === null) return;
    setExpandedIds((stored) => new Set(stored ?? openIds).add(parentId));
  };

  // A name the schema refuses shows beside the field, which is focused; nothing is sent.
  const handleAddTag = async (form: TagFormData) => {
    try {
      await createTagMutation.mutateAsync(form);
      toast.success('Tag created successfully');
      setIsAddDialogOpen(false);
      openBranch(form.parent_id);
    } catch (err) {
      logger.error({ err }, 'Failed to create tag');
      toast.error('Failed to create tag');
    }
  };

  const handleEditTag = async (form: TagFormData) => {
    if (!editingTag) return;

    try {
      // Core attributes go through the existing PUT
      const { is_report_root, report_flow_measure, ...corePayload } = form;
      try {
        await updateTagMutation.mutateAsync({ uuid: editingTag.uuid, data: corePayload });
      } catch (putErr) {
        // Surface namespace conflicts with the server's message.
        if (errorStatus(putErr) === 409) {
          toast.error(errorMessage(putErr, 'Move would create a namespace conflict'));
          return;
        }
        throw putErr;
      }

      // Namespace flag only applies to level-0 tags. Send it as a follow-up
      // so we don't break the contract of the main PUT endpoint.
      const wasReportRoot = editingTag.is_report_root === true;
      const measureChanged = (editingTag.report_flow_measure || 'actual') !== report_flow_measure;
      const isLevelZero = form.parent_id === null && editingTag.parent_id === null;
      if (isLevelZero && (is_report_root !== wasReportRoot || (is_report_root && measureChanged))) {
        try {
          await updateTagReportRootMutation.mutateAsync({ uuid: editingTag.uuid, data: {
            is_report_root,
            ...(is_report_root ? { report_flow_measure } : {})
          } });
        } catch (nsErr) {
          logger.error({ err: nsErr, tagUuid: editingTag.uuid }, 'Failed to update tag namespace flag');
          toast.error('Tag updated, but namespace settings failed to save');
        }
      }

      toast.success('Tag updated successfully');
      setIsEditDialogOpen(false);
      setEditingTag(null);
      if (form.parent_id !== editingTag.parent_id) openBranch(form.parent_id);
    } catch (err) {
      logger.error({ err, tagUuid: editingTag.uuid }, 'Failed to update tag');
      // A parent the server refuses (too deep, a report root's) says why.
      toast.error(apiErrorMessage(err, 'Failed to update tag'));
    }
  };

  const handleDeleteTag = async (tag: Tag) => {
    const confirmed = await confirmAsync({
      title: 'Delete tag',
      message: `Are you sure you want to delete "${tag.name}"? The tag rules that give it are deleted with it. This action cannot be undone.`,
      variant: 'danger',
      confirmText: 'Delete'
    });

    if (!confirmed) return;

    try {
      await deleteTagMutation.mutateAsync(tag.uuid);
      toast.success('Tag deleted successfully');
    } catch (err) {
      logger.error({ err, tagUuid: tag.uuid }, 'Failed to delete tag');
      toast.error('Failed to delete tag');
    }
  };

  // The form starts from the tag as the dialog opens (useFormReset, above).
  const openEditDialog = (tag: Tag) => {
    setEditingTag(tag);
    setIsEditDialogOpen(true);
  };

  /** Opens the New dialog for a tag under `parentId` ("Add sub-tag") or at the top. */
  const openAddDialog = (parentId: number | null) => {
    setAddParentId(parentId);
    setIsAddDialogOpen(true);
  };

  // Open the dialog for ?edit= once its tag has loaded (adjusted while rendering).
  if (tagFromUrl) {
    openEditDialog(tagFromUrl);
  }

  // One move, by drag and drop or by the "Move to…" dialog.
  const moveTagToParent = async (tag: Tag, newParentId: number | null) => {
    try {
      await updateTagMutation.mutateAsync({ uuid: tag.uuid, data: { ...tag, parent_id: newParentId } });
      toast.success('Tag moved successfully');
      openBranch(newParentId);
    } catch (err) {
      logger.error({ err, tagUuid: tag.uuid, newParentId }, 'Failed to move tag');
      // The server's reason: a subtree that would go too deep, a report root.
      toast.error(apiErrorMessage(err, 'Failed to move tag'));
    }
  };

  // A tag dropped on another (or on the heading row: the top level).
  const handleDrop = (dragged: TagTreeNode, target: TagTreeNode | null) => {
    if (target && dragged.id === target.id) return;
    // Dropped where it already is: on its own parent, or a top-level tag on the headings.
    if ((target?.id ?? null) === dragged.parent_id) return;
    if (target && isBelow(dragged, target)) {
      toast.error('Cannot move tag to its own descendant');
      return;
    }
    void moveTagToParent(tagFields(dragged), target ? target.id : null);
  };

  /** A tag and the tags above it, nearest first. */
  const withAncestors = (id: number | null): number[] => {
    const chain: number[] = [];
    for (let tag = tags.find((t) => t.id === id); tag && !chain.includes(tag.id); tag = tags.find((t) => t.id === tag?.parent_id)) chain.push(tag.id);
    return chain;
  };

  const openMoveDialog = (tag: TagTreeNode) => {
    moveFocusIds.current = [tag.id];
    setMovingTag(tagFields(tag));
    setMoveTargetId(tag.parent_id ? String(tag.parent_id) : NO_PARENT);
  };

  const confirmMove = async () => {
    if (!movingTag) return;
    const newParentId = moveTargetId === NO_PARENT ? null : parseInt(moveTargetId);
    await moveTagToParent(movingTag, newParentId);
    moveFocusIds.current = [movingTag.id, ...withAncestors(newParentId)];
    setMovingTag(null);
  };

  const toggleActive = async (node: TagTreeNode) => {
    const tag = tagFields(node);
    try {
      await updateTagMutation.mutateAsync({ uuid: tag.uuid, data: { ...tag, is_active: !tag.is_active } });
      toast.success(tag.is_active ? 'Tag deactivated' : 'Tag activated');
    } catch (err) {
      logger.error({ err, tagUuid: tag.uuid }, 'Failed to update tag');
      toast.error('Failed to update tag');
    }
  };

  const filter = useMemo(() => ({ search, activity, view }), [search, activity, view]);
  const everyBranch = showsEveryBranch(filter);
  const rows = useMemo(() => tagTreeRows(filterTagTree(tagTree, filter), openIds, everyBranch), [tagTree, filter, openIds, everyBranch]);
  const filtered = search.trim() !== '' || activity !== 'activeOnly' || view !== 'all';
  const branches = useMemo(() => branchIds(tagTree), [tagTree]);
  const anyOpen = branches.some((id) => openIds.has(id));
  // Why the tree is empty, by the narrowest thing asked for.
  const noMatchText =
    search.trim() !== ''
      ? `Nothing here is named “${search.trim()}”.`
      : view === 'unused'
        ? 'Every tag shown is on a transaction or a budget item.'
        : view === 'namespaces'
          ? 'No tag shown is a report namespace. Edit a top-level tag to make it one.'
          : activity === 'inactiveOnly'
            ? 'No tag is inactive.'
            : 'Every tag is inactive. Choose “Inactive” above to see them.';
  const clearFilters = () => {
    setSearch('');
    setActivity('activeOnly');
    setView('all');
  };

  if (isError) {
    return (
      <LoadError
        title="Tags didn't load"
        message="The server couldn't be reached, or it failed. Your tags are unchanged."
        error={error}
        onRetry={() => void refetch()}
        retrying={isRefetching}
      />
    );
  }

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Ledger · Tags"
        title="Tags"
        subtitle={
          <>
            Labels that cut across budget items. Drag to nest; namespaces power{' '}
            <Link asChild underline="always">
              <RouterLink to="/reports/sankey">Reports → Money flow</RouterLink>
            </Link>
            .
          </>
        }
        actions={
          <Button size="3" onClick={() => openAddDialog(null)}>
            New tag
          </Button>
        }
      />
      {loading ? (
        <PageLoader label="Loading tags…" />
      ) : (
        <PageStack roomy>
          {tags.length === 0 ? (
            <EmptyState
              title="No tags yet"
              description="A tag labels transactions and budget items whatever they are budgeted under. Create one to start."
              action={
                <Button variant="soft" color="gray" onClick={() => openAddDialog(null)}>
                  New tag
                </Button>
              }
            />
          ) : (
            <>
              <FilterBar label="Filter tags">
                <FilterSearch label="Search tags" value={search} onChange={setSearch} />
                <FilterField label="Show" htmlFor="tags-activity">
                  <Select.Root size="2" value={activity} onValueChange={(value) => setActivity(oneOf(ACTIVITY_VALUES, value) ?? 'activeOnly')}>
                    <Select.Trigger id="tags-activity" />
                    <Select.Content>
                      {ACTIVITIES.map((option) => (
                        <Select.Item key={option.value} value={option.value}>
                          {option.label}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Root>
                </FilterField>
                <FilterChoice label="Which tags" value={view} onValueChange={setView} options={VIEWS} />
              </FilterBar>

              {rows.length === 0 ? (
                <EmptyState
                  title="No tags match"
                  description={noMatchText}
                  {...(filtered
                    ? {
                        action: (
                          <Button variant="soft" color="gray" onClick={clearFilters}>
                            Clear filters
                          </Button>
                        ),
                      }
                    : {})}
                />
              ) : (
                <TagTree
                  handle={treeRef}
                  rows={rows}
                  figures={figures}
                  everyBranch={everyBranch}
                  allBranches={branches.length === 0 ? undefined : anyOpen ? 'collapse' : 'expand'}
                  onAllBranches={() => setExpandedIds(new Set(anyOpen ? [] : branches))}
                  onToggle={toggleExpand}
                  onOpen={(tag) => navigate(`/tags/${tag.uuid}`)}
                  onEdit={(tag) => openEditDialog(tagFields(tag))}
                  onAddChild={(tag) => openAddDialog(tag.id)}
                  onMove={openMoveDialog}
                  onToggleActive={(tag) => void toggleActive(tag)}
                  onDelete={(tag) => void handleDeleteTag(tag)}
                  onDropOn={handleDrop}
                />
              )}
            </>
          )}
          {tags.length > 0 && (
            <Notice title="Organizing tags">
              Drag a tag onto another to nest it, or onto the column headings to move it to the top level. On a phone, use ⋯ and then Move to… instead.
              {/* The keys, for someone at a keyboard: not shown on a phone. */}
              <Box as="span" display={{ initial: 'none', md: 'inline' }}>
                {' '}
                With a keyboard: the arrow keys move through the tree, <Kbd>Enter</Kbd> opens a tag and <Kbd>Shift</Kbd> + <Kbd>M</Kbd> moves it.
              </Box>
            </Notice>
          )}
        </PageStack>
      )}

      {/* New tag */}
      <Dialog.Root open={isAddDialogOpen} onOpenChange={setIsAddDialogOpen}>
        <Dialog.Content maxWidth="560px">
          <Dialog.Title>New tag</Dialog.Title>
          <Dialog.Description size="2" color="gray" mb="4">
            A label for transactions and budget items, whatever they are budgeted under.
          </Dialog.Description>
          <form noValidate onSubmit={handleSubmit(handleAddTag)}>
            <Flex direction="column" gap="4">
              <TagFormFields
                idPrefix="add-tag"
                control={control}
                register={register}
                errors={errors}
                // Tags go 4 levels deep: none below the deepest
                parents={tags.filter(t => t.level < TAG_DEEPEST_LEVEL)}
                offerTop
              />
              <FormActions>
                <Dialog.Close>
                  <Button size="3" type="button" variant="soft" color="gray">Cancel</Button>
                </Dialog.Close>
                <Button size="3" type="submit" loading={createTagMutation.isPending}>Create tag</Button>
              </FormActions>
            </Flex>
          </form>
        </Dialog.Content>
      </Dialog.Root>

      {/* Edit tag */}
      <Dialog.Root open={isEditDialogOpen} onOpenChange={setIsEditDialogOpen}>
        <Dialog.Content maxWidth="560px">
          <Dialog.Title>Edit tag</Dialog.Title>
          <Dialog.Description size="2" color="gray" mb="4">
            Its name, place in the tree and look.
          </Dialog.Description>
          <form noValidate onSubmit={handleSubmit(handleEditTag)}>
            <Flex direction="column" gap="4">
              <TagFormFields
                idPrefix="edit-tag"
                control={control}
                register={register}
                errors={errors}
                // The top and the parents the server takes for this tag: not itself or a
                // tag below it, none past the deepest level with the tags below it
                parents={editingTag ? tagMoveTargets(tags, editingTag.id) : tags.filter(t => t.level < TAG_DEEPEST_LEVEL)}
                offerTop={!editingTag || mayMoveToTop(tags, editingTag.id)}
              >
                {/* A report namespace is a top-level tag */}
                {parentId === null && editingTag?.parent_id === null && <TagReportNamespaceFields control={control} />}
              </TagFormFields>
              <FormActions>
                <Dialog.Close>
                  <Button size="3" type="button" variant="soft" color="gray">Cancel</Button>
                </Dialog.Close>
                <Button size="3" type="submit" loading={updateTagMutation.isPending}>Save changes</Button>
              </FormActions>
            </Flex>
          </form>
        </Dialog.Content>
      </Dialog.Root>

      {/* Move to… (how a touch screen, which can't drag, moves a tag) */}
      <Dialog.Root open={movingTag !== null} onOpenChange={(open) => !open && setMovingTag(null)}>
        <Dialog.Content
          maxWidth="440px"
          // Back to the tag's row, moved or not: the dialog has no trigger to give the focus back to.
          onCloseAutoFocus={(event) => {
            if (!treeRef.current) return;
            event.preventDefault();
            treeRef.current.focusTag(moveFocusIds.current);
          }}
        >
          <Dialog.Title>Move “{movingTag?.name}”</Dialog.Title>
          <Dialog.Description size="2" color="gray" mb="4">
            Choose the tag to put it under, or the top level.
          </Dialog.Description>
          <Flex direction="column" gap="4">
            {movingTag && (
              <FormSection columns={1}>
                <FormField label="Parent tag" htmlFor="move-tag-parent">
                  <Select.Root size="3" value={moveTargetId} onValueChange={setMoveTargetId}>
                    <Select.Trigger id="move-tag-parent" />
                    <Select.Content>
                      {/* The parents the server takes: not the tag or one below it, none where the
                          tags below it would pass the deepest level, and none for a report root.
                          The top too, unless four levels of tags or more are below it. */}
                      {mayMoveToTop(tags, movingTag.id) && <Select.Item value={NO_PARENT}>{NO_PARENT_LABEL}</Select.Item>}
                      {tagMoveTargets(tags, movingTag.id).map(tag => (
                        <Select.Item key={tag.id} value={String(tag.id)}>
                          {tag.hierarchy_path}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Root>
                </FormField>
              </FormSection>
            )}
            <FormActions>
              <Dialog.Close>
                <Button size="3" variant="soft" color="gray">Cancel</Button>
              </Dialog.Close>
              <Button size="3" onClick={() => void confirmMove()} loading={updateTagMutation.isPending}>Move tag</Button>
            </FormActions>
          </Flex>
        </Dialog.Content>
      </Dialog.Root>

      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default TagsPage;
