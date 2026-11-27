import React, { useState } from 'react';
import { Box, Button, Flex, Text } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { transactionCategorySource, type TransactionWithSplits } from '@nuggets/shared';
import CategoryPicker from '../CategoryPicker';
import { useCategoriesQuery, useSetTransactionCategoryMutation } from '../../hooks/queries';
import type { Category } from '../../services/api';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { FieldCaption, FieldStatus } from './TransactionFieldParts';

const CAPTION_ID = 'transaction-category';
const HINT_ID = 'transaction-category-hint';

/** A transaction's category fields, as its answers carry them. */
type CategoryFields = Pick<TransactionWithSplits, 'category_uuid' | 'category_name' | 'category_source' | 'category_rule_name' | 'budget_item_name'>;

/**
 * Where a transaction's category came from, in a sentence: chosen by hand, a rule's (by its
 * name), its budget item's, or none. Null with no category of any kind to explain.
 */
export function categorySourceText(transaction: CategoryFields): string {
  const rule = transaction.category_rule_name ? `the rule “${transaction.category_rule_name}”` : 'a category rule';
  if (!transaction.category_uuid) {
    return transaction.budget_item_name
      ? 'No category rule matches it, and its budget item has no category.'
      : 'No category rule matches it, and it has no budget item to take one from.';
  }
  switch (transaction.category_source) {
    case transactionCategorySource.enum.manual:
      return transaction.category_rule_name
        ? `Given once by ${rule} (one-way): it stays until someone changes it.`
        : 'Chosen by hand: it stays, whatever the rules say.';
    case transactionCategorySource.enum.rule:
      return `From ${rule}: it follows the rule.`;
    case transactionCategorySource.enum.budget_item:
      return transaction.budget_item_name ? `From its budget item, ${transaction.budget_item_name}.` : 'From its budget item.';
    default:
      return '';
  }
}

/** Its source in a few words, beside its path in the transaction's facts. */
export function categorySourceShort(transaction: Pick<CategoryFields, 'category_uuid' | 'category_source' | 'category_rule_name'>): string | null {
  if (!transaction.category_uuid) return null;
  switch (transaction.category_source) {
    case transactionCategorySource.enum.manual:
      return transaction.category_rule_name ? `Set once by the rule “${transaction.category_rule_name}”` : 'Chosen by hand';
    case transactionCategorySource.enum.rule:
      return transaction.category_rule_name ? `From the rule “${transaction.category_rule_name}”` : 'From a category rule';
    case transactionCategorySource.enum.budget_item:
      return 'From its budget item';
    default:
      return null;
  }
}

interface TransactionCategoryFieldProps {
  transaction: TransactionWithSplits;
}

/**
 * The transaction's category while the page is in edit mode: its path in a picker, which saves a
 * person's choice as it is made (PUT /transactions/:uuid/category), where it came from, and, for
 * one chosen by hand, "Back to automatic" (the rules, else its budget item, decide again). A
 * split parent has none of its own: its splits are counted.
 */
export const TransactionCategoryField: React.FC<TransactionCategoryFieldProps> = ({ transaction }) => {
  const { data: categories = EMPTY_LIST as Category[] } = useCategoriesQuery();
  const setCategory = useSetTransactionCategoryMutation();
  const [savedAt, setSavedAt] = useState<Date | undefined>(undefined);
  const chosen = categories.find((category) => category.uuid === transaction.category_uuid) ?? null;
  // A person's choice: "Back to automatic" lets the rules decide again. A one-way rule's stays as
  // a person's does, but taking it off would only have the rule give it back.
  const byHand = transaction.category_source === transactionCategorySource.enum.manual && !transaction.category_rule_name;

  const save = async (categoryUuid: string | null) => {
    try {
      const answer = await setCategory.mutateAsync({ uuid: transaction.uuid, categoryUuid });
      setSavedAt(new Date());
      toast.success(categoryUuid === null ? (answer.category_name ? `Back to automatic: ${answer.category_name}` : 'Back to automatic: no category') : `Category: ${answer.category_name ?? 'saved'}`);
    } catch (error) {
      logger.error({ err: error, transactionUuid: transaction.uuid }, 'Failed to set the transaction category');
      toast.error(apiErrorMessage(error, 'Could not change the category'));
    }
  };

  return (
    <Box gridColumn="1 / -1">
      <FieldCaption id={CAPTION_ID}>
        Category
        <FieldStatus isSaving={setCategory.isPending} lastSaveTime={savedAt} />
      </FieldCaption>
      {transaction.is_split_parent ? (
        <Text as="p" size="2" color="gray">
          A split transaction’s splits are counted, each in its own category: one chosen for it in Edit splits, a category rule’s, or its budget item’s.
        </Text>
      ) : (
        <>
          <Flex gap="2" align="center" wrap="wrap">
            <Box flexGrow="1" minWidth="220px">
              <CategoryPicker
                aria-labelledby={CAPTION_ID}
                aria-describedby={HINT_ID}
                categories={categories}
                value={chosen?.id ?? null}
                onChange={(id) => {
                  // The one it has, chosen again, is set by hand (it stays, whatever the rules say) unless it already is.
                  const category = categories.find((each) => each.id === id);
                  if (!category || (category.uuid === transaction.category_uuid && byHand)) return;
                  void save(category.uuid);
                }}
                allowNone={false}
                disabled={setCategory.isPending}
                placeholder={transaction.category_name ?? 'No category'}
              />
            </Box>
            {byHand && (
              <Button type="button" size="3" variant="soft" color="gray" onClick={() => void save(null)} disabled={setCategory.isPending}>
                Back to automatic
              </Button>
            )}
          </Flex>
          <Text as="p" id={HINT_ID} size="1" color="gray" mt="1">
            {categorySourceText(transaction)}
            {byHand ? '' : ' Choose one to set it by hand.'}
          </Text>
        </>
      )}
    </Box>
  );
};
