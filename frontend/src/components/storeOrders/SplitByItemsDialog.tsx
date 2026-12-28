import React, { useId, useMemo, useState } from 'react';
import { Box, Button, Checkbox, Dialog, Flex, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { itemPriceCents, itemsOfCharge, planOrderSplit, plural, type StoreOrder, type StoreOrderCharge, type StoreOrderItem } from '@nuggets/shared';
import { useBudgetItemsQuery, useSplitByItemsMutation } from '../../hooks/queries';
import type { BudgetItem } from '../../services/api';
import { assignableBudgetItems } from '../../utils/budgetItems';
import { centsToAmount, toCents } from '../../utils/currency';
import { apiErrorMessage } from '../../utils/errors';
import DividedList from '../chat/DividedList';
import FormActions from '../FormActions';
import KeyValueList from '../KeyValueList';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import Notice from '../Notice';
import PageLoader from '../PageLoader';
import RadixBudgetItemSelector from '../RadixBudgetItemSelector';
import { itemName } from './orderDisplay';

/** A charge whose transaction is linked: the one this can split. */
export type LinkedCharge = StoreOrderCharge & { transaction: NonNullable<StoreOrderCharge['transaction']> };

interface Choice {
  included: boolean;
  /** The budget item's uuid. */
  budgetItem: string | null;
}

const PROBLEMS = {
  unpriced: 'One of these items has no price, so its share can’t be worked out. Leave it out, or put every item under one budget item.',
  nothing: 'A budget item’s share comes to nothing. Leave out what cost nothing, or put it under another item’s budget item.',
} as const;

const ItemRow: React.FC<{ item: StoreOrderItem; choice: Choice; budgetItems: BudgetItem[]; onChange: (choice: Choice) => void }> = ({ item, choice, budgetItems, onChange }) => {
  const labelId = useId();
  const cents = itemPriceCents(item);
  const suggested = item.budget_item === null && item.suggested_budget_item !== null && choice.budgetItem === item.suggested_budget_item.uuid;
  return (
    <Flex asChild direction="column" gap="2" py="3">
      <li>
        <Flex asChild gap="3" align="start" justify="between">
          <label>
            <Flex gap="2" align="start" minWidth="0">
              <Checkbox checked={choice.included} onCheckedChange={(checked) => onChange({ ...choice, included: checked === true })} aria-labelledby={labelId} />
              <Text id={labelId} size="2" weight="medium" className="line-clamp-2 break-words">
                {itemName(item)}
              </Text>
            </Flex>
            <Text size="2" weight="medium" className="shrink-0">
              {cents === null ? 'No price' : <Money amount={centsToAmount(cents)} />}
            </Text>
          </label>
        </Flex>
        {choice.included && (
          <Box pl="5">
            <RadixBudgetItemSelector
              value={budgetItems.find((budget) => budget.uuid === choice.budgetItem)?.id ?? null}
              onChange={(id) => onChange({ ...choice, budgetItem: budgetItems.find((budget) => budget.id === id)?.uuid ?? null })}
              budgetItems={budgetItems}
              placeholder="Choose its budget item"
              aria-labelledby={labelId}
            />
            {suggested && (
              <Text as="p" color="gray" mt="1" className="note-text">
                Where the same product went last time.
              </Text>
            )}
          </Box>
        )}
      </li>
    </Flex>
  );
};

const SplitForm: React.FC<{ order: StoreOrder; charge: LinkedCharge; budgetItems: BudgetItem[]; onDone: () => void }> = ({ order, charge, budgetItems, onDone }) => {
  const split = useSplitByItemsMutation();
  const { transaction } = charge;
  const [choices, setChoices] = useState<Record<string, Choice>>(() => {
    const paid = new Set(itemsOfCharge(charge, order.items, order.charges.length).map((item) => item.uuid));
    // A budget item gone or archived since isn't offered, so it isn't chosen either.
    const offered = new Set(budgetItems.map((budget) => budget.uuid));
    return Object.fromEntries(
      order.items.map((item) => {
        const budget = (item.budget_item ?? item.suggested_budget_item ?? (transaction.is_split_parent ? null : transaction.budget_item))?.uuid ?? null;
        return [item.uuid, { included: paid.has(item.uuid), budgetItem: budget !== null && offered.has(budget) ? budget : null }];
      }),
    );
  });
  const chosen = order.items.filter((item) => choices[item.uuid]?.included);
  const filed = chosen.flatMap((item) => {
    const budget = choices[item.uuid]?.budgetItem;
    return budget ? [{ item_uuid: item.uuid, name: item.name, price_cents: itemPriceCents(item), budget_item_uuid: budget }] : [];
  });
  const complete = chosen.length > 0 && filed.length === chosen.length;
  const plan = complete ? planOrderSplit(toCents(transaction.amount), filed) : null;
  const names = new Map(budgetItems.map((budget) => [budget.uuid.toLowerCase(), budget.name]));
  const nameOf = (uuid: string) => names.get(uuid) ?? 'Budget item';
  const [only, ...others] = plan?.parts ?? [];
  const oneOfSplit = transaction.is_split_parent && only !== undefined && others.length === 0;
  const ready = only !== undefined && !oneOfSplit;

  const save = async () => {
    try {
      await split.mutateAsync({
        chargeUuid: charge.uuid,
        body: { items: filed.map(({ item_uuid, budget_item_uuid }) => ({ item_uuid, budget_item_uuid })), ...(transaction.is_split_parent ? { replace: true } : {}) },
      });
      toast.success(others.length > 0 ? `Split into ${others.length + 1}` : `Filed under ${nameOf(only?.budget_item_uuid ?? '')}`);
      onDone();
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t split the transaction'));
    }
  };

  return (
    <Flex direction="column" gap="4">
      <DividedList>
        {order.items.map((item) => (
          <ItemRow
            key={item.uuid}
            item={item}
            choice={choices[item.uuid] ?? { included: false, budgetItem: null }}
            budgetItems={budgetItems}
            onChange={(choice) => setChoices((current) => ({ ...current, [item.uuid]: choice }))}
          />
        ))}
      </DividedList>

      {only !== undefined && (
        <KeyValueList
          density="compact"
          items={[
            ...(plan?.parts ?? []).map((part, index, parts) => ({
              key: part.budget_item_uuid,
              label: nameOf(part.budget_item_uuid),
              value: <Money amount={centsToAmount(part.cents)} tone="negative" />,
              ...(index === parts.length - 1 ? { rule: 'ink' as const } : {}),
            })),
            { key: 'total', label: 'The transaction', value: <Money amount={transaction.amount} tone="negative" />, total: true },
          ]}
        />
      )}
      {others.length > 0 && (
        <Text as="p" color="gray" className="note-text">
          Tax, shipping and discounts are shared in proportion to the items’ prices.
        </Text>
      )}
      {plan?.problem && <Notice tone="warn">{PROBLEMS[plan.problem]}</Notice>}
      {oneOfSplit && <Notice tone="warn">Every item goes under one budget item, and this transaction is split. Unsplit it on its own page first.</Notice>}
      {transaction.is_split_parent && !oneOfSplit && <Notice tone="warn">This transaction is split already. Saving replaces its splits with these.</Notice>}

      <FormActions>
        <Dialog.Close>
          <Button size="3" type="button" variant="soft" color="gray">
            Cancel
          </Button>
        </Dialog.Close>
        <Button size="3" type="button" disabled={!ready} loading={split.isPending} onClick={() => void save()}>
          {others.length > 0 ? `Split into ${plural(others.length + 1, 'part', 'parts')}` : only !== undefined ? 'File transaction' : 'Split'}
        </Button>
      </FormActions>
    </Flex>
  );
};

/**
 * A charge's transaction split by the items it paid for: which items, the budget item each goes
 * under (where the same product went last time, to begin with), and what each budget item gets.
 * Items all under one budget item file the whole transaction there, with no split.
 */
const SplitByItemsDialog: React.FC<{ order: StoreOrder; charge: LinkedCharge | null; onClose: () => void }> = ({ order, charge, onClose }) => {
  const { data } = useBudgetItemsQuery({ enabled: charge !== null });
  const budgetItems = useMemo(() => assignableBudgetItems(data ?? []), [data]);
  return (
    <Dialog.Root open={charge !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="600px">
        <Dialog.Title>Split by items</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="2">
          {charge && `Choose what the ${ledgerMoney(Math.abs(charge.transaction.amount))} paid for, and the budget item each goes under.`}
        </Dialog.Description>
        {charge && (data ? <SplitForm key={charge.uuid} order={order} charge={charge} budgetItems={budgetItems} onDone={onClose} /> : <PageLoader label="Loading budget items…" />)}
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default SplitByItemsDialog;
