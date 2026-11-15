import React, { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { UNREADABLE_REQUIRED_AMOUNT_MESSAGE, withUnreadableAmounts } from '../components/forms/optionalAmount';
import { goalCreateSchema } from '@nuggets/shared';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { centsOf, centsToAmount } from '../utils/currency';
import { logger } from '../utils/logger';
import { ChevronDown, X } from 'lucide-react';
import { type Account } from '../services/api';
import {
  useGoalQuery,
  useAccountsQuery,
  useBudgetItemsQuery,
  useUpdateGoalMutation,
  useUploadGoalImageMutation,
  useDeleteGoalImageMutation,
  useAssociateAccountWithGoalMutation,
  useRemoveAccountFromGoalMutation,
  useAssociateBudgetItemWithGoalMutation,
  useRemoveBudgetItemFromGoalMutation,
} from '../hooks/queries';
import toast from 'react-hot-toast';
import { Button, DropdownMenu, Flex, IconButton, Table, Text } from '@radix-ui/themes';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import DetailLayout from '../components/DetailLayout';
import FormCard from '../components/FormCard';
import FormActions from '../components/FormActions';
import SectionCard from '../components/SectionCard';
import KeyValueList, { KeyValueRow } from '../components/KeyValueList';
import ProgressBar from '../components/ProgressBar';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../components/TableCard';
import { Money } from '../components/LedgerMoneyFormat';
import { SMALL_TEXT } from '../components/templateStyles';
import { useBreadcrumb } from '../components/shell/pageChrome';
import BudgetItemNamespaceTags from '../components/BudgetItemNamespaceTags';
import GoalFormFields, { type GoalFormData, createDefaultGoalForm } from '../components/forms/GoalFormFields';
import { useSeededState } from '../hooks/useSeededState';
import { DateUtils } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { errorStatus } from '../utils/errors';
import PageContainer from '../components/PageContainer';

const EditGoalPage: React.FC = () => {
  const navigate = useNavigate();
  const { uuid } = useParams<{ uuid: string }>();
  const goalQuery = useGoalQuery(uuid);
  const { data: goalData, isLoading: loading } = goalQuery;
  const goal = goalData?.goal ?? null;

  const { data: allAccounts = [] } = useAccountsQuery();
  const availableAccounts = allAccounts.filter((a: Account) => !a.hide_account && !a.close_account);
  const { data: allBudgetItems = [] } = useBudgetItemsQuery();
  // Only show envelope items (rollover=true)
  const availableBudgetItems = allBudgetItems.filter(b => b.rollover);

  const updateGoalMutation = useUpdateGoalMutation();
  const uploadGoalImageMutation = useUploadGoalImageMutation();
  const deleteGoalImageMutation = useDeleteGoalImageMutation();
  const associateAccountMutation = useAssociateAccountWithGoalMutation();
  const removeAccountMutation = useRemoveAccountFromGoalMutation();
  const associateBudgetItemMutation = useAssociateBudgetItemWithGoalMutation();
  const removeBudgetItemMutation = useRemoveBudgetItemFromGoalMutation();
  const saving = updateGoalMutation.isPending || uploadGoalImageMutation.isPending;

  // Form state via react-hook-form (shared goalCreateSchema for validation).
  const form = useForm<GoalFormData>({
    defaultValues: createDefaultGoalForm(),
    resolver: withUnreadableAmounts(zodResolver(goalCreateSchema), { target_amount: UNREADABLE_REQUIRED_AMOUNT_MESSAGE }) as never,
  });
  const { handleSubmit, reset, getValues } = form;

  // Image (existing string path or a newly-chosen File) kept outside RHF; both
  // start as the goal's image each time it loads.
  const [goalImage, setGoalImage] = useSeededState<string | File | null>(
    (current) => (goal ? goal.image_path || null : (current ?? null)),
    [goal],
  );
  const [imagePreview, setImagePreview] = useSeededState<string | null>(
    (current) => (goal ? goal.image_path || null : (current ?? null)),
    [goal],
  );

  // The header's breadcrumb: Goals / the goal / Edit.
  useBreadcrumb(goal && uuid ? [{ label: goal.name, to: `/goals/${uuid}/view` }] : [], 'Edit');

  // Populate the form when the goal loads.
  useEffect(() => {
    if (!goal) return;
    reset({
      name: goal.name,
      description: goal.description || '',
      // A goal made as a budget item has no target or date: the form asks for them.
      target_amount: goal.target_amount ?? 0,
      // split always returns a first part, so [0] is there.
      target_date: goal.target_date == null ? '' : goal.target_date.split('T')[0]!,
      estimated_monthly_contribution: goal.estimated_monthly_contribution || 0,
      status: goal.status,
    });
  }, [goal, reset]);

  // GoalFormFields has checked it (imageUploadProblem), and says beside the button why not.
  const handleImageChange = (file: File) => {
    setGoalImage(file);
    const reader = new FileReader();
    reader.onloadend = () => setImagePreview(reader.result as string);
    reader.readAsDataURL(file);
  };

  const removeImage = async () => {
    if (goal?.image_path) {
      try {
        await deleteGoalImageMutation.mutateAsync(uuid!);
        toast.success('Image removed');
        setImagePreview(null);
        setGoalImage(null);
      } catch {
        toast.error('Failed to remove image');
      }
    } else {
      setGoalImage(null);
      setImagePreview(null);
    }
  };

  const handleAddAccount = async (accountId: number) => {
    try {
      await associateAccountMutation.mutateAsync({ uuid: uuid!, accountId });
      toast.success('Account linked to goal');
    } catch (error) {
      logger.error({ err: error, goalUuid: uuid }, 'Failed to add account to goal');
      toast.error('Failed to link account');
    }
  };

  const handleRemoveAccount = async (accountUuid: string) => {
    try {
      await removeAccountMutation.mutateAsync({ uuid: uuid!, accountUuid });
      toast.success('Account unlinked from goal');
    } catch (error) {
      logger.error({ err: error, goalUuid: uuid }, 'Failed to remove account from goal');
      toast.error('Failed to unlink account');
    }
  };

  const handleAddBudgetItem = async (budgetItemId: number) => {
    try {
      await associateBudgetItemMutation.mutateAsync({ uuid: uuid!, budgetItemId });
      toast.success('Budget item linked to goal');
    } catch (error) {
      logger.error({ err: error, goalUuid: uuid }, 'Failed to add budget item to goal');
      toast.error('Failed to link budget item');
    }
  };

  const handleRemoveBudgetItem = async (budgetItemUuid: string) => {
    try {
      await removeBudgetItemMutation.mutateAsync({ uuid: uuid!, budgetItemUuid });
      toast.success('Budget item unlinked from goal');
    } catch (error) {
      logger.error({ err: error, goalUuid: uuid }, 'Failed to remove budget item from goal');
      toast.error('Failed to unlink budget item');
    }
  };

  // name + target_amount (> 0) + target_date are validated by goalCreateSchema.
  const onSubmit = async () => {
    const formData = { ...getValues(), goal_image: goalImage };

    try {
      await updateGoalMutation.mutateAsync({ uuid: uuid!, data: formData });

      if (formData.goal_image instanceof File) {
        await uploadGoalImageMutation.mutateAsync({ uuid: uuid!, formData: formData.goal_image });
      }

      toast.success('Goal updated successfully');
      navigate('/goals');
    } catch (error) {
      logger.error({ err: error, uuid }, 'Failed to update goal');
      toast.error('Failed to update goal');
    }
  };


  // null for a goal with no target: it has no share of one.
  const calculateProgress = (): number | null => {
    if (!goal || goal.target_amount == null) return null;
    if (goal.target_amount <= 0) return 0;
    const current = goal.current_progress || 0;
    return Math.min((current / goal.target_amount) * 100, 100);
  };

  const linkedAccounts = goal?.associated_accounts ?? EMPTY_LIST;
  const linkedEnvelopes = goal?.associated_budget_items ?? EMPTY_LIST;
  const associatedAccountIds = linkedAccounts.map(a => a.id);
  const associatedBudgetItemIds = linkedEnvelopes.map(b => b.id);
  const unlinkedAccounts = availableAccounts.filter(a => !associatedAccountIds.includes(a.id));
  const unlinkedBudgetItems = availableBudgetItems.filter(b => !associatedBudgetItemIds.includes(b.id));

  if (loading) {
    return (
      <PageContainer width="editor">
        <PageLoader label="Loading goal…" />
      </PageContainer>
    );
  }

  if (!goal) {
    // A goal that isn't there (404) is "not found"; anything else is a failed load, with a retry.
    if (goalQuery.isError && errorStatus(goalQuery.error) !== 404) {
      return (
        <LoadError
          title="This goal didn’t load"
          message="The server couldn’t be reached, or the goal couldn’t be read. Try again in a moment."
          error={goalQuery.error}
          onRetry={() => void goalQuery.refetch()}
          retrying={goalQuery.isFetching}
        />
      );
    }
    return (
      <PageContainer width="editor">
        <PageHeader eyebrow="Planning · Goal" title="Goal not found" backPath="/goals" backLabel="Back to goals" />
        <EmptyState
          level="none"
          title="There is no goal at this address"
          description="It may have been removed, or the link is wrong."
          action={<Button asChild variant="soft" color="gray"><Link to="/goals">Back to goals</Link></Button>}
        />
      </PageContainer>
    );
  }

  const progress = calculateProgress();
  // At the planned monthly amount when there is one, as the goal's page reads its pace; at the
  // recent growth only without a plan.
  const projected =
    (goal.projection?.plannedContributionMonths != null ? goal.projection.plannedContributionDate : goal.projection?.pastPerformanceDate) ?? null;
  const accountsUnavailable = linkedAccounts.some((account) => account.calculated_balance == null);
  // Added in whole cents: as floats, -0.10 - 0.20 + 0.30 is -5.6e-17.
  const accountsTotal = centsToAmount(linkedAccounts.reduce((sum, account) => sum + centsOf(account.calculated_balance), 0));
  const nothingLinked = linkedAccounts.length === 0 && linkedEnvelopes.length === 0;
  const nothingToLink = unlinkedAccounts.length === 0 && unlinkedBudgetItems.length === 0;

  return (
    <PageContainer width="editor">
      <PageHeader eyebrow="Planning · Goal" title={`Edit ${goal.name}`} backPath="/goals" backLabel="Back to goals" />

      <DetailLayout
        side={
          <>
            <SectionCard label="Progress" padded>
              <Flex direction="column" gap="3">
                <KeyValueList>
                  <KeyValueRow label="Saved" value={<Money amount={goal.current_progress || 0} />} />
                  <KeyValueRow label="Target" value={goal.target_amount == null ? 'None' : <Money amount={goal.target_amount} />} />
                  <KeyValueRow label="Remaining" value={goal.remaining_amount == null ? 'None' : <Money amount={goal.remaining_amount} />} />
                  {projected && <KeyValueRow label="Projected completion" value={DateUtils.formatForDisplay(projected)} />}
                  <KeyValueRow total label="Progress" value={progress == null ? 'No target' : `${progress.toFixed(1)}%`} />
                </KeyValueList>
                {progress != null && <ProgressBar size="3" tone="gold" value={progress} over={false} label="Progress toward the goal" />}
              </Flex>
            </SectionCard>

            <TableCard
              title="Linked accounts and envelopes"
              minWidth="0"
              {...(nothingLinked
                ? { empty: <EmptyState bare compact level={3} title="Nothing linked yet" description="Link the accounts and envelopes whose balances count toward this goal." /> }
                : {})}
              footer={
                <Flex direction="column" gap="3">
                  {!nothingLinked && (
                    <KeyValueList density="compact">
                      {linkedAccounts.length > 0 && (
                        <KeyValueRow label="From accounts" value={accountsUnavailable ? 'Unavailable' : <Money amount={accountsTotal} />} />
                      )}
                      {linkedEnvelopes.length > 0 && (
                        <KeyValueRow label="From envelopes" value={<Money amount={goal.total_from_budget_items || 0} />} />
                      )}
                    </KeyValueList>
                  )}
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger>
                      <Button type="button" size="2" variant="soft" color="gray">
                        Link an account or envelope
                        <ChevronDown size={14} aria-hidden="true" />
                      </Button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content>
                      {nothingToLink && <DropdownMenu.Item disabled>Everything is already linked</DropdownMenu.Item>}
                      {unlinkedAccounts.length > 0 && (
                        <DropdownMenu.Group>
                          <DropdownMenu.Label>Accounts</DropdownMenu.Label>
                          {unlinkedAccounts.map((account) => (
                            <DropdownMenu.Item key={account.id} onSelect={() => void handleAddAccount(account.id)}>
                              {account.name}
                            </DropdownMenu.Item>
                          ))}
                        </DropdownMenu.Group>
                      )}
                      {unlinkedAccounts.length > 0 && unlinkedBudgetItems.length > 0 && <DropdownMenu.Separator />}
                      {unlinkedBudgetItems.length > 0 && (
                        <DropdownMenu.Group>
                          <DropdownMenu.Label>Envelopes</DropdownMenu.Label>
                          {unlinkedBudgetItems.map((item) => (
                            <DropdownMenu.Item key={item.id} onSelect={() => void handleAddBudgetItem(item.id)}>
                              {item.name}
                            </DropdownMenu.Item>
                          ))}
                        </DropdownMenu.Group>
                      )}
                    </DropdownMenu.Content>
                  </DropdownMenu.Root>
                </Flex>
              }
            >
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Linked</Table.ColumnHeaderCell>
                  <MoneyHeaderCell>Balance</MoneyHeaderCell>
                  <ActionsHeaderCell />
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {linkedAccounts.map((account) => (
                  <TableRow key={`account-${account.id}`}>
                    <Table.RowHeaderCell maxWidth="0px" width="100%">
                      <Flex direction="column" minWidth="0">
                        <Text truncate weight="medium">{account.name}</Text>
                        <Text color="gray" weight="regular" className={SMALL_TEXT}>Account</Text>
                      </Flex>
                    </Table.RowHeaderCell>
                    {/* null = unavailable: say so, never $0. */}
                    <MoneyCell>{account.calculated_balance == null ? 'Unavailable' : <Money amount={account.calculated_balance} tone="negative" />}</MoneyCell>
                    <ActionsCell>
                      <IconButton type="button" variant="ghost" color="gray" aria-label={`Unlink ${account.name}`} title="Unlink" onClick={() => void handleRemoveAccount(account.uuid)}>
                        <X size={15} aria-hidden="true" />
                      </IconButton>
                    </ActionsCell>
                  </TableRow>
                ))}
                {linkedEnvelopes.map((item) => (
                  <TableRow key={`envelope-${item.id}`}>
                    <Table.RowHeaderCell maxWidth="0px" width="100%">
                      <Flex direction="column" minWidth="0">
                        <Text truncate weight="medium">{item.name}</Text>
                        <Text color="gray" weight="regular" className={SMALL_TEXT}>Envelope</Text>
                      </Flex>
                    </Table.RowHeaderCell>
                    {/* An envelope's own balance isn't in the goal's answer: their total is in the foot. */}
                    <MoneyCell />
                    <ActionsCell>
                      <IconButton type="button" variant="ghost" color="gray" aria-label={`Unlink ${item.name}`} title="Unlink" onClick={() => void handleRemoveBudgetItem(item.uuid)}>
                        <X size={15} aria-hidden="true" />
                      </IconButton>
                    </ActionsCell>
                  </TableRow>
                ))}
              </Table.Body>
            </TableCard>

            {/* Report namespace tags: goals are budget items, so they tag the same way. */}
            <BudgetItemNamespaceTags budgetItemUuid={uuid} />
          </>
        }
      >
        <FormCard onSubmit={handleSubmit(onSubmit)}>
          <GoalFormFields
            form={form}
            imagePreview={imagePreview}
            onImageChange={handleImageChange}
            onRemoveImage={removeImage}
            saved={goal.current_progress}
          />
          <FormActions>
            <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate('/goals')}>
              Cancel
            </Button>
            <Button size="3" type="submit" disabled={saving} loading={saving}>
              Save
            </Button>
          </FormActions>
        </FormCard>
      </DetailLayout>
    </PageContainer>
  );
};

export default EditGoalPage;
