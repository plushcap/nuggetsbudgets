import React, { useState } from 'react';
import { Badge, Button, Flex, Text } from '@radix-ui/themes';
import { transactionReviewStatus, type TransactionSplitChild, type TransactionWithSplits } from '@nuggets/shared';
import { useTransactionQuickActions } from '../../hooks/useTransactionQuickActions';
import { EMPTY_LIST } from '../../utils/emptyList';
import { chosenColourProps } from '../../utils/textColor';
import LinkCard from '../LinkCard';
import { Money } from '../LedgerMoneyFormat';
import type { SplitEditor as SplitEditorState } from './useSplitEditor';
import { pairWord } from '../../utils/vocabularyOptions';
import { categorySourceShort } from './TransactionCategoryField';

/**
 * Whether a transaction is one side of a linked pair (a transfer, a payment or a savings move),
 * which isn't split (the server refuses it, 409).
 */
export const isTransferSide = (transaction: TransactionWithSplits): boolean => (transaction.transfer_transaction_id ?? null) !== null;

/** Where a split's category came from, in a few words (as the transaction's own says it). */
const splitCategorySource = (child: TransactionSplitChild): string | null =>
  categorySourceShort({
    category_uuid: child.category_uuid ?? null,
    category_source: child.category_source ?? null,
    category_rule_name: child.category_rule_name ?? null,
  });

/** A split's review status, where it isn't simply reviewed. */
const REVIEW_BADGES: Record<string, { color: 'amber' | 'red'; label: string }> = {
  [transactionReviewStatus.enum['needs review']]: { color: 'amber', label: 'Needs review' },
  [transactionReviewStatus.enum.flagged]: { color: 'red', label: 'Flagged' },
};

/**
 * A split as the transaction lists it: its budget item, its category, tags, note and share, and
 * whether it still needs review (or is flagged), with the button that marks it reviewed. Typed as the
 * split answer has it: a production build keeps an answer that didn't match its schema.
 */
const SplitChildRow: React.FC<{
  child: TransactionSplitChild;
  parent: TransactionWithSplits;
  onReview: (child: TransactionSplitChild) => void;
  disabled: boolean;
}> = ({ child, parent, onReview, disabled }) => {
  const review = child.review_status ? REVIEW_BADGES[child.review_status] : undefined;
  const name = child.budget_item_name ?? 'No budget item';
  return (
    <Flex asChild align="start" justify="between" gap="3" py="10px" className="border-b border-[var(--hairline-soft)]">
      <li>
        <Flex direction="column" gap="1" minWidth="0">
          <Text size="2" weight="medium" {...(child.budget_item_name ? {} : { color: 'gray' as const })}>
            {name}
          </Text>
          {child.category_name && (
            <Text size="1" color="gray">
              {child.category_name}
              {splitCategorySource(child) && ` · ${splitCategorySource(child)}`}
            </Text>
          )}
          {child.tags && child.tags.length > 0 && (
            <Flex align="center" gap="1" wrap="wrap">
              {child.tags.map((tag) => (
                <Badge key={tag.id} size="1" {...chosenColourProps(tag.color)}>
                  {tag.name}
                </Badge>
              ))}
            </Flex>
          )}
          {child.description && child.description !== parent.description && (
            <Text as="p" color="gray" className="note-text">
              {child.description}
            </Text>
          )}
          {review && (
            <Flex align="center" gap="2" wrap="wrap">
              <Badge size="1" color={review.color}>
                {review.label}
              </Badge>
              <Button variant="soft" color="gray" size="1" disabled={disabled} onClick={() => onReview(child)} aria-label={`Mark reviewed: ${name}`}>
                Mark reviewed
              </Button>
            </Flex>
          )}
        </Flex>
        <Flex direction="column" align="end" flexShrink="0">
          <Text size="2" weight="medium">
            <Money amount={child.amount} tone="negative" />
          </Text>
          <Text color="gray" className="note-text">
            {((Math.abs(child.amount) / Math.abs(parent.amount)) * 100).toFixed(1)}%
          </Text>
        </Flex>
      </li>
    </Flex>
  );
};

interface SplitAllocationsCardProps {
  transaction: TransactionWithSplits;
  /** The page's split editor (useSplitEditor): Edit splits and Unsplit are its. */
  editor: SplitEditorState;
  /** One of the page's writes is running. */
  saving: boolean;
}

/**
 * The side card for a transaction's splits: "Not split" (the header's Split starts one), or
 * its parts with Edit splits and Unsplit. The editor itself opens in a dialog (SplitEditorDialog).
 */
export const SplitAllocationsCard: React.FC<SplitAllocationsCardProps> = ({ transaction, editor, saving }) => {
  // As the split answer types them (a production build keeps an answer that didn't match).
  const children: TransactionSplitChild[] = transaction.split_children ?? [];
  // One split before the transfer rule keeps its splits, and can be unsplit.
  const transferSide = isTransferSide(transaction);
  // The same save, and the same messages, as a row's review circle.
  const { toggleReviewed } = useTransactionQuickActions({ budgetPeriods: EMPTY_LIST, budgetItems: EMPTY_LIST, users: EMPTY_LIST, tags: EMPTY_LIST });
  const [reviewing, setReviewing] = useState(false);
  const review = async (child: TransactionSplitChild) => {
    if (!child.review_status) return;
    setReviewing(true);
    await toggleReviewed({ uuid: child.uuid, review_status: child.review_status });
    setReviewing(false);
  };

  if (!transaction.is_split_parent || children.length === 0) {
    return (
      <LinkCard
        title="Splits"
        description={
          transferSide
            ? `This is one side of a ${pairWord(transaction.type)}, which moves money between two accounts and isn't split across budget items.`
            : 'Split across budget items when one charge covers several things.'
        }
        metric="Not split"
      />
    );
  }

  return (
    <LinkCard
      title="Splits"
      description="Each part has its own budget item, category and tags."
      metric={`${children.length} parts`}
      actions={
        <>
          {!transferSide && (
            <Button variant="soft" color="gray" size="2" onClick={editor.start} disabled={saving}>
              Edit splits
            </Button>
          )}
          <Button variant="soft" color="gray" size="2" onClick={() => void editor.unsplit()} disabled={saving}>
            Unsplit
          </Button>
        </>
      }
    >
      <Flex asChild direction="column">
        <ol aria-label="Splits">
          {children.map((child) => (
            <SplitChildRow key={child.id} child={child} parent={transaction} onReview={(split) => void review(split)} disabled={saving || reviewing} />
          ))}
        </ol>
      </Flex>
      <Flex justify="between" align="baseline" gap="3" pb="2">
        <Text size="2" weight="bold">
          Total
        </Text>
        <Text size="2" weight="bold">
          <Money amount={transaction.amount} tone="negative" />
        </Text>
      </Flex>
    </LinkCard>
  );
};
