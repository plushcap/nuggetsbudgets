import React, { useEffect, useMemo, useState } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { categoryCreateSchema } from '@nuggets/shared';
import { Routes, Route, Link, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { Badge, Button, Dialog, DropdownMenu, Flex, IconButton, Table, Text } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { logger } from '../utils/logger';
import { apiErrorMessage, errorCode, errorMessage } from '../utils/errors';
import { EMPTY_LIST } from '../utils/emptyList';
import { type Category, type CategoryWriteBody } from '../services/api';
import {
  useBudgetItemsQuery,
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
import { rowClick } from '../components/StretchedLink';
import { useBreadcrumb, useHideGlobalSearch } from '../components/shell/pageChrome';
import { SMALL_TEXT } from '../components/templateStyles';
import DeleteCategoryDialog from '../components/categories/DeleteCategoryDialog';
import CategoryFormFields, { type CategoryFormData, createDefaultCategoryForm } from '../components/forms/CategoryFormFields';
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
  edit: (category: Pick<Category, 'uuid'>) => string;
}
function useCategoryPaths(): CategoryPaths {
  const { pathname } = useLocation();
  const list = pathname === SETTINGS_BASE || pathname.startsWith(`${SETTINGS_BASE}/`) ? SETTINGS_BASE : '/categories';
  return useMemo(() => ({ list, add: `${list}/add`, edit: (category) => `${list}/${category.uuid}/edit` }), [list]);
}

/** What the list hands the dialog its route shows: how to ask to delete a category. */
interface CategoryDialogContext {
  requestDelete: (category: Category) => void;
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

/** A category's priority in words: its own text (categories.priority has no list; 'Undefined' is none). */
const priorityOf = (category: Category): string | null =>
  category.priority && category.priority !== 'Undefined' ? category.priority : null;

const itemsWords = (count: number): string => `${count} budget ${count === 1 ? 'item' : 'items'}`;

const CategoryListPage: React.FC = () => {
  const navigate = useNavigate();
  const paths = useCategoryPaths();
  const { data: categories = EMPTY_LIST as Category[], isLoading: loading, refetch: refetchCategories } = useCategoriesQuery();
  // How many budget items sit in each category: counted from the ledger's budget items, which
  // carry their category's id. Unknown (a dash) until they load.
  const { data: budgetItems } = useBudgetItemsQuery({ meta: { suppressErrorToast: true } });
  const itemCounts = useMemo(() => {
    if (!budgetItems) return null;
    const counts = new Map<number, number>();
    for (const item of budgetItems) {
      if (item.category_id != null) counts.set(item.category_id, (counts.get(item.category_id) ?? 0) + 1);
    }
    return counts;
  }, [budgetItems]);
  const deleteCategoryMutation = useDeleteCategoryMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [searchTerm, setSearchTerm] = useState('');
  useHideGlobalSearch();

  const filteredCategories = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    if (!term) return categories;
    return categories.filter((category) =>
      [category.name, category.description, category.notes, category.priority].some((text) => text?.toLowerCase().includes(term)),
    );
  }, [categories, searchTerm]);

  // A category budget items are in: the dialog asking where they go is open for it.
  const [moving, setMoving] = useState<{ category: Category; count: number } | null>(null);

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
    // Budget items are in it: ask where they go, and move them in the same request as the delete.
    // (While the budget items haven't loaded, the count is unknown: the server refuses a delete of
    // one in use, and says so.)
    const count = itemCounts?.get(category.id) ?? 0;
    if (count > 0) {
      setMoving({ category, count });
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

  const header = (
    <SettingsPageHeader
      eyebrow="Settings · This ledger"
      title="Budget categories"
      subtitle="Groups for budget items on the Budget page."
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
    filteredCategories.length > 0 ? undefined : searchTerm.trim() ? (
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
        description="Add a category to group budget items under on the Budget page."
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
          Categories group budget items on the Budget page. Tags label transactions across budget items.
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
              <Table.ColumnHeaderCell className="max-sm:hidden">Priority</Table.ColumnHeaderCell>
              <ActionsHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {filteredCategories.map((category) => {
              const priority = priorityOf(category);
              const count = itemCounts?.get(category.id) ?? 0;
              return (
                <TableRow key={category.uuid} align="center" onClick={rowClick(() => navigate(paths.edit(category)))}>
                  <Table.RowHeaderCell>
                    <Flex align="center" gap="3" minWidth="0">
                      <CategoryIcon icon={category.icon} />
                      <Flex direction="column" minWidth="0">
                        <Flex align="center" gap="2" wrap="wrap">
                          <RowLink to={paths.edit(category)}>{category.name}</RowLink>
                          {priority && (
                            <Badge color="gray" className="sm:hidden">
                              {priority}
                            </Badge>
                          )}
                        </Flex>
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
                    {itemCounts ? (
                      <Text {...(count === 0 ? { color: 'gray' as const, weight: 'regular' as const } : {})} aria-label={itemsWords(count)}>
                        {count}
                      </Text>
                    ) : (
                      <Text color="gray" weight="regular">
                        —
                      </Text>
                    )}
                  </MoneyCell>
                  <Table.Cell className="max-sm:hidden">
                    {priority ? <Badge color="gray">{priority}</Badge> : <Text color="gray">—</Text>}
                  </Table.Cell>
                  <ActionsCell>
                    <IconButton asChild variant="ghost" color="gray">
                      <Link to={paths.edit(category)} aria-label={`Edit ${category.name}`}>
                        <Pencil size={15} />
                      </Link>
                    </IconButton>
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger>
                        <IconButton variant="ghost" color="gray" aria-label={`More for ${category.name}`}>
                          <MoreHorizontal size={16} />
                        </IconButton>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Content align="end">
                        <DropdownMenu.Item asChild>
                          <Link to={paths.edit(category)}>Edit category</Link>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item asChild>
                          <Link to="/budgets">Open the budget</Link>
                        </DropdownMenu.Item>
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
      </PageStack>

      {/* The add or edit dialog, when the address names one. */}
      <Outlet context={dialogContext} />
      <ConfirmationDialog {...dialogProps} />
      {moving && (
        <DeleteCategoryDialog
          key={moving.category.uuid}
          category={moving.category}
          count={moving.count}
          others={categories.filter((other) => other.uuid !== moving.category.uuid)}
          deleting={deleteCategoryMutation.isPending}
          onConfirm={(moveTo) => void confirmMove(moveTo)}
          onCancel={() => setMoving(null)}
        />
      )}
    </PageContainer>
  );
};

// The body a create or an update sends. A PUT replaces the category, so every field is
// sent: an empty description or notes, and the 'Undefined' priority, as none (null).
const categoryBody = (formData: CategoryFormData): CategoryWriteBody => ({
  name: formData.name.trim(),
  description: formData.description?.trim() || null,
  priority: formData.priority && formData.priority !== 'Undefined' ? formData.priority : null,
  notes: formData.notes?.trim() || null,
  icon: formData.icon,
});

/** The add and edit dialogs' frame: the title, the fields, and the closing row of buttons. Closing it goes back to the list. */
const CategoryDialog: React.FC<{
  title: string;
  description: string;
  form: UseFormReturn<CategoryFormData>;
  onSubmit: () => Promise<void>;
  submitLabel: string;
  saving: boolean;
  /** The left end of the buttons row: Delete, when editing. */
  start?: React.ReactNode;
}> = ({ title, description, form, onSubmit, submitLabel, saving, start }) => {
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
            <CategoryFormFields form={form} />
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

// Add a category: the dialog at /categories/add.
const AddCategoryDialog: React.FC = () => {
  const createCategoryMutation = useCreateCategoryMutation();
  const saving = createCategoryMutation.isPending;
  const navigate = useNavigate();
  const paths = useCategoryPaths();

  const form = useForm<CategoryFormData>({
    defaultValues: createDefaultCategoryForm(),
    resolver: zodResolver(categoryCreateSchema) as never,
  });
  const { getValues } = form;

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
      title="Add category"
      description="A group budget items are listed under on the Budget page."
      form={form}
      onSubmit={onSubmit}
      submitLabel="Create category"
      saving={saving}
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
        priority: category.priority || 'Undefined',
        notes: category.notes || '',
        icon: category.icon ?? ''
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
      description={`Change "${category.name}": its name, priority, icon and notes.`}
      form={form}
      onSubmit={onSubmit}
      submitLabel="Save changes"
      saving={saving}
      start={
        <Button size="3" type="button" variant="soft" color="red" onClick={() => requestDelete(category)}>
          Delete
        </Button>
      }
    />
  );
};

export default CategoriesPage;
