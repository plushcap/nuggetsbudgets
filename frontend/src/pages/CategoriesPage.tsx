import React, { useEffect, useMemo, useState } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { categoryCreateSchema } from '@nuggets/shared';
import { Routes, Route, Link, Outlet, useLocation, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import { CornerDownRight, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { Button, Dialog, DropdownMenu, Flex, IconButton, Select, Table, Text } from '@radix-ui/themes';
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
import { SMALL_TEXT } from '../components/templateStyles';
import DeleteCategoryDialog from '../components/categories/DeleteCategoryDialog';
import CategoryFormFields, { type CategoryFormData, TOP_LEVEL, createDefaultCategoryForm } from '../components/forms/CategoryFormFields';
import { categoryBranches, categoryParentChoices, categoryPath, hasSubcategories } from '../utils/categoryTree';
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
  /** Add a subcategory: the add dialog with its parent chosen. */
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

/** What the list hands the dialog its route shows: how to ask to delete a category. */
interface CategoryDialogContext {
  requestDelete: (category: Category) => void;
}

/** Why a category with subcategories can't go under another: said where its parent would be chosen. */
const TOP_LEVEL_ONLY =
  'It has subcategories, so it stays top-level: categories go two levels deep. Move its subcategories out first to put it under another.';

const subcategoriesWords = (count: number): string => `${count} ${count === 1 ? 'subcategory' : 'subcategories'}`;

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

/** The category's other fields as they are, for a PUT that only moves it (a PUT replaces the category). */
const movedBody = (category: Category, parentUuid: string | null): CategoryWriteBody => ({
  name: category.name,
  icon: category.icon ?? 'Tag',
  description: category.description,
  notes: category.notes,
  parent_uuid: parentUuid,
});

const CategoryListPage: React.FC = () => {
  const navigate = useNavigate();
  const paths = useCategoryPaths();
  const { data: categories = EMPTY_LIST as Category[], isLoading: loading, refetch: refetchCategories } = useCategoriesQuery();
  const deleteCategoryMutation = useDeleteCategoryMutation();
  const updateCategoryMutation = useUpdateCategoryMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [searchTerm, setSearchTerm] = useState('');
  useHideGlobalSearch();

  // The tree in the server's order: each top-level category, then its subcategories. A search keeps
  // a branch whose category matches (all of it), else the subcategories that match, under their
  // parent, so a match is always seen where it sits.
  const rows = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    const matches = (category: Category) =>
      !term || [category.name, category.description, category.notes].some((text) => text?.toLowerCase().includes(term));
    return categoryBranches(categories).flatMap(({ category, children }) => {
      if (matches(category)) return [category, ...children];
      const found = children.filter(matches);
      return found.length > 0 ? [category, ...found] : [];
    });
  }, [categories, searchTerm]);

  // A category budget items are in: the dialog asking where they go is open for it.
  const [moving, setMoving] = useState<{ category: Category; count: number } | null>(null);
  // "Move to…": the category, and the parent chosen (TOP_LEVEL for none).
  const [placing, setPlacing] = useState<{ category: Category; parent: string } | null>(null);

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
        // A subcategory was put under it meanwhile.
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
        message: `A category with subcategories can’t be deleted. Move its ${subcategoriesWords(subcategories.length)} to another category (Move to…), or delete them, first.`,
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
      message: `Are you sure you want to delete "${category.name}"? This action cannot be undone.`,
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
  const dialogContext: CategoryDialogContext = { requestDelete: (category) => void requestDelete(category) };

  const confirmPlace = async () => {
    if (!placing) return;
    const { category, parent } = placing;
    const parentUuid = parent === TOP_LEVEL ? null : parent;
    if (parentUuid === category.parent_uuid) {
      setPlacing(null);
      return;
    }
    try {
      await updateCategoryMutation.mutateAsync({ uuid: category.uuid, data: movedBody(category, parentUuid) });
      const parentName = categories.find((c) => c.uuid === parentUuid)?.name;
      toast.success(parentName ? `${category.name} moved under ${parentName}` : `${category.name} moved to the top level`);
      setPlacing(null);
    } catch (error) {
      logger.error({ err: error, categoryUuid: category.uuid }, 'Failed to move category');
      // The server's reason: the name taken there, a parent past two levels.
      toast.error(apiErrorMessage(error, 'Failed to move category'));
    }
  };

  const header = (
    <SettingsPageHeader
      eyebrow="Settings · This ledger"
      title="Budget categories"
      subtitle="Groups for budget items, two levels deep: categories and their subcategories."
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
        description="Add a category to group budget items under, then subcategories under it."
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
        <Notice title="Categories and tags">
          Categories group budget items, and a category can have subcategories (Home › Utilities). Tags label transactions across budget
          items.
        </Notice>

        <FilterBar label="Filter categories">
          <FilterSearch label="Search categories" value={searchTerm} onChange={setSearchTerm} />
        </FilterBar>

        <TableCard label="Budget categories" minWidth="0" empty={empty}>
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Category</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell className="max-md:hidden">Description</Table.ColumnHeaderCell>
              <MoneyHeaderCell className="whitespace-nowrap">
                <Text className="max-sm:hidden">Budget items</Text>
                <Text className="sm:hidden">Items</Text>
              </MoneyHeaderCell>
              <ActionsHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((category) => {
              const parent = category.parent_uuid === null ? undefined : categories.find((c) => c.uuid === category.parent_uuid);
              const count = category.budget_item_count;
              const subCount = parent ? 0 : categories.filter((c) => c.parent_uuid === category.uuid).length;
              // Its path names its controls: two subcategories may share a name under different parents.
              const label = parent ? categoryPath(category, categories) : category.name;
              return (
                <TableRow key={category.uuid} align="center" onClick={rowClick(() => navigate(paths.edit(category)))}>
                  <Table.RowHeaderCell>
                    {/* A subcategory sits under its parent, indented after a corner arrow. */}
                    <Flex align="center" gap="3" minWidth="0" pl={parent ? '5' : '0'}>
                      {parent && <CornerDownRight aria-hidden size={14} className="shrink-0 text-[var(--gray-9)]" />}
                      <CategoryIcon icon={category.icon} />
                      <Flex direction="column" minWidth="0">
                        <RowLink to={paths.edit(category)} {...(parent ? { 'aria-label': label } : {})}>
                          {category.name}
                        </RowLink>
                        {subCount > 0 && (
                          <Text color="gray" weight="regular" className={SMALL_TEXT}>
                            {subcategoriesWords(subCount)}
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
                      <Link to={paths.edit(category)} aria-label={`Edit ${label}`}>
                        <Pencil size={15} />
                      </Link>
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
                        {!parent && (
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
          A category with subcategories can’t be deleted or put under another: move its subcategories out, or delete them, first. Deleting a
          category budget items are in asks where they go.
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
 * "Move to…": the top level, or a top-level category, as the server takes a move
 * (categoryParentChoices). A category with subcategories can only stay top-level: the dialog says so.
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
  const topOnly = category !== null && hasSubcategories(category, categories);
  return (
    <Dialog.Root open={placing !== null} onOpenChange={(open) => !open && onCancel()}>
      <Dialog.Content maxWidth="440px">
        <Dialog.Title>Move “{category?.name}”</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Choose the category to put it under, or the top level. Its budget items stay in it.
        </Dialog.Description>
        <Flex direction="column" gap="4">
          {placing && (
            <FormSection columns={1}>
              <FormField label="Under" htmlFor="move-category-parent" {...(topOnly ? { hint: TOP_LEVEL_ONLY } : {})}>
                <Select.Root size="3" value={placing.parent} onValueChange={onParentChange} disabled={topOnly}>
                  <Select.Trigger id="move-category-parent" />
                  <Select.Content>
                    <Select.Item value={TOP_LEVEL}>Top level (no parent)</Select.Item>
                    {choices.map((parent) => (
                      <Select.Item key={parent.uuid} value={parent.uuid}>
                        {parent.name}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </FormField>
            </FormSection>
          )}
          <FormActions>
            <Dialog.Close>
              <Button size="3" variant="soft" color="gray">
                Cancel
              </Button>
            </Dialog.Close>
            <Button size="3" onClick={onConfirm} loading={saving} disabled={topOnly}>
              Move category
            </Button>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

// The body a create or an update sends. A PUT replaces the category, so every field is sent: an
// empty description or notes as none (null), and its parent (null: the top level).
const categoryBody = (formData: CategoryFormData): CategoryWriteBody => ({
  name: formData.name.trim(),
  description: formData.description?.trim() || null,
  notes: formData.notes?.trim() || null,
  icon: formData.icon,
  parent_uuid: formData.parent === TOP_LEVEL ? null : formData.parent,
});

/** The add and edit dialogs' frame: the title, the fields, and the closing row of buttons. Closing it goes back to the list. */
const CategoryDialog: React.FC<{
  title: string;
  description: string;
  form: UseFormReturn<CategoryFormData>;
  onSubmit: () => Promise<void>;
  submitLabel: string;
  saving: boolean;
  /** The top-level categories it may go under. */
  parents: readonly Category[];
  /** Why it can only be top-level, when it has subcategories. */
  topLevelOnly?: string | undefined;
  /** The left end of the buttons row: Delete, when editing. */
  start?: React.ReactNode;
}> = ({ title, description, form, onSubmit, submitLabel, saving, parents, topLevelOnly, start }) => {
  const navigate = useNavigate();
  const paths = useCategoryPaths();
  const close = () => navigate(paths.list);
  // The breadcrumb's last step is the dialog, under the list's own entry.
  useBreadcrumb([], title);
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
      <Dialog.Content maxWidth="560px">
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {description}
        </Dialog.Description>
        <form onSubmit={(event) => void form.handleSubmit(onSubmit)(event)} noValidate>
          <Flex direction="column" gap="4">
            <CategoryFormFields form={form} parents={parents} topLevelOnly={topLevelOnly} />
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
  // "Add subcategory" opens it with its parent chosen, when that is a top-level category.
  const [searchParams] = useSearchParams();
  const asked = searchParams.get('parent');
  const parent = asked ? parents.find((p) => p.uuid === asked) : undefined;

  const form = useForm<CategoryFormData>({
    defaultValues: createDefaultCategoryForm(parent?.uuid ?? null),
    resolver: zodResolver(categoryCreateSchema) as never,
  });
  const { getValues, setValue } = form;
  // The categories may load after the dialog opens: the parent asked for is chosen once they do.
  useEffect(() => {
    if (parent) setValue('parent', parent.uuid);
  }, [parent, setValue]);

  const onSubmit = async () => {
    const formData = getValues();
    try {
      await createCategoryMutation.mutateAsync(categoryBody(formData));

      toast.success('Category created successfully');
      navigate(paths.list);
    } catch (error) {
      logger.error({ err: error }, 'Failed to create category');
      toast.error(errorMessage(error, 'Failed to create category'));
    }
  };

  return (
    <CategoryDialog
      title={parent ? `Add a subcategory of ${parent.name}` : 'Add category'}
      description="A group budget items are listed under: top-level, or a subcategory of a top-level category."
      form={form}
      onSubmit={onSubmit}
      submitLabel="Create category"
      saving={saving}
      parents={parents}
    />
  );
};

// Edit a category: the dialog at /categories/:uuid/edit.
const EditCategoryDialog: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const { requestDelete } = useOutletContext<CategoryDialogContext>();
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
      });
    } else if (!isLoading && uuid) {
      toast.error('Failed to load category');
      navigate(paths.list);
    }
  }, [category, isLoading, uuid, navigate, reset, paths.list]);

  const onSubmit = async () => {
    if (!category) return;
    const formData = getValues();
    try {
      await updateCategoryMutation.mutateAsync({ uuid: category.uuid, data: categoryBody(formData) });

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
      description={`Change "${category.name}": its name, where it sits, its icon and notes.`}
      form={form}
      onSubmit={onSubmit}
      submitLabel="Save changes"
      saving={saving}
      parents={categoryParentChoices(categories, category)}
      topLevelOnly={hasSubcategories(category, categories) ? TOP_LEVEL_ONLY : undefined}
      start={
        <Button size="3" type="button" variant="soft" color="red" onClick={() => requestDelete(category)}>
          Delete
        </Button>
      }
    />
  );
};

export default CategoriesPage;
