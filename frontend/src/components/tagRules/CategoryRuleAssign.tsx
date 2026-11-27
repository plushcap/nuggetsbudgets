import React, { useState } from 'react';
import { toast } from 'react-hot-toast';
import { Box, Button, Callout, Checkbox, Dialog, Flex, Text } from '@radix-ui/themes';
import { CATEGORY_PATH_SEPARATOR } from '@nuggets/shared';
import SectionCard from '../SectionCard';
import FormActions from '../FormActions';
import { Money } from '../LedgerMoneyFormat';
import { categorySourceShort } from '../transactions/TransactionCategoryField';
import { useAssignCategoryRuleMatchesMutation, useCategoryRuleReviewQuery } from '../../hooks/queries';
import { formatCalendarDate } from '../../utils/dateUtils';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage } from '../../utils/errors';

const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
/** A category's own name, from its path ("Spending › Groceries": Groceries). */
const ownName = (path: string) => path.split(CATEGORY_PATH_SEPARATOR).pop() || path;

interface CategoryRuleAssignProps {
  /** The saved category rule. */
  ruleUuid: string;
  /** The category it gives, by its path: the title's until the review answers with its own. */
  categoryPath: string;
  /** Whether the saved rule is on (one that is off gives its matches nothing). */
  ruleActive: boolean;
  /** Why it can't be reviewed now (changes not saved, a deleted row it names); null when it can. */
  blocked: string | null;
}

/**
 * The review's body, inside the dialog: mounted each time it opens, so the review is asked again
 * and every match it lists starts checked.
 */
const ReviewBody: React.FC<{ ruleUuid: string; categoryPath: string; ruleActive: boolean; onDone: () => void }> = ({ ruleUuid, categoryPath, ruleActive, onDone }) => {
  const review = useCategoryRuleReviewQuery(ruleUuid, { meta: { suppressErrorToast: true } });
  const assign = useAssignCategoryRuleMatchesMutation();
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const data = review.data;
  const path = data?.category.path || categoryPath;
  const name = ownName(path);
  const listed = data?.transactions ?? EMPTY_LIST;
  const chosen = listed.filter((transaction) => !unchecked.has(transaction.uuid));
  const allChecked = chosen.length === listed.length ? true : chosen.length === 0 ? false : 'indeterminate';

  const toggle = (uuid: string, checked: boolean) =>
    setUnchecked((current) => {
      const next = new Set(current);
      if (checked) next.delete(uuid);
      else next.add(uuid);
      return next;
    });

  const summary = !data
    ? review.isError
      ? 'Its matches couldn’t be checked.'
      : 'Checking what the rule matches…'
    : data.matches === 0
      ? 'The rule matches no transactions now.'
      : data.elsewhere === 0
        ? `It matches ${count(data.matches, 'transaction', 'transactions')}, and ${data.matches === 1 ? 'it is' : 'every one is'} in ${path} already.`
        : `It matches ${count(data.matches, 'transaction', 'transactions')}: ${data.in_category.toLocaleString()} in ${path} already, ${data.elsewhere.toLocaleString()} elsewhere. ${
            ruleActive
              ? `The rule leaves ${data.elsewhere === 1 ? 'that one' : 'those'} where ${data.elsewhere === 1 ? 'it is' : 'they are'}: a category chosen by hand, one a one-way rule gave once, or an earlier rule’s.`
              : 'The rule is off, so it gives them nothing.'
          }`;

  const confirm = async () => {
    if (!data) return;
    try {
      const { assigned, skipped } = await assign.mutateAsync({ uuid: ruleUuid, uuids: chosen.map((transaction) => transaction.uuid) });
      const words = [`Put ${count(assigned, 'transaction', 'transactions')} in ${name}.`];
      if (skipped > 0) words.push(`${skipped.toLocaleString()} had changed meanwhile and ${skipped === 1 ? 'was' : 'were'} left as ${skipped === 1 ? 'it was' : 'they were'}.`);
      if (data.elsewhere > listed.length) words.push('Review again for the rest.');
      toast.success(words.join(' '));
      onDone();
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Could not put them in the category'));
    }
  };

  return (
    <Flex direction="column" gap="4">
      <Flex direction="column" gap="1">
        <Dialog.Title mb="0">Put matches in {name}</Dialog.Title>
        <Dialog.Description size="2" color="gray">
          {summary}
        </Dialog.Description>
      </Flex>

      {review.isError && !data && (
        <Callout.Root color="red" size="1">
          <Callout.Text>{apiErrorMessage(review.error, 'Could not check what the rule matches')}</Callout.Text>
        </Callout.Root>
      )}

      {data && listed.length > 0 && (
        <Flex direction="column" gap="2">
          <Text as="p" size="1" color="gray">
            The ones you check go in {path} as chosen by hand: they stay there, whatever the rules say, until someone changes them.
            {data.elsewhere > listed.length ? ` The latest ${listed.length.toLocaleString()} of ${data.elsewhere.toLocaleString()} are listed; the rest show here once these are done.` : ''}
          </Text>
          <Text as="label" size="2" weight="medium">
            <Flex gap="2" align="center">
              <Checkbox checked={allChecked} onCheckedChange={() => setUnchecked(allChecked === true ? new Set(listed.map((transaction) => transaction.uuid)) : new Set())} />
              All {listed.length.toLocaleString()}
            </Flex>
          </Text>
          <Box maxHeight="50vh" overflowY="auto">
            <Flex direction="column" asChild>
              <ul aria-label="Matches in other categories">
                {listed.map((transaction) => {
                  const source = categorySourceShort(transaction);
                  return (
                    <li key={transaction.uuid}>
                      <Flex asChild gap="3" align="start" py="2">
                        <label>
                          <Checkbox mt="1" checked={!unchecked.has(transaction.uuid)} onCheckedChange={(checked) => toggle(transaction.uuid, checked === true)} />
                          <Box as="span" flexGrow="1" minWidth="0">
                            <Box as="span" display="block">
                              <Text size="2" className="truncate">
                                {transaction.merchant_name || transaction.description || 'No description'}
                              </Text>
                            </Box>
                            <Box as="span" display="block">
                              <Text size="1" color="gray">
                                {formatCalendarDate(transaction.transaction_date, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                                {transaction.account_name ? ` · ${transaction.account_name}` : ''}
                              </Text>
                            </Box>
                            <Box as="span" display="block">
                              <Text size="1" color="gray">
                                Now: {transaction.category_name ?? 'no category'}
                                {source ? ` · ${source}` : ''}
                              </Text>
                            </Box>
                          </Box>
                          <Money amount={transaction.amount} tone="signed" />
                        </label>
                      </Flex>
                    </li>
                  );
                })}
              </ul>
            </Flex>
          </Box>
        </Flex>
      )}

      <FormActions>
        <Dialog.Close>
          <Button type="button" size="3" variant="soft" color="gray">
            {data && listed.length > 0 ? 'Cancel' : 'Close'}
          </Button>
        </Dialog.Close>
        {data && listed.length > 0 && (
          <Button type="button" size="3" disabled={chosen.length === 0 || assign.isPending} loading={assign.isPending} onClick={() => void confirm()}>
            Put {count(chosen.length, 'transaction', 'transactions')} in {name}
          </Button>
        )}
      </FormActions>
    </Flex>
  );
};

/**
 * A saved category rule's editor, beside the preview: its matches the rule leaves in other
 * categories (a person's choice, a one-way rule's, an earlier rule's), reviewed in a dialog and put
 * in its category by hand, the ones checked. It reads the saved rule, so it waits for changes to be
 * saved.
 */
const CategoryRuleAssign: React.FC<CategoryRuleAssignProps> = ({ ruleUuid, categoryPath, ruleActive, blocked }) => {
  const [open, setOpen] = useState(false);
  return (
    <SectionCard
      label="Matches in other categories"
      padded
      description={`The rule never moves a category chosen by hand, one a one-way rule gave once, or an earlier rule’s match. Review those and put them in ${ownName(categoryPath)} yourself.`}
    >
      <Flex direction="column" gap="2" align="start">
        <Dialog.Root open={open} onOpenChange={setOpen}>
          <Dialog.Trigger>
            <Button type="button" variant="soft" disabled={blocked !== null}>
              Review matches…
            </Button>
          </Dialog.Trigger>
          <Dialog.Content maxWidth="560px">
            <ReviewBody ruleUuid={ruleUuid} categoryPath={categoryPath} ruleActive={ruleActive} onDone={() => setOpen(false)} />
          </Dialog.Content>
        </Dialog.Root>
        {blocked && (
          <Text as="p" size="1" color="gray">
            {blocked}
          </Text>
        )}
      </Flex>
    </SectionCard>
  );
};

export default CategoryRuleAssign;
