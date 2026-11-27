import React, { useEffect, useMemo, useState } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { CATEGORY_DESIGNATION_LABELS, CATEGORY_MAX_LEVELS, categoryCreateSchema, categoryDesignation, type CategoryDesignation } from '@nuggets/shared';
import { Routes, Route, Link, Outlet, useLocation, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import { CornerDownRight, GripVertical, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { Badge, Button, Callout, Dialog, DropdownMenu, Flex, IconButton, Link as TextLink, Select, Table, Text } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { logger } from '../utils/logger';
import { apiErrorMessage, errorCode, errorMessage } from '../utils/errors';
import { EMPTY_LIST } from '../utils/emptyList';
import { type Category, type CategoryWriteBody } from '../services/api';
import {
  useCategoriesQuery,
  useCreateCategoryMutation,
  useUpdateCategoryMutation,
  useDeleteCategoryMutation,
} from '../hooks/queries';
import { getIconByName } from '../utils/iconCatalog';
import { useConfirmation } from '../hooks/useConfirmation';
import SettingsPageHeader from '../components/SettingsPageHeader';
import ConfirmationDialog from '../components/ConfirmationDialog';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import FilterBar, { FilterSearch } from '../components/FilterBar';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import FormActions from '../components/FormActions';
import FormSection, { FormField } from '../components/FormSection';
import { rowClick } from '../components/StretchedLink';
import { useBreadcrumb, useHideGlobalSearch } from '../components/shell/pageChrome';
import { SMALL_TEXT, cx } from '../components/templateStyles';
import DeleteCategoryDialog from '../components/categories/DeleteCategoryDialog';
import CategoryFormFields, { type CategoryFormData, NO_GOES_TO, TOP_LEVEL, createDefaultCategoryForm, formSide, goesToChoice } from '../components/forms/CategoryFormFields';
import {
  categoryAncestors,
  categoryMoveProblem,
  categoryParentChoices,
  categoryPath,
  categoryRows,
  descendantUuids,
  type CategoryRow,
} from '../utils/categoryTree';
import NotFoundPage from './NotFoundPage';

/**
 * The page is mounted twice, at /categories and (in Settings) at /settings/categories: its
 * links stay under the one the person came in by, so the settings menu and the breadcrumb keep
 * their place.
 */
const SETTINGS_BASE = '/settings/categories';
interface CategoryPaths {
  list: string;
  add: string;
  /** Add a category under another: the add dialog with its parent chosen. */
  addUnder: (parent: Pick<Category, 'uuid'>) => string;
  edit: (category: Pick<Category, 'uuid'>) => string;
}
function useCategoryPaths(): CategoryPaths {
  const { pathname } = useLocation();
  const list = pathname === SETTINGS_BASE || pathname.startsWith(`${SETTINGS_BASE}/`) ? SETTINGS_BASE : '/categories';
  return useMemo(
    () => ({
      list,
      add: `${list}/add`,
      addUnder: (parent) => `${list}/add?${new URLSearchParams({ parent: parent.uuid }).toString()}`,
      edit: (category) => `${list}/${category.uuid}/edit`,
    }),
    [list],
  );
}

/** What the list hands the dialog its route shows: how to ask to delete a category, and to confirm a change of side. */
interface CategoryDialogContext {
  requestDelete: (category: Category) => void;
  /** Asks before a change that puts the category (and what is below it) on another side; true to go on. */
  confirmSideChange: (category: Category, side: CategoryDesignation, under: Category | null) => Promise<boolean>;
}

const subcategoriesWords = (count: number): string => `${count} ${count === 1 ? 'subcategory' : 'subcategories'}`;
const categoriesWords = (count: number): string => `${count} ${count === 1 ? 'category' : 'categories'}`;

/** Each designation's badge colour: money in green, money out red (the money flow's sides), Other neutral. */
const DESIGNATION_COLORS: Record<CategoryDesignation, 'green' | 'red' | 'gray'> = { income: 'green', expense: 'red', other: 'gray' };

/** Where a side's money stands in the money flow, for a sentence. */
const SIDE_MEANING: Record<CategoryDesignation, string> = {
  income: 'money in, on the left of the money flow',
  expense: 'money out, on the right of the money flow',
  other: 'left out of the money flow',
};

/** A designation as a badge. */
export const DesignationBadge: React.FC<{ designation: CategoryDesignation }> = ({ designation }) => (
  <Badge size="1" variant="soft" color={DESIGNATION_COLORS[designation]}>
    {CATEGORY_DESIGNATION_LABELS[designation]}
  </Badge>
);

/**
 * What putting `category` on `side` (under `under`, or at the top) changes, beyond the side: the
 * "Money goes to" the server clears (an income category's own, once it isn't income; another
 * one's naming it or a category below it, once those aren't expense). One line each.
 */
function sideChangeDetails(category: Category, side: CategoryDesignation, categories: readonly Category[]): string[] {
  const branch = new Set([category.uuid, ...descendantUuids(category, categories)]);
  const nameOf = (uuid: string | null) => (uuid ? categories.find((c) => c.uuid === uuid) : undefined);
  const lines: string[] = [];
  if (side !== categoryDesignation.enum.income) {
    for (const c of categories) {
      const target = nameOf(c.goes_to_uuid);
      if (branch.has(c.uuid) && target) lines.push(`${categoryPath(c, categories)} stops going to ${categoryPath(target, categories)}.`);
    }
  }
  if (side !== categoryDesignation.enum.expense) {
    for (const c of categories) {
      const target = nameOf(c.goes_to_uuid);
      if (!branch.has(c.uuid) && target && branch.has(target.uuid)) lines.push(`${categoryPath(c, categories)} stops going to ${categoryPath(target, categories)}.`);
    }
  }
  return lines;
}

/**
 * The list is the page at every one of its routes: `/categories/add` and
 * `/categories/:uuid/edit` open the add and edit dialogs over it, so a link to either still
 * lands where it did, and closing the dialog leaves the list.
 */
const CategoriesPage: React.FC = () => {
  return (
    <Routes>
      <Route element={<CategoryListPage />}>
        <Route index element={null} />
        <Route path="add" element={<AddCategoryDialog />} />
        <Route path=":uuid/edit" element={<EditCategoryDialog />} />
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
};

/** A category's icon in a small neutral tile, before its name. */
const CategoryIcon: React.FC<{ icon: string | null }> = ({ icon }) => {
  const IconComponent = getIconByName(icon ?? '')?.component;
  return (
    <Flex
      as="span"
      display="inline-flex"
      align="center"
      justify="center"
      flexShrink="0"
      width="28px"
      height="28px"
      aria-hidden="true"
      className="rounded-[var(--radius-2)] bg-[var(--gray-3)] text-[var(--gray-12)]"
    >
      {IconComponent && <IconComponent size={15} />}
    </Flex>
  );
};

const itemsWords = (count: number): string => `${count} budget ${count === 1 ? 'item' : 'items'}`;

/**
 * The category's other fields as they are, for a PUT that only moves it (a PUT replaces the
 * category). Its designation and "Money goes to" aren't sent, so they stay: a category moved to
 * the top level keeps its side, and one under another takes that one's.
 */
const movedBody = (category: Category, parentUuid: string | null): CategoryWriteBody => ({
  name: category.name,
  icon: category.icon ?? 'Tag',
  description: category.description,
  notes: category.notes,
  parent_uuid: parentUuid,
});

/** The value the header row's drop zone stands for while a category is dragged: the top level. */
const DROP_TOP = 'top';
const DROP_TARGET = 'bg-[var(--accent-3)] shadow-[inset_0_0_0_2px_var(--accent-8)]';

/** The refusals a move can meet when the tree changed meanwhile: the list is fetched again. */
const TREE_REFUSALS = new Set(['CATEGORY_TOO_DEEP', 'CATEGORY_CYCLE', 'CATEGORY_OWN_PARENT', 'INVALID_REFERENCE', 'NOT_FOUND']);

const CategoryListPage: React.FC = () => {
  const navigate = useNavigate();
  const paths = useCategoryPaths();
  const { data: categories = EMPTY_LIST as Category[], isLoading: loading, refetch: refetchCategories } = useCategoriesQuery();
  const deleteCategoryMutation = useDeleteCategoryMutation();
  const updateCategoryMutation = useUpdateCategoryMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [searchTerm, setSearchTerm] = useState('');
  useHideGlobalSearch();

  // The tree in the server's order, each category followed by the ones under it. A search keeps
  // what matches, everything under a match, and the categories above one, so a match is always
  // seen where it sits.
  const rows = useMemo((): CategoryRow<Category>[] => {
    const all = categoryRows(categories);
    const term = searchTerm.trim().toLowerCase();
    if (!term) return all;
    const matched = new Set(
      categories.filter((c) => [c.name, c.description, c.notes].some((text) => text?.toLowerCase().includes(term))).map((c) => c.uuid),
    );
    return all.filter(
      ({ category }) =>
        matched.has(category.uuid) ||
        categoryAncestors(category, categories).some((above) => matched.has(above.uuid)) ||
        [...descendantUuids(category, categories)].some((below) => matched.has(below)),
    );
  }, [categories, searchTerm]);

  // A category budget items are in: the dialog asking where they go is open for it.
  const [moving, setMoving] = useState<{ category: Category; count: number } | null>(null);
  // "Move to…": the category, and the parent chosen (TOP_LEVEL for none).
  const [placing, setPlacing] = useState<{ category: Category; parent: string } | null>(null);
  // Drag and drop: the category dragged, and the row it is over (DROP_TOP: the headings).
  const [dragged, setDragged] = useState<Category | null>(null);
  const [overUuid, setOverUuid] = useState<string | null>(null);

  const deleteCategory = async (category: Category, moveTo?: string): Promise<boolean> => {
    try {
      await deleteCategoryMutation.mutateAsync(moveTo === undefined ? { uuid: category.uuid } : { uuid: category.uuid, moveTo });
      toast.success('Category deleted successfully');
      navigate(paths.list);
      return true;
    } catch (error) {
      logger.error({ err: error }, 'Failed to delete category');
      if (errorCode(error) === 'INVALID_REFERENCE') {
        // The category chosen was deleted meanwhile: nothing was moved or deleted. The list is
        // fetched again, so the dialog no longer offers it.
        toast.error(apiErrorMessage(error, "The category chosen isn't there any more. Nothing was deleted: choose another."));
        void refetchCategories();
      } else if (errorCode(error) === 'CATEGORY_HAS_SUBCATEGORIES') {
        // A category was put under it meanwhile.
        toast.error(apiErrorMessage(error, 'This category has subcategories: move or delete them first.'));
        void refetchCategories();
      } else if (errorCode(error) === 'CONFLICT') {
        // 409 Category in use (RECORD_BUSY, another write at the same time, has its own code).
        toast.error('This category is in use and cannot be deleted.');
      } else {
        toast.error('Failed to delete category');
      }
      return false;
    }
  };

  const requestDelete = async (category: Category) => {
    // A category with subcategories isn't deleted (the server refuses it too): they are moved or
    // deleted first, so none is left without its parent.
    const subcategories = categories.filter((c) => c.parent_uuid === category.uuid);
    if (subcategories.length > 0) {
      await confirmAsync({
        title: `“${category.name}” has subcategories`,
        message: `A category with subcategories can’t be deleted. Move its ${subcategoriesWords(subcategories.length)} to another category (Move to…, or drag them), or delete them, first.`,
        details: subcategories.map((c) => c.name),
        confirmText: 'OK',
        variant: 'info',
      });
      return;
    }
    // Budget items are in it: ask where they go, and move them in the same request as the delete.
    if (category.budget_item_count > 0) {
      setMoving({ category, count: category.budget_item_count });
      return;
    }
    const confirmed = await confirmAsync({
      title: 'Delete category',
      message: `Are you sure you want to delete "${category.name}"? Transactions given it by hand or by a rule go back to what the rules or their budget items give, and the category rules that give it are deleted with it. This action cannot be undone.`,
      confirmText: 'Delete',
      variant: 'danger',
      icon: <Trash2 size={24} />,
    });
    if (!confirmed) return;
    await deleteCategory(category);
  };
  const confirmMove = async (moveTo: string) => {
    if (!moving) return;
    if (await deleteCategory(moving.category, moveTo)) setMoving(null);
  };

  /** Asks before `category` (and what is below it) goes onto another side; true to go on. */
  const confirmSideChange = async (category: Category, side: CategoryDesignation, under: Category | null): Promise<boolean> => {
    if (side === category.side) return true;
    const below = descendantUuids(category, categories).size;
    const who = below > 0 ? `“${category.name}” and the ${categoriesWords(below)} below it` : `“${category.name}”`;
    const where = under ? `Under “${categoryPath(under, categories)}”, ` : '';
    return confirmAsync({
      title: `Make “${category.name}” ${CATEGORY_DESIGNATION_LABELS[side]}?`,
      message: `${where}${who} ${below > 0 ? 'become' : 'becomes'} ${CATEGORY_DESIGNATION_LABELS[side]} rather than ${CATEGORY_DESIGNATION_LABELS[category.side]}: ${SIDE_MEANING[side]}.`,
      details: sideChangeDetails(category, side, categories),
      confirmText: `Make it ${CATEGORY_DESIGNATION_LABELS[side]}`,
      variant: 'warning',
    });
  };
  const dialogContext: CategoryDialogContext = { requestDelete: (category) => void requestDelete(category), confirmSideChange };

  /**
   * One move, by drag and drop or by Move to…: `category` and everything below it go under
   * `target` (null: the top level). One the server would refuse is refused here, saying why; one
   * that puts it on another side asks first (`sideConfirmed`: the Move dialog said so already).
   * Answers whether it moved.
   */
  const moveCategory = async (category: Category, target: Category | null, { sideConfirmed = false } = {}): Promise<boolean> => {
    if ((target?.uuid ?? null) === category.parent_uuid) return true;
    const problem = categoryMoveProblem(categories, category, target);
    if (problem) {
      toast.error(problem);
      return false;
    }
    const side = target ? target.side : category.side;
    if (!sideConfirmed && !(await confirmSideChange(category, side, target))) return false;
    try {
      await updateCategoryMutation.mutateAsync({ uuid: category.uuid, data: movedBody(category, target?.uuid ?? null) });
      toast.success(target ? `${category.name} moved under ${categoryPath(target, categories)}` : `${category.name} moved to the top level`);
      return true;
    } catch (error) {
      logger.error({ err: error, categoryUuid: category.uuid }, 'Failed to move category');
      // The server's reason: the name taken there, past four levels, under itself.
      toast.error(apiErrorMessage(error, 'Failed to move category'));
      const code = errorCode(error);
      if (code && TREE_REFUSALS.has(code)) void refetchCategories();
      return false;
    }
  };

  const confirmPlace = async () => {
    if (!placing) return;
    const { category, parent } = placing;
    const target = parent === TOP_LEVEL ? null : (categories.find((c) => c.uuid === parent) ?? null);
    if (await moveCategory(category, target, { sideConfirmed: true })) setPlacing(null);
  };

  // ---- Drag and drop: a row onto another puts it under that one; onto the headings, at the top.
  const endDrag = () => {
    setDragged(null);
    setOverUuid(null);
  };
  /** Why the category dragged can't be dropped on `target` (null: the headings), or null when it can. */
  const dropProblem = (target: Category | null): string | null => (dragged ? categoryMoveProblem(categories, dragged, target) : null);
  const dropTarget = (key: string, target: Category | null) => ({
    onDragOver: (event: React.DragEvent) => {
      if (!dragged) return;
      setOverUuid(key);
      // Only where it may go takes the drop: the pointer says so elsewhere.
      if (dropProblem(target) !== null || (target?.uuid ?? null) === dragged.parent_uuid) {
        event.dataTransfer.dropEffect = 'none';
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
    },
    onDragLeave: () => setOverUuid((current) => (current === key ? null : current)),
    onDrop: (event: React.DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const moved = dragged;
      endDrag();
      if (moved) void moveCategory(moved, target);
    },
  });
  const overCategory = overUuid && overUuid !== DROP_TOP ? (categories.find((c) => c.uuid === overUuid) ?? null) : null;
  const overProblem = overCategory ? dropProblem(overCategory) : null;
  // The headings say what a drop does while a category is dragged.
  const dragText = dragged
    ? overProblem
      ? overProblem
      : dragged.parent_uuid === null
        ? `Drop “${dragged.name}” on a category to put it under that one`
        : `Drop here to make “${dragged.name}” top-level, or on a category to put it under that one`
    : null;

  const header = (
    <SettingsPageHeader
      eyebrow="Settings · This ledger"
      title="Categories"
      subtitle={`Where money goes and comes from, up to ${CATEGORY_MAX_LEVELS} levels deep: for budget items, transactions and the money flow.`}
      primaryAction={{ label: 'Add category', onClick: () => navigate(paths.add) }}
    />
  );

  if (loading) {
    return (
      <PageContainer>
        {header}
        <PageLoader label="Loading categories" />
      </PageContainer>
    );
  }

  const empty =
    rows.length > 0 ? undefined : searchTerm.trim() ? (
      <EmptyState
        bare
        title="No categories match"
        description="Try other words, or clear the search to see them all."
        action={
          <Button variant="soft" color="gray" onClick={() => setSearchTerm('')}>
            Clear search
          </Button>
        }
      />
    ) : (
      <EmptyState
        bare
        title="No categories yet"
        description="Add a top-level category (Income, Home, Savings), then categories under it."
        action={
          <Button asChild>
            <Link to={paths.add}>Add category</Link>
          </Button>
        }
      />
    );

  return (
    <PageContainer>
      {header}
      <PageStack>
        <Notice title="Categories, transactions and the money flow">
          Each top-level category is Income, Expense or Other, and everything under it shares that: the money flow draws Income on the left,
          Expense on the right, and leaves Other out. A transaction’s category is the one a person gave it, else the first matching{' '}
          <TextLink asChild underline="always">
            <Link to="/settings/category-rules">category rule</Link>
          </TextLink>
          ’s, else its budget item’s.
        </Notice>

        <FilterBar label="Filter categories">
          <FilterSearch label="Search categories" value={searchTerm} onChange={setSearchTerm} />
        </FilterBar>

        <TableCard label="Categories" minWidth="0" empty={empty}>
          <Table.Header>
            <Table.Row {...dropTarget(DROP_TOP, null)} className={cx(overUuid === DROP_TOP && !dropProblem(null) && dragged?.parent_uuid !== null && DROP_TARGET)}>
              <Table.ColumnHeaderCell>
                {dragText ? (
                  <Text weight="medium" className={cx(SMALL_TEXT, overProblem ? 'text-[var(--red-11)]' : 'text-[var(--gold-label)]')}>
                    {dragText}
                  </Text>
                ) : (
                  'Category'
                )}
              </Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell className="max-md:hidden">Description</Table.ColumnHeaderCell>
              <MoneyHeaderCell className="whitespace-nowrap">
                <Text className="max-sm:hidden">Budget items</Text>
                <Text className="sm:hidden">Items</Text>
              </MoneyHeaderCell>
              <ActionsHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map(({ category, depth, path }) => {
              const count = category.budget_item_count;
              const subCount = categories.filter((c) => c.parent_uuid === category.uuid).length;
              // Its path names its controls: two categories may share a name under different parents.
              const label = depth > 0 ? path : category.name;
              const goesTo = category.goes_to_uuid ? categories.find((c) => c.uuid === category.goes_to_uuid) : undefined;
              const over = overUuid === category.uuid && dragged !== null && dragged.uuid !== category.uuid;
              return (
                <TableRow
                  key={category.uuid}
                  align="center"
                  draggable
                  onDragStart={(event: React.DragEvent) => {
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', category.name);
                    setDragged(category);
                  }}
                  onDragEnd={endDrag}
                  {...dropTarget(category.uuid, category)}
                  onClick={rowClick(() => navigate(paths.edit(category)))}
                  className={cx(over && (overProblem ? 'bg-[var(--red-2)]' : DROP_TARGET), dragged?.uuid === category.uuid && 'opacity-40')}
                >
                  <Table.RowHeaderCell>
                    {/* A category sits under its parent, indented after a corner arrow. */}
                    <Flex align="center" gap="3" minWidth="0" pl={{ initial: `${depth * 14}px`, sm: `${depth * 22}px` }}>
                      <Flex display={{ initial: 'none', sm: 'flex' }} align="center" justify="center" width="14px" flexShrink="0" className="cursor-grab text-[var(--gray-8)]">
                        <GripVertical aria-hidden size={14} />
                      </Flex>
                      {depth > 0 && <CornerDownRight aria-hidden size={14} className="shrink-0 text-[var(--gray-9)]" />}
                      <CategoryIcon icon={category.icon} />
                      <Flex direction="column" minWidth="0">
                        <Flex align="center" gapX="2" gapY="1" wrap="wrap" minWidth="0">
                          <RowLink to={paths.edit(category)} draggable={false} {...(depth > 0 ? { 'aria-label': label } : {})}>
                            {category.name}
                          </RowLink>
                          {category.designation && <DesignationBadge designation={category.designation} />}
                        </Flex>
                        {subCount > 0 && (
                          <Text color="gray" weight="regular" className={SMALL_TEXT}>
                            {subcategoriesWords(subCount)}
                          </Text>
                        )}
                        {goesTo && (
                          <Text color="gray" weight="regular" className={SMALL_TEXT}>
                            Money goes to {categoryPath(goesTo, categories)}
                          </Text>
                        )}
                        {category.description && (
                          <Text color="gray" weight="regular" className={`${SMALL_TEXT} md:hidden line-clamp-2`}>
                            {category.description}
                          </Text>
                        )}
                      </Flex>
                    </Flex>
                  </Table.RowHeaderCell>
                  <Table.Cell className="max-md:hidden">
                    <Flex direction="column">
                      <Text color="gray" className="line-clamp-2">
                        {category.description || '—'}
                      </Text>
                      {category.notes && (
                        <Text color="gray" className={`${SMALL_TEXT} line-clamp-2`}>
                          {category.notes}
                        </Text>
                      )}
                    </Flex>
                  </Table.Cell>
                  <MoneyCell>
                    <Text {...(count === 0 ? { color: 'gray' as const, weight: 'regular' as const } : {})} aria-label={itemsWords(count)}>
                      {count}
                    </Text>
                  </MoneyCell>
                  <ActionsCell>
                    <IconButton asChild variant="ghost" color="gray">
                      <Link to={paths.edit(category)} aria-label={`Edit ${label}`} draggable={false}>
                        <Pencil size={15} />
                      </Link>
                    </IconButton>
                    <IconButton
                      variant="ghost"
                      color="gray"
                      aria-label={`Move ${label}`}
                      title="Move to…"
                      onClick={() => setPlacing({ category, parent: category.parent_uuid ?? TOP_LEVEL })}
                      className="max-md:hidden"
                    >
                      <CornerDownRight size={15} />
                    </IconButton>
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger>
                        <IconButton variant="ghost" color="gray" aria-label={`More for ${label}`}>
                          <MoreHorizontal size={16} />
                        </IconButton>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Content align="end">
                        <DropdownMenu.Item asChild>
                          <Link to={paths.edit(category)}>Edit category</Link>
                        </DropdownMenu.Item>
                        {depth + 1 < CATEGORY_MAX_LEVELS && (
                          <DropdownMenu.Item asChild>
                            <Link to={paths.addUnder(category)}>Add subcategory</Link>
                          </DropdownMenu.Item>
                        )}
                        <DropdownMenu.Item onSelect={() => setPlacing({ category, parent: category.parent_uuid ?? TOP_LEVEL })}>Move to…</DropdownMenu.Item>
                        <DropdownMenu.Separator />
                        <DropdownMenu.Item color="red" onSelect={() => void requestDelete(category)}>
                          Delete…
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Root>
                  </ActionsCell>
                </TableRow>
              );
            })}
          </Table.Body>
        </TableCard>

        <Text as="p" size="2" color="gray">
          Drag a category onto another to put it under that one, with everything below it, or onto the column headings to make it top-level. On a
          phone, or with the keyboard, use Move to… instead. A category with subcategories can’t be deleted: move them out, or delete them,
          first. Deleting a category budget items are in asks where they go.
        </Text>
      </PageStack>

      {/* The add or edit dialog, when the address names one. */}
      <Outlet context={dialogContext} />
      <ConfirmationDialog {...dialogProps} />
      <MoveCategoryDialog
        placing={placing}
        categories={categories}
        onParentChange={(parent) => setPlacing((current) => (current ? { ...current, parent } : current))}
        onConfirm={() => void confirmPlace()}
        onCancel={() => setPlacing(null)}
        saving={updateCategoryMutation.isPending}
      />
      {moving && (
        <DeleteCategoryDialog
          key={moving.category.uuid}
          category={moving.category}
          count={moving.count}
          others={categories.filter((other) => other.uuid !== moving.category.uuid).map((other) => ({ uuid: other.uuid, name: categoryPath(other, categories) }))}
          deleting={deleteCategoryMutation.isPending}
          onConfirm={(moveTo) => void confirmMove(moveTo)}
          onCancel={() => setMoving(null)}
        />
      )}
    </PageContainer>
  );
};

/**
 * "Move to…" (the keyboard's and a touch screen's way to move one): the top level, or any category
 * it may go under (categoryParentChoices: not itself, not one below it, not past four levels).
 * The whole branch moves; a place on another side says so before the move.
 */
const MoveCategoryDialog: React.FC<{
  placing: { category: Category; parent: string } | null;
  categories: readonly Category[];
  onParentChange: (parent: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
  saving: boolean;
}> = ({ placing, categories, onParentChange, onConfirm, onCancel, saving }) => {
  const category = placing?.category ?? null;
  const choices = category ? categoryParentChoices(categories, category) : [];
  const below = category ? descendantUuids(category, categories).size : 0;
  const target = placing && placing.parent !== TOP_LEVEL ? categories.find((c) => c.uuid === placing.parent) : undefined;
  const side = category ? (target ? target.side : category.side) : null;
  const sideChanges = category !== null && side !== null && side !== category.side;
  const unchanged = placing !== null && (placing.parent === TOP_LEVEL ? null : placing.parent) === placing.category.parent_uuid;
  return (
    <Dialog.Root open={placing !== null} onOpenChange={(open) => !open && onCancel()}>
      <Dialog.Content maxWidth="480px">
        <Dialog.Title>Move “{category?.name}”</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Choose the category to put it under, or the top level.{' '}
          {below > 0 ? `The ${categoriesWords(below)} below it move with it. ` : ''}Its budget items stay in it.
        </Dialog.Description>
        <Flex direction="column" gap="4">
          {placing && category && (
            <FormSection columns={1}>
              <FormField
                label="Under"
                htmlFor="move-category-parent"
                hint={`Only the places it can go are listed: not under itself or a category below it, and no deeper than ${CATEGORY_MAX_LEVELS} levels.`}
              >
                <Select.Root size="3" value={placing.parent} onValueChange={onParentChange}>
                  <Select.Trigger id="move-category-parent" />
                  <Select.Content>
                    <Select.Item value={TOP_LEVEL}>Top level (no parent)</Select.Item>
                    {choices.map(({ category: parent, path }) => (
                      <Select.Item key={parent.uuid} value={parent.uuid}>
                        {path}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </FormField>
            </FormSection>
          )}
          {sideChanges && category && side && (
            <Callout.Root color="amber" size="1">
              <Callout.Text>
                Under “{target ? categoryPath(target, categories) : ''}” it {below > 0 ? `and the ${categoriesWords(below)} below it become` : 'becomes'}{' '}
                {CATEGORY_DESIGNATION_LABELS[side]} rather than {CATEGORY_DESIGNATION_LABELS[category.side]}: {SIDE_MEANING[side]}.
                {sideChangeDetails(category, side, categories).map((line) => ` ${line}`)}
              </Callout.Text>
            </Callout.Root>
          )}
          <FormActions>
            <Dialog.Close>
              <Button size="3" variant="soft" color="gray">
                Cancel
              </Button>
            </Dialog.Close>
            <Button size="3" onClick={onConfirm} loading={saving} disabled={unchanged}>
              {sideChanges && side ? `Move and make it ${CATEGORY_DESIGNATION_LABELS[side]}` : 'Move category'}
            </Button>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

// The body a create or an update sends. A PUT replaces the category, so every field is sent: an
// empty description or notes as none (null), and its parent (null: the top level). A top-level
// category sends its designation (one below the top has none: it shares its top-level
// category's); "Money goes to" is sent for an income-side one, and none otherwise.
const categoryBody = (formData: CategoryFormData, categories: readonly Category[], selfUuid?: string): CategoryWriteBody => {
  const parentUuid = formData.parent === TOP_LEVEL ? null : formData.parent;
  const side = formSide(formData, categories);
  // Only an expense-side category outside its own branch takes its money (goesToChoice): one that
  // moved off that side meanwhile is none.
  const goesTo = categories.find((c) => c.uuid === formData.goes_to && goesToChoice(c, selfUuid, categories));
  return {
    name: formData.name.trim(),
    description: formData.description?.trim() || null,
    notes: formData.notes?.trim() || null,
    icon: formData.icon,
    parent_uuid: parentUuid,
    ...(parentUuid === null ? { designation: formData.designation } : {}),
    goes_to_uuid: side === categoryDesignation.enum.income && goesTo ? goesTo.uuid : null,
  };
};

/** The add and edit dialogs' frame: the title, the fields, and the closing row of buttons. Closing it goes back to the list. */
const CategoryDialog: React.FC<{
  title: string;
  description: string;
  form: UseFormReturn<CategoryFormData>;
  onSubmit: () => Promise<void>;
  submitLabel: string;
  saving: boolean;
  /** The categories it may go under, with their paths. */
  parents: readonly CategoryRow<Category>[];
  categories: readonly Category[];
  selfUuid?: string | undefined;
  /** The left end of the buttons row: Delete, when editing. */
  start?: React.ReactNode;
}> = ({ title, description, form, onSubmit, submitLabel, saving, parents, categories, selfUuid, start }) => {
  const navigate = useNavigate();
  const paths = useCategoryPaths();
  const close = () => navigate(paths.list);
  // The breadcrumb's last step is the dialog, under the list's own entry.
  useBreadcrumb([], title);
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
      <Dialog.Content maxWidth="600px">
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {description}
        </Dialog.Description>
        <form onSubmit={(event) => void form.handleSubmit(onSubmit)(event)} noValidate>
          <Flex direction="column" gap="4">
            <CategoryFormFields form={form} parents={parents} categories={categories} selfUuid={selfUuid} />
            <FormActions start={start}>
              <Button size="3" type="button" variant="soft" color="gray" onClick={close}>
                Cancel
              </Button>
              <Button size="3" type="submit" loading={saving}>
                {submitLabel}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

// Add a category: the dialog at /categories/add, top-level, or under the category ?parent= names.
const AddCategoryDialog: React.FC = () => {
  const createCategoryMutation = useCreateCategoryMutation();
  const saving = createCategoryMutation.isPending;
  const navigate = useNavigate();
  const paths = useCategoryPaths();
  const { data: categories = EMPTY_LIST as Category[] } = useCategoriesQuery();
  const parents = useMemo(() => categoryParentChoices(categories, null), [categories]);
  // "Add subcategory" opens it with its parent chosen, when that one may take another level.
  const [searchParams] = useSearchParams();
  const asked = searchParams.get('parent');
  const parent = asked ? parents.find((p) => p.category.uuid === asked) : undefined;

  const form = useForm<CategoryFormData>({
    defaultValues: createDefaultCategoryForm(parent?.category.uuid ?? null),
    resolver: zodResolver(categoryCreateSchema) as never,
  });
  const { getValues, setValue } = form;
  // The categories may load after the dialog opens: the parent asked for is chosen once they do.
  useEffect(() => {
    if (parent) setValue('parent', parent.category.uuid);
  }, [parent, setValue]);

  const onSubmit = async () => {
    const formData = getValues();
    try {
      await createCategoryMutation.mutateAsync(categoryBody(formData, categories));

      toast.success('Category created successfully');
      navigate(paths.list);
    } catch (error) {
      logger.error({ err: error }, 'Failed to create category');
      toast.error(errorMessage(error, 'Failed to create category'));
    }
  };

  return (
    <CategoryDialog
      title={parent ? `Add a subcategory of ${parent.path}` : 'Add category'}
      description="A top-level category (Income, Expense or Other), or one under another, up to four levels deep."
      form={form}
      onSubmit={onSubmit}
      submitLabel="Create category"
      saving={saving}
      parents={parents}
      categories={categories}
    />
  );
};

// Edit a category: the dialog at /categories/:uuid/edit.
const EditCategoryDialog: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const { requestDelete, confirmSideChange } = useOutletContext<CategoryDialogContext>();
  const navigate = useNavigate();
  const paths = useCategoryPaths();

  const { data: categories = EMPTY_LIST as Category[], isLoading } = useCategoriesQuery();
  const category = useMemo(() => categories.find(c => c.uuid === uuid) ?? null, [categories, uuid]);
  const updateCategoryMutation = useUpdateCategoryMutation();
  const saving = updateCategoryMutation.isPending;

  const form = useForm<CategoryFormData>({
    defaultValues: createDefaultCategoryForm(),
    resolver: zodResolver(categoryCreateSchema) as never,
  });
  const { reset, getValues } = form;

  // Seed the form when the category loads; go back to the list if it can't be found.
  useEffect(() => {
    if (category) {
      reset({
        name: category.name,
        description: category.description || '',
        notes: category.notes || '',
        icon: category.icon ?? '',
        parent: category.parent_uuid ?? TOP_LEVEL,
        // Below the top it has none of its own: moved to the top, it keeps the side it has.
        designation: category.designation ?? category.side,
        goes_to: category.goes_to_uuid ?? NO_GOES_TO,
      });
    } else if (!isLoading && uuid) {
      toast.error('Failed to load category');
      navigate(paths.list);
    }
  }, [category, isLoading, uuid, navigate, reset, paths.list]);

  const onSubmit = async () => {
    if (!category) return;
    const formData = getValues();
    // A change of side (a new parent on another side, or another designation) is asked about first.
    const under = formData.parent === TOP_LEVEL ? null : (categories.find((c) => c.uuid === formData.parent) ?? null);
    if (!(await confirmSideChange(category, formSide(formData, categories), under))) return;
    try {
      await updateCategoryMutation.mutateAsync({ uuid: category.uuid, data: categoryBody(formData, categories, category.uuid) });

      toast.success('Category updated successfully');
      navigate(paths.list);
    } catch (error) {
      logger.error({ err: error, uuid }, 'Failed to update category');
      toast.error(errorMessage(error, 'Failed to update category'));
    }
  };

  // Nothing to edit yet (the list is loading), or no such category (the effect leaves).
  if (!category) return null;

  return (
    <CategoryDialog
      title="Edit category"
      description={`Change "${category.name}": its name, where it sits, its designation, its icon and notes.`}
      form={form}
      onSubmit={onSubmit}
      submitLabel="Save changes"
      saving={saving}
      parents={categoryParentChoices(categories, category)}
      categories={categories}
      selfUuid={category.uuid}
      start={
        <Button size="3" type="button" variant="soft" color="red" onClick={() => requestDelete(category)}>
          Delete
        </Button>
      }
    />
  );
};

export default CategoriesPage;
