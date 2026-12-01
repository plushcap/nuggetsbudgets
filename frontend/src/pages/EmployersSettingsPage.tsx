import React, { useMemo, useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Badge, Button, Dialog, DropdownMenu, Flex, IconButton, Table, Text, TextField } from '@radix-ui/themes';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { z } from 'zod';
import type { EmployerResponse, PaycheckCategoryNode, PaycheckCategoryRuleResponse } from '@nuggets/shared';
import {
  useCreatePaycheckCategoryRuleMutation,
  useDeleteEmployerMutation,
  useDeletePaycheckCategoryRuleMutation,
  useEmployersQuery,
  usePaycheckCategoriesQuery,
  usePaycheckCategoryRulesQuery,
  useUpdateEmployerMutation,
  useUpdatePaycheckCategoryRuleMutation,
} from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import { useSeededState } from '../hooks/useSeededState';
import { createDefaultPaycheckCategoryRuleForm, type PaycheckCategoryRuleFormData } from '../types/forms';
import { EMPTY_LIST } from '../utils/emptyList';
import { apiErrorMessage, errorCode } from '../utils/errors';
import { logger } from '../utils/logger';
import { treeCategories } from '../utils/paychecks';
import PageContainer, { PageStack } from '../components/PageContainer';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import FilterBar, { FilterChip } from '../components/FilterBar';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import FormActions from '../components/FormActions';
import FormSection, { FormField } from '../components/FormSection';
import SectionCard from '../components/SectionCard';
import ConfirmationDialog from '../components/ConfirmationDialog';
import { fieldErrorDescribedBy, fieldErrorProps } from '../components/forms/FieldError';
import EmployerDialog from '../components/paychecks/EmployerDialog';
import PaycheckCategoryPicker from '../components/paychecks/PaycheckCategoryPicker';
import { rowClick } from '../components/StretchedLink';
import { SMALL_TEXT } from '../components/templateStyles';
import NotFoundPage from './NotFoundPage';

const BASE = '/settings/employers';
/** Columns a phone's table leaves out; the EIN moves under the name there. */
const DESKTOP_ONLY = 'max-sm:hidden';
const PHONE_ONLY = 'sm:hidden';
const paychecksWords = (count: number) => `${count} ${count === 1 ? 'paycheck' : 'paychecks'}`;
const w2sWords = (count: number) => `${count} ${count === 1 ? 'W-2' : 'W-2s'}`;

/** What names an employer, so it is archived rather than deleted: "26 paychecks and 2 W-2s". */
const recordsWords = (employer: EmployerResponse) =>
  [employer.paycheck_count > 0 ? paychecksWords(employer.paycheck_count) : null, employer.w2_count > 0 ? w2sWords(employer.w2_count) : null]
    .filter(Boolean)
    .join(' and ');

/**
 * Settings → Employers: who pays the household's paychecks, at /settings/employers, and each
 * one's category rules at /settings/employers/:uuid. Members manage both: an import makes them.
 */
const EmployersSettingsPage: React.FC = () => (
  <Routes>
    <Route index element={<EmployerListPage />} />
    <Route path=":uuid" element={<EmployerRulesPage />} />
    <Route path="*" element={<NotFoundPage />} />
  </Routes>
);

/** The employers: add, rename, archive (hidden from the pickers, its paychecks and W-2s kept), delete one with neither. */
const EmployerListPage: React.FC = () => {
  const navigate = useNavigate();
  const [showArchived, setShowArchived] = useState(false);
  const query = useEmployersQuery(showArchived);
  const employers = query.data ?? EMPTY_LIST;
  const update = useUpdateEmployerMutation();
  const remove = useDeleteEmployerMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [editing, setEditing] = useState<{ employer: EmployerResponse | null } | null>(null);

  const setArchived = async (employer: EmployerResponse, archived: boolean) => {
    try {
      await update.mutateAsync({ uuid: employer.uuid, body: { archived } });
      toast.success(archived ? `${employer.name} archived` : `${employer.name} restored`);
    } catch (error) {
      logger.error({ err: error, uuid: employer.uuid }, 'Failed to archive employer');
      toast.error(apiErrorMessage(error, 'Failed to change the employer'));
    }
  };

  const requestDelete = async (employer: EmployerResponse) => {
    if (employer.paycheck_count > 0 || employer.w2_count > 0) {
      const has = employer.paycheck_count > 0 && employer.w2_count > 0 ? 'paychecks and W-2s' : employer.paycheck_count > 0 ? 'paychecks' : 'W-2s';
      await confirmAsync({
        title: `“${employer.name}” has ${has}`,
        message: `${recordsWords(employer)} name it, so it stays. Archive it instead: it leaves the pickers, and its ${has} keep it.`,
        confirmText: 'OK',
        variant: 'info',
      });
      return;
    }
    const confirmed = await confirmAsync({
      title: 'Delete employer',
      message: `Delete “${employer.name}” and its category rules? It has no paychecks or W-2s.`,
      confirmText: 'Delete',
      variant: 'danger',
      icon: <Trash2 size={24} />,
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(employer.uuid);
      toast.success(`${employer.name} deleted`);
    } catch (error) {
      logger.error({ err: error, uuid: employer.uuid }, 'Failed to delete employer');
      const code = errorCode(error);
      // Its counts were out of date: fetched again, the next Delete offers to archive it.
      if (code === 'EMPLOYER_HAS_PAYCHECKS' || code === 'EMPLOYER_HAS_W2S') void query.refetch();
      toast.error(
        code === 'EMPLOYER_HAS_PAYCHECKS'
          ? apiErrorMessage(error, 'It has paychecks now: archive it instead.')
          : code === 'EMPLOYER_HAS_W2S'
            ? apiErrorMessage(error, 'It has W-2s now: archive it instead.')
            : apiErrorMessage(error, 'Failed to delete the employer'),
      );
    }
  };

  const header = (
    <SettingsPageHeader
      eyebrow="Settings · This ledger"
      title="Employers"
      subtitle="Who pays the household’s paychecks and issues its W-2s, and each one’s category rules: how its stub’s line items are filed."
      primaryAction={{ label: 'Add employer', onClick: () => setEditing({ employer: null }) }}
    />
  );

  if (query.isError && !query.data) {
    return (
      <LoadError
        title="Couldn’t load the employers"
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
      <PageStack>
        <FilterBar label="Filter employers">
          <FilterChip pressed={showArchived} onPressedChange={setShowArchived}>
            Show archived
          </FilterChip>
        </FilterBar>
        {query.isLoading ? (
          <PageLoader label="Loading employers" />
        ) : (
          <TableCard
            label="Employers"
            minWidth="0"
            {...(employers.length === 0
              ? {
                  empty: (
                    <EmptyState
                      bare
                      title="No employers yet"
                      description="Add the employers whose paychecks the household records."
                      action={<Button onClick={() => setEditing({ employer: null })}>Add employer</Button>}
                    />
                  ),
                }
              : {})}
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Employer</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>EIN</Table.ColumnHeaderCell>
                <MoneyHeaderCell>Paychecks</MoneyHeaderCell>
                <MoneyHeaderCell>W-2s</MoneyHeaderCell>
                <ActionsHeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {employers.map((employer) => {
                const to = `${BASE}/${employer.uuid}`;
                return (
                  <TableRow key={employer.uuid} align="center" onClick={rowClick(() => navigate(to))}>
                    <Table.RowHeaderCell>
                      <Flex direction="column" minWidth="0">
                        <Flex align="center" gap="2" wrap="wrap">
                          <RowLink to={to}>{employer.name}</RowLink>
                          {employer.archived && (
                            <Badge color="gray" variant="soft" size="1">
                              Archived
                            </Badge>
                          )}
                        </Flex>
                        {employer.ein && (
                          <Text color="gray" weight="regular" className={`${SMALL_TEXT} ${PHONE_ONLY}`}>
                            EIN {employer.ein}
                          </Text>
                        )}
                        {employer.notes && (
                          <Text color="gray" weight="regular" className={`${SMALL_TEXT} line-clamp-2`}>
                            {employer.notes}
                          </Text>
                        )}
                      </Flex>
                    </Table.RowHeaderCell>
                    <Table.Cell className={DESKTOP_ONLY}>
                      {employer.ein ? <Text className="whitespace-nowrap">{employer.ein}</Text> : <Text color="gray">—</Text>}
                    </Table.Cell>
                    <MoneyCell>
                      <Text aria-label={paychecksWords(employer.paycheck_count)} {...(employer.paycheck_count === 0 ? { color: 'gray' as const, weight: 'regular' as const } : {})}>
                        {employer.paycheck_count}
                      </Text>
                    </MoneyCell>
                    <MoneyCell>
                      <Text aria-label={w2sWords(employer.w2_count)} {...(employer.w2_count === 0 ? { color: 'gray' as const, weight: 'regular' as const } : {})}>
                        {employer.w2_count}
                      </Text>
                    </MoneyCell>
                    <ActionsCell>
                      <IconButton variant="ghost" color="gray" aria-label={`Edit ${employer.name}`} onClick={() => setEditing({ employer })}>
                        <Pencil size={15} />
                      </IconButton>
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger>
                          <IconButton variant="ghost" color="gray" aria-label={`More for ${employer.name}`}>
                            <MoreHorizontal size={16} />
                          </IconButton>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="end">
                          <DropdownMenu.Item asChild>
                            <Link to={to}>Category rules</Link>
                          </DropdownMenu.Item>
                          <DropdownMenu.Item onSelect={() => setEditing({ employer })}>Edit…</DropdownMenu.Item>
                          <DropdownMenu.Item onSelect={() => void setArchived(employer, !employer.archived)}>{employer.archived ? 'Restore' : 'Archive'}</DropdownMenu.Item>
                          <DropdownMenu.Separator />
                          <DropdownMenu.Item color="red" onSelect={() => void requestDelete(employer)}>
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
        )}
      </PageStack>
      <EmployerDialog open={editing !== null} employer={editing?.employer ?? null} onClose={() => setEditing(null)} />
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

/** Change the category a rule files its description under. */
const RuleCategoryDialog: React.FC<{ rule: PaycheckCategoryRuleResponse | null; categories: readonly PaycheckCategoryNode[]; onClose: () => void }> = ({
  rule,
  categories,
  onClose,
}) => {
  const update = useUpdatePaycheckCategoryRuleMutation();
  const [choice, setChoice] = useSeededState<string | null>(() => rule?.category.uuid ?? null, [rule]);
  const save = async () => {
    if (!rule || !choice) return;
    try {
      await update.mutateAsync({ uuid: rule.uuid, body: { category_uuid: choice } });
      toast.success('Rule saved');
      onClose();
    } catch (error) {
      logger.error({ err: error, uuid: rule.uuid }, 'Failed to update paycheck category rule');
      toast.error(apiErrorMessage(error, 'Failed to save the rule'));
    }
  };
  return (
    <Dialog.Root open={rule !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="480px">
        <Dialog.Title>File “{rule?.match_text}” under…</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          New line items with this description are filed under the category chosen. Line items already saved keep theirs.
        </Dialog.Description>
        <Flex direction="column" gap="4">
          <FormSection columns={1}>
            <FormField label="Category" htmlFor="rule-category" labelId="rule-category-label">
              <PaycheckCategoryPicker id="rule-category" aria-labelledby="rule-category-label" categories={categories} value={choice} onChange={(uuid) => setChoice(uuid)} />
            </FormField>
          </FormSection>
          <FormActions>
            <Button size="3" variant="soft" color="gray" onClick={onClose}>
              Cancel
            </Button>
            <Button size="3" onClick={() => void save()} loading={update.isPending} disabled={!choice}>
              Save rule
            </Button>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

/** The add-rule form's checks, before anything is sent; the server checks the same. */
const ruleFormSchema = z.object({
  description: z
    .string()
    .refine((value) => value.trim() !== '', 'Enter the description as the stub prints it.')
    .refine((value) => value.trim().length <= 200, 'A description must be 200 characters or fewer.'),
  category_uuid: z
    .string()
    .nullable()
    .refine((value) => !!value, 'Choose the category it files line items under.'),
});

/** Add a rule: a description as the stub prints it, and the category its line items are filed under. */
const AddRuleCard: React.FC<{ employer: EmployerResponse; categories: readonly PaycheckCategoryNode[] }> = ({ employer, categories }) => {
  const create = useCreatePaycheckCategoryRuleMutation();
  const {
    control,
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors },
  } = useForm<PaycheckCategoryRuleFormData>({ defaultValues: createDefaultPaycheckCategoryRuleForm(), resolver: zodResolver(ruleFormSchema) as never });

  const addRule = async (values: PaycheckCategoryRuleFormData) => {
    if (!values.category_uuid) return;
    try {
      await create.mutateAsync({ employer_uuid: employer.uuid, description: values.description.trim(), category_uuid: values.category_uuid });
      toast.success('Rule added');
      reset(createDefaultPaycheckCategoryRuleForm());
    } catch (error) {
      logger.error({ err: error, employerUuid: employer.uuid }, 'Failed to add paycheck category rule');
      if (errorCode(error) === 'RULE_EXISTS') {
        setError('description', { message: 'This employer has a rule for this description already: change its category below.' });
        return;
      }
      toast.error(apiErrorMessage(error, 'Failed to add the rule'));
    }
  };

  return (
    <SectionCard label="Add a rule" padded>
      <form onSubmit={(event) => void handleSubmit(addRule)(event)} noValidate aria-label="Add a rule">
        <Flex direction="column" gap="3">
          <FormSection>
            <FormField label="Description on the stub" htmlFor="new-rule-description" required error={errors.description?.message}>
              <TextField.Root
                id="new-rule-description"
                size="3"
                maxLength={200}
                autoComplete="off"
                placeholder="e.g. MED PRETAX"
                {...register('description')}
                {...fieldErrorProps('new-rule-description', errors.description)}
              />
            </FormField>
            <FormField label="Category" htmlFor="new-rule-category" labelId="new-rule-category-label" required error={errors.category_uuid?.message}>
              <Controller
                control={control}
                name="category_uuid"
                render={({ field }) => (
                  <PaycheckCategoryPicker
                    id="new-rule-category"
                    aria-labelledby="new-rule-category-label"
                    aria-describedby={fieldErrorDescribedBy('new-rule-category', errors.category_uuid)}
                    categories={categories}
                    value={field.value}
                    onChange={(uuid) => field.onChange(uuid)}
                  />
                )}
              />
            </FormField>
          </FormSection>
          <FormActions divider={false}>
            <Button size="2" type="submit" loading={create.isPending}>
              Add rule
            </Button>
          </FormActions>
        </Flex>
      </form>
    </SectionCard>
  );
};

/** One employer's category rules: each description as it is compared, and the category it files line items under. */
const EmployerRulesPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const employersQuery = useEmployersQuery(true);
  const employer = employersQuery.data?.find((e) => e.uuid === uuid);
  const rulesQuery = usePaycheckCategoryRulesQuery(employer?.uuid);
  const rules = rulesQuery.data ?? EMPTY_LIST;
  const { data: tree } = usePaycheckCategoriesQuery();
  const categories = useMemo(() => treeCategories(tree), [tree]);
  const remove = useDeletePaycheckCategoryRuleMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [editing, setEditing] = useState<PaycheckCategoryRuleResponse | null>(null);

  if (employersQuery.isLoading) {
    return (
      <PageContainer>
        <PageLoader label="Loading the employer" />
      </PageContainer>
    );
  }
  if (employersQuery.isError && !employersQuery.data) {
    return (
      <LoadError
        title="Couldn’t load the employer"
        message="The server didn’t answer, or failed to. Try again in a moment."
        error={employersQuery.error}
        onRetry={() => void employersQuery.refetch()}
        retrying={employersQuery.isFetching}
      />
    );
  }
  if (!employer) {
    return (
      <PageContainer>
        <SettingsPageHeader eyebrow="Settings · Employers" title="Employer not found" backPath={BASE} />
        <EmptyState
          title="Employer not found"
          description="It may have been deleted."
          action={
            <Button asChild variant="soft" color="gray">
              <Link to={BASE}>Back to employers</Link>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  const requestDelete = async (rule: PaycheckCategoryRuleResponse) => {
    const confirmed = await confirmAsync({
      title: 'Delete rule',
      message: `Stop filing “${rule.match_text}” under ${rule.category.path}? Line items already saved keep their category; the next line item with this description is filed by hand, and makes a new rule.`,
      confirmText: 'Delete',
      variant: 'danger',
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(rule.uuid);
      toast.success('Rule deleted');
    } catch (error) {
      logger.error({ err: error, uuid: rule.uuid }, 'Failed to delete paycheck category rule');
      toast.error(apiErrorMessage(error, 'Failed to delete the rule'));
    }
  };

  return (
    <PageContainer>
      <SettingsPageHeader
        eyebrow="Settings · Employers"
        title={employer.name}
        subtitle="Its category rules: each line item description on its stub, and the category such a line item is filed under."
        backPath={BASE}
      />
      <PageStack>
        <Notice title="How rules are made">
          The first time a description is filed under a category for this employer, a rule is made for it. A rule changes only here: filing one
          line item differently doesn&apos;t rewrite it. Descriptions are compared in lower case, with their spaces collapsed.
          {employer.archived && ' This employer is archived.'}
        </Notice>

        <AddRuleCard employer={employer} categories={categories} />

        {rulesQuery.isLoading ? (
          <PageLoader label="Loading rules" />
        ) : rulesQuery.isError ? (
          <Notice
            tone="danger"
            title="The rules didn’t load"
            actions={
              <Button size="2" variant="soft" color="gray" onClick={() => void rulesQuery.refetch()} loading={rulesQuery.isFetching}>
                Try again
              </Button>
            }
          >
            The server didn’t answer, or failed to.
          </Notice>
        ) : (
          <TableCard
            title="Category rules"
            minWidth="0"
            {...(rules.length === 0
              ? { empty: <EmptyState bare compact level="none" title="No rules yet" description="They are made as this employer's line items are filed, or add one above." /> }
              : {})}
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Description</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Filed under</Table.ColumnHeaderCell>
                <ActionsHeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {rules.map((rule) => (
                <TableRow key={rule.uuid} align="center">
                  <Table.RowHeaderCell>
                    <Text weight="medium">{rule.match_text}</Text>
                  </Table.RowHeaderCell>
                  <Table.Cell>
                    <Text color="gray">{rule.category.path}</Text>
                  </Table.Cell>
                  <ActionsCell>
                    <IconButton variant="ghost" color="gray" aria-label={`Change the category for ${rule.match_text}`} onClick={() => setEditing(rule)}>
                      <Pencil size={15} />
                    </IconButton>
                    <IconButton variant="ghost" color="gray" aria-label={`Delete the rule for ${rule.match_text}`} onClick={() => void requestDelete(rule)}>
                      <Trash2 size={15} />
                    </IconButton>
                  </ActionsCell>
                </TableRow>
              ))}
            </Table.Body>
          </TableCard>
        )}
      </PageStack>
      <RuleCategoryDialog rule={editing} categories={categories} onClose={() => setEditing(null)} />
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default EmployersSettingsPage;
