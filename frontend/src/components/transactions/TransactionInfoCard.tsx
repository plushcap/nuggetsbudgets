import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Badge, Box, Button, Flex, Grid, Link, Text, TextArea } from '@radix-ui/themes';
import {
  REVIEW_STATUSES,
  REVIEW_STATUS_LABELS,
  TRANSACTION_STATUSES,
  TRANSACTION_STATUS_LABELS,
  TRANSACTION_TYPE_LABELS,
  savingsMoveTakesItemType,
  transactionReviewStatus,
  transactionType,
  vocabularyLabel,
  type TransactionWithSplits,
} from '@nuggets/shared';
import type { BudgetItem, BudgetPeriod, MerchantLite, User } from '../../services/api';
import type { EditTransactionFormData } from '../../types/forms';
import { assignablePeriods, periodOptionLabel } from '../../utils/budgetPeriods';
import { DateUtils } from '../../utils/dateUtils';
import { personName } from '../../utils/personName';
import { websiteHref } from '../../utils/safeUrls';
import { chosenColourProps } from '../../utils/textColor';
import {
  PAIR_TRANSACTION_TYPE_OPTIONS,
  SINGLE_TRANSACTION_TYPE_OPTIONS,
  pairWord,
  sentence,
  sentenceLabels,
} from '../../utils/vocabularyOptions';
import FormActions from '../FormActions';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import RadixDatePicker, { isTypedDateValid } from '../RadixDatePicker';
import SectionCard from '../SectionCard';
import StatusDot, { statusTone, type StatusTone } from '../StatusDot';
import type { Tag } from '../TagSelector';
import { cx } from '../templateStyles';
import { useAccountNumbers } from '../../hooks/useAccountNumbers';
import { withAccountNumber } from '../../utils/accountNumber';
import { AmountField } from './AmountField';
import { BudgetItemField } from './BudgetItemField';
import { ExternalIdField, ExternalLinkField } from './ExternalReferenceFields';
import { MerchantField } from './MerchantField';
import { isTransferSide } from './SplitAllocationsCard';
import { FieldCaption, FieldStatus } from './TransactionFieldParts';
import { TransactionSelectField } from './TransactionSelectField';
import { TransactionTagsField } from './TransactionTagsField';
import { TransactionCategoryField, categorySourceShort } from './TransactionCategoryField';
import { TransactionTaxTypeField, taxTypeShort } from './TransactionTaxTypeField';
import { DATE_FIELD_ID, type TransactionEditor } from './useTransactionEditor';

/** A picker's "none" choice: Radix Select takes no empty value. */
const NONE = 'null';
const idOrNone = (id: number | null | undefined) => (id ? id.toString() : NONE);
const idFromChoice = (choice: string) => (choice && choice !== NONE ? parseInt(choice, 10) : null);

/** What a row shows for a field with nothing in it. */
const NOTHING = '—';

// The vocabularies' labels in sentence case, as the page words everything else.
const TYPE_LABELS = sentenceLabels(TRANSACTION_TYPE_LABELS);
const STATUS_LABELS = sentenceLabels(TRANSACTION_STATUS_LABELS);
const REVIEW_LABELS = sentenceLabels(REVIEW_STATUS_LABELS);

/**
 * A value someone or the bank wrote, of any length: it wraps within a column of its own, so on
 * a phone it never squeezes the row's label into pieces.
 */
const LongValue: React.FC<{ className?: string; children: React.ReactNode }> = ({ className, children }) => (
  <Box as="span" display="block" ml="auto" maxWidth={{ initial: '22ch', sm: '56ch' }} className={cx('break-words', className)}>
    {children}
  </Box>
);

/** How a review status reads at a glance: done, asked about, or still to do. */
const REVIEW_TONE: Record<string, StatusTone> = {
  [transactionReviewStatus.enum.reviewed]: 'green',
  [transactionReviewStatus.enum.flagged]: 'red',
  [transactionReviewStatus.enum['needs review']]: 'amber',
};

/**
 * Whether this side of a savings move takes no budget item because the other side has one: a
 * savings move counts in the budget on one side at most (the server refuses a second, 409
 * SAVINGS_MOVE_ONE_SIDE). `type` is the type the side has (or, while it is edited, is being given).
 */
export const otherSideCountsInBudget = (transaction: TransactionWithSplits, type: string | null | undefined): boolean =>
  isTransferSide(transaction) &&
  type === transactionType.enum['savings move'] &&
  (transaction.transfer_budget_item_uuid ?? transaction.transfer_budget_item_name ?? null) !== null;

/** The other side's page, with this one to come back to. */
const otherSideHref = (transaction: TransactionWithSplits, otherUuid: string): string =>
  `/transactions/${encodeURIComponent(otherUuid)}?${new URLSearchParams({ returnTo: `/transactions/${transaction.uuid}` })}`;

/**
 * The other side of a pair (a transfer, a payment or a savings move): its account, a link to
 * its page, and the budget item it is filed under, when it has one (a savings move's side that
 * counts in the budget).
 */
const OtherSideRow: React.FC<{ transaction: TransactionWithSplits }> = ({ transaction }) => {
  const otherUuid = transaction.transfer_transaction_uuid ?? null;
  const numbers = useAccountNumbers();
  const otherAccount = transaction.transfer_account_name ?? null;
  const accountName = otherAccount === null ? null : withAccountNumber(otherAccount, numbers.get(transaction.transfer_account_uuid ?? ''));
  const itemName = transaction.transfer_budget_item_name ?? null;
  const itemUuid = transaction.transfer_budget_item_uuid ?? null;
  const counts = otherSideCountsInBudget(transaction, transaction.type);
  const item =
    itemName === null ? null : itemUuid ? (
      <Link asChild>
        <RouterLink to={`/budget-items/${itemUuid}/view`}>{itemName}</RouterLink>
      </Link>
    ) : (
      itemName
    );
  return (
    <KeyValueRow
      label="Other side"
      value={
        otherUuid ? (
          <Link asChild>
            <RouterLink to={otherSideHref(transaction, otherUuid)} title={`Open the other side of this ${pairWord(transaction.type)}`}>
              {accountName ?? 'The linked transaction'}
            </RouterLink>
          </Link>
        ) : (
          (accountName ?? NOTHING)
        )
      }
      {...(item === null ? {} : { valueNote: <>{counts ? 'Counts in the budget under ' : 'Under '}{item}</> })}
    />
  );
};

interface TransactionInfoCardProps {
  transaction: TransactionWithSplits;
  editor: TransactionEditor;
  budgetItems: BudgetItem[];
  budgetPeriods: BudgetPeriod[];
  merchants: MerchantLite[];
  users: User[];
  tags: Tag[];
  onDelete: () => void;
  /**
   * The closed budget period it (or one of its splits) is filed under, by name: the server
   * keeps its money, day, budget and review status, so editing offers only what still changes
   * (the assignee, tags, reference, link and notes) under its facts.
   */
  lockedBy?: string | undefined;
}

/** The transaction's facts, a label and its value to a line. */
const TransactionFacts: React.FC<{
  transaction: TransactionWithSplits;
  merchants: MerchantLite[];
  selectedTags: Tag[];
}> = ({ transaction, merchants, selectedTags }) => {
  const numbers = useAccountNumbers();
  const accountName = transaction.account_name ? withAccountNumber(transaction.account_name, numbers.get(transaction.account_uuid ?? '')) : null;
  const merchant = transaction.merchant_id ? merchants.find((listed) => listed.id === transaction.merchant_id) : undefined;
  const status = vocabularyLabel(STATUS_LABELS, transaction.status);
  const review = vocabularyLabel(REVIEW_LABELS, transaction.review_status);
  const linkHref = websiteHref(transaction.external_link);
  const pairSide = isTransferSide(transaction);
  // One of the period and the item without the other. A split parent's items are its splits',
  // and a side of a transfer or a payment has none to have. Both sides of a savings move are
  // filed under its period, and one side at most has an item, so a period without an item is
  // its usual state there: only an item without a period is partly assigned.
  const partlyAssigned =
    !transaction.is_split_parent &&
    (pairSide
      ? transaction.type === transactionType.enum['savings move'] && !!transaction.budget_item_name && !transaction.budget_period_name
      : !!transaction.budget_period_name !== !!transaction.budget_item_name);
  // A savings move counts in the budget on one side at most: the other side's.
  const otherCounts = !transaction.budget_item_name && otherSideCountsInBudget(transaction, transaction.type);
  const budgetItemNote = otherCounts ? 'The other side counts in the budget' : partlyAssigned ? 'Partial budget assignment' : null;

  return (
    <KeyValueList>
      <KeyValueRow
        label="Merchant"
        value={
          transaction.merchant_name ? (
            merchant ? (
              <Link asChild>
                <RouterLink to={`/settings/merchants/${merchant.uuid}/view`}>{transaction.merchant_name}</RouterLink>
              </Link>
            ) : (
              transaction.merchant_name
            )
          ) : (
            'No merchant'
          )
        }
      />
      {transaction.description && (
        <KeyValueRow label={transaction.is_import ? 'Bank description' : 'Description'} value={<LongValue>{transaction.description}</LongValue>} />
      )}
      <KeyValueRow
        label="Account"
        value={
          transaction.account_uuid ? (
            <Link asChild>
              <RouterLink to={`/accounts/${transaction.account_uuid}`}>{accountName}</RouterLink>
            </Link>
          ) : (
            (accountName ?? NOTHING)
          )
        }
      />
      <KeyValueRow label="Date" value={DateUtils.formatForDisplay(transaction.transaction_date)} />
      {pairSide && <OtherSideRow transaction={transaction} />}
      <KeyValueRow
        label="Budget item"
        {...(budgetItemNote === null ? {} : { note: budgetItemNote })}
        value={
          transaction.is_split_parent ? (
            <Text color="gray">On each split</Text>
          ) : transaction.budget_item_name ? (
            <Flex as="span" display="inline-flex" align="baseline" justify="end" gap="3" wrap="wrap">
              {transaction.budget_item_uuid ? (
                <>
                  <Link asChild>
                    <RouterLink to={`/budget-items/${transaction.budget_item_uuid}/view`}>{transaction.budget_item_name}</RouterLink>
                  </Link>
                  <Link asChild color="gray" className="note-text">
                    <RouterLink to={`/budget-items/${transaction.budget_item_uuid}/rules`} title="View automatic assignment rules for this budget item">
                      View rules
                    </RouterLink>
                  </Link>
                </>
              ) : (
                transaction.budget_item_name
              )}
            </Flex>
          ) : (
            'No budget item'
          )
        }
      />
      <KeyValueRow label="Budget period" value={transaction.budget_period_name || 'No budget period'} />
      {taxTypeShort(transaction) && (
        <KeyValueRow
          label="Tax type"
          value={
            transaction.dividend_pair_uuid ? (
              <Link asChild>
                <RouterLink to={`/transactions/${transaction.dividend_pair_uuid}`}>{taxTypeShort(transaction)}</RouterLink>
              </Link>
            ) : (
              taxTypeShort(transaction)
            )
          }
          {...(transaction.dividend_pair_uuid ? { valueNote: transaction.tax_type === null ? 'Opens the dividend it was bought with' : 'Reinvested: opens the purchase' } : {})}
        />
      )}
      <KeyValueRow
        label="Category"
        {...(!transaction.is_split_parent && categorySourceShort(transaction) ? { valueNote: categorySourceShort(transaction) } : {})}
        value={
          transaction.is_split_parent ? (
            <Text color="gray">On each split</Text>
          ) : transaction.category_name ? (
            <LongValue>{transaction.category_name}</LongValue>
          ) : (
            'No category'
          )
        }
      />
      <KeyValueRow label="Type" value={vocabularyLabel(TYPE_LABELS, transaction.type)} />
      <KeyValueRow label="Status" value={<StatusDot tone={statusTone(status)}>{status}</StatusDot>} />
      <KeyValueRow label="Assigned to" value={transaction.assigned_user || 'Unassigned'} />
      <KeyValueRow label="Review" value={<StatusDot tone={REVIEW_TONE[transaction.review_status] ?? 'gray'}>{review}</StatusDot>} />
      <KeyValueRow
        label="Tags"
        value={
          selectedTags.length > 0 ? (
            <Flex as="span" display="inline-flex" gap="2" wrap="wrap" justify="end">
              {selectedTags.map((tag) => (
                <Badge key={tag.id} size="1" {...chosenColourProps(tag.color)}>
                  {tag.name}
                </Badge>
              ))}
            </Flex>
          ) : (
            NOTHING
          )
        }
      />
      {transaction.external_transaction_id && (
        <KeyValueRow label="External transaction ID" value={<LongValue className="break-all">{transaction.external_transaction_id}</LongValue>} />
      )}
      {transaction.external_link && (
        <KeyValueRow
          label="External link"
          value={
            linkHref ? (
              <Link href={linkHref} target="_blank" rel="noopener noreferrer">
                Open link
              </Link>
            ) : (
              <LongValue className="break-all">{transaction.external_link}</LongValue>
            )
          }
        />
      )}
      <KeyValueRow
        label="Notes"
        value={transaction.notes ? <LongValue className="whitespace-pre-wrap">{transaction.notes}</LongValue> : NOTHING}
      />
    </KeyValueList>
  );
};

/**
 * The transaction's details: a list of its facts, or, while the page is in edit mode, its
 * fields: each saves on its own as it changes, and Save changes saves them all
 * (useTransactionEditor).
 */
export const TransactionInfoCard: React.FC<TransactionInfoCardProps> = ({
  transaction,
  editor,
  budgetItems,
  budgetPeriods,
  merchants,
  users,
  tags,
  onDelete,
  lockedBy,
}) => {
  const { values, isEditing: editing, fieldStatus, changeField } = editor;
  const locked = lockedBy !== undefined;

  if (!editing) {
    return (
      <SectionCard label="Details" padded>
        <TransactionFacts transaction={transaction} merchants={merchants} selectedTags={editor.selectedTags} />
      </SectionCard>
    );
  }

  const type = values.type ?? '';
  const status = values.status ?? '';
  const reviewStatus = values.review_status ?? '';

  // A side of a pair (a transfer, a payment or a savings move) is one of those three, and its
  // type changes with its other side's, as the server changes both. A savings move moves money
  // between two accounts, so a pair on one account (a balance carried into the next period)
  // isn't offered one. Any other transaction is written on its own: never a savings move, which
  // is made as a pair (the server refuses one, SAVINGS_MOVE_PAIR_ONLY). A liability account takes
  // no income (the server refuses one); one from before that rule keeps Income shown, so it
  // saves as it is.
  const pairSide = isTransferSide(transaction);
  const oneAccount = (transaction.transfer_account_uuid ?? null) !== null && transaction.transfer_account_uuid === transaction.account_uuid;
  const typeOptions = (
    pairSide
      ? PAIR_TRANSACTION_TYPE_OPTIONS.filter((t) => t !== transactionType.enum['savings move'] || !oneAccount)
      : SINGLE_TRANSACTION_TYPE_OPTIONS.filter(
          (t) => t !== transactionType.enum.income || transaction.account_class !== 'Liability' || transaction.type === transactionType.enum.income,
        )
  ).map((t) => ({ value: t, label: sentence(TRANSACTION_TYPE_LABELS[t]) }));
  // This side of a savings move takes no budget item while the other side has one.
  const otherSideUuid = transaction.transfer_transaction_uuid ?? null;
  const budgetItemLocked = otherSideCountsInBudget(transaction, type) && !values.budget_item_id;
  // A savings move's side (or one being made one) is offered no Transfer line, whose actual counts
  // in no budget total (the server refuses one, 400 SAVINGS_MOVE_ITEM_KIND); the item it has stays
  // shown.
  const itemChoices =
    type === transactionType.enum['savings move']
      ? budgetItems.filter(
          (item) => savingsMoveTakesItemType(item.expense_type) || item.id === values.budget_item_id || item.id === transaction.budget_item_id,
        )
      : budgetItems;

  return (
    <SectionCard
      label="Details"
      padded
      aside={
        <Text color="gray" className="note-text">
          {locked ? `${lockedBy} is closed: only these fields change` : 'Each field saves as you change it'}
        </Text>
      }
    >
      <Flex direction="column" gap="5">
        {locked && <TransactionFacts transaction={transaction} merchants={merchants} selectedTags={editor.selectedTags} />}
        <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="4">
          {!locked && (
          <>
          <MerchantField
            editing
            status={fieldStatus('merchant_id')}
            search={editor.merchantSearch}
            onSearchChange={editor.setMerchantSearch}
            merchantId={values.merchant_id ?? null}
            onChoose={(merchantId) => changeField('merchant_id', merchantId, true)}
            merchants={merchants}
            merchantName={transaction.merchant_name ?? null}
          />

          <AmountField
            editing
            status={fieldStatus('amount')}
            isSplitParent={transaction.is_split_parent}
            value={values.amount ?? 0}
            onChange={editor.changeAmount}
            problem={editor.amountProblem}
            savedAmount={transaction.amount}
          />

          <Box>
            <FieldCaption id="transaction-date">
              Date
              <FieldStatus {...fieldStatus('transaction_date')} />
            </FieldCaption>
            <RadixDatePicker
              id={DATE_FIELD_ID}
              aria-labelledby="transaction-date"
              value={values.transaction_date ?? ''}
              // Text that isn't a date is held in the form, unsaved, so Save Changes stops on it.
              onChange={(date) => (isTypedDateValid(date) ? changeField('transaction_date', date, true) : editor.setValue('transaction_date', date))}
              size="3"
            />
          </Box>

          <TransactionSelectField
            id="transaction-type"
            label="Type"
            editing
            status={fieldStatus('type')}
            value={type}
            options={typeOptions}
            keepUnlistedValue
            labels={TYPE_LABELS}
            onChange={(value) => changeField('type', value as EditTransactionFormData['type'], true)}
            display={null}
            {...(pairSide ? { hint: `Changes both sides of this ${pairWord(type)}.` } : {})}
          />

          <BudgetItemField
            editing
            status={fieldStatus('budget_item_id')}
            isSplitParent={transaction.is_split_parent}
            value={values.budget_item_id ?? null}
            onChange={(budgetItemId) => changeField('budget_item_id', budgetItemId, true)}
            budgetItems={itemChoices}
            budgetItemName={transaction.budget_item_name ?? null}
            budgetItemUuid={transaction.budget_item_uuid ?? null}
            {...(budgetItemLocked
              ? {
                  lockedReason: (
                    <>
                      The other side of this savings move counts in the budget
                      {transaction.transfer_budget_item_name ? `, under ${transaction.transfer_budget_item_name}` : ''}, and only one side
                      does.{' '}
                      {otherSideUuid && (
                        <Link asChild>
                          <RouterLink to={otherSideHref(transaction, otherSideUuid)}>Open the other side</RouterLink>
                        </Link>
                      )}
                    </>
                  ),
                }
              : {})}
          />

          <TransactionSelectField
            id="transaction-budget-period"
            label="Budget period"
            editing
            status={fieldStatus('budget_period_id')}
            value={idOrNone(values.budget_period_id)}
            options={[
              { value: NONE, label: 'No budget period' },
              ...assignablePeriods(budgetPeriods, values.budget_period_id).map((period) => ({ value: period.id.toString(), label: periodOptionLabel(period) })),
            ]}
            placeholder="No budget period"
            onChange={(value) => changeField('budget_period_id', idFromChoice(value), true)}
            display={null}
          />

          <TransactionSelectField
            id="transaction-status"
            label="Status"
            editing
            status={fieldStatus('status')}
            value={status}
            options={TRANSACTION_STATUSES.map((s) => ({ value: s, label: sentence(TRANSACTION_STATUS_LABELS[s]) }))}
            keepUnlistedValue
            labels={STATUS_LABELS}
            onChange={(value) => changeField('status', value as EditTransactionFormData['status'], true)}
            display={null}
          />

          <TransactionSelectField
            id="transaction-review-status"
            label="Review status"
            editing
            status={fieldStatus('review_status')}
            value={reviewStatus}
            options={REVIEW_STATUSES.map((s) => ({ value: s, label: sentence(REVIEW_STATUS_LABELS[s]) }))}
            keepUnlistedValue
            labels={REVIEW_LABELS}
            onChange={(value) => changeField('review_status', value as EditTransactionFormData['review_status'], true)}
            display={null}
          />
          </>
          )}

          <TransactionSelectField
            id="transaction-assigned-to"
            label="Assigned to"
            editing
            status={fieldStatus('assigned_to')}
            value={idOrNone(values.assigned_to)}
            options={[
              { value: NONE, label: 'Unassigned' },
              ...users.map((user) => ({ value: user.id.toString(), label: personName(user) })),
            ]}
            placeholder="Unassigned"
            onChange={(value) => changeField('assigned_to', idFromChoice(value), true)}
            display={null}
          />

          {/* Saved on its own as it is chosen, as the tags are; a closed period doesn't lock it (no budget figure reads it). */}
          <TransactionCategoryField transaction={transaction} />
          <TransactionTaxTypeField transaction={transaction} />

          <TransactionTagsField editing selectedTags={editor.selectedTags} tags={tags} onChange={(newTags) => void editor.changeTags(newTags)} />

          <ExternalIdField
            editing
            status={fieldStatus('external_transaction_id')}
            value={values.external_transaction_id ?? ''}
            onChange={(value) => changeField('external_transaction_id', value, false)}
          />

          <ExternalLinkField
            editing
            status={fieldStatus('external_link')}
            value={values.external_link ?? ''}
            onChange={(value) => editor.setValue('external_link', value)}
            onCommit={(value) => void editor.saveField('external_link', value, true)}
            refused={editor.linkRefused}
          />

          <Box gridColumn="1 / -1">
            <FieldCaption htmlFor="transaction-notes">
              Notes
              <FieldStatus {...fieldStatus('notes')} />
            </FieldCaption>
            <TextArea
              id="transaction-notes"
              variant="surface"
              size="3"
              value={values.notes ?? ''}
              onChange={(e) => changeField('notes', e.target.value, false)}
              rows={3}
              placeholder="Add notes about this transaction..."
              resize="none"
            />
          </Box>
        </Grid>

        <FormActions
          {...(locked
            ? {}
            : {
                start: (
                  <Button type="button" variant="soft" color="red" size="3" onClick={onDelete} disabled={editor.saving}>
                    Delete
                  </Button>
                ),
              })}
        >
          <Button type="button" variant="soft" color="gray" size="3" onClick={editor.cancel}>
            Cancel
          </Button>
          <Button type="button" size="3" onClick={() => void editor.save()} disabled={editor.saving} loading={editor.saving}>
            Save changes
          </Button>
        </FormActions>
      </Flex>
    </SectionCard>
  );
};
