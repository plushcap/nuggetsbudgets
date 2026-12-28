import React from 'react';
import { Badge, Text } from '@radix-ui/themes';
import {
  STORE_ORDER_STATUS_LABELS,
  needsTransaction,
  plural,
  type OrderTransaction,
  type StoreOrder,
  type StoreOrderCharge,
  type StoreOrderItem,
  type StoreOrderStatus,
} from '@nuggets/shared';
import StatusDot from '../StatusDot';

const STATUS_COLOR: Record<StoreOrderStatus, 'gray' | 'green' | 'amber'> = { placed: 'gray', delivered: 'green', cancelled: 'gray', refunded: 'amber' };

/** Where an order stands, with the store's own words as its tooltip. */
export const OrderStatusBadge: React.FC<{ order: Pick<StoreOrder, 'status' | 'status_text'> }> = ({ order }) => (
  <Badge color={STATUS_COLOR[order.status]} variant="soft" {...(order.status_text ? { title: order.status_text } : {})}>
    {STORE_ORDER_STATUS_LABELS[order.status]}
  </Badge>
);

/** An order in a few words: its first product and how many more, or its number while its products aren't known. */
export const orderTitle = (order: Pick<StoreOrder, 'items' | 'order_number'>): string => {
  const [first, ...others] = order.items;
  if (!first) return `Order ${order.order_number}`;
  return others.length === 0 ? first.name : `${first.name} and ${others.length} more`;
};

/** An item's name with how many of it, when more than one. */
export const itemName = (item: Pick<StoreOrderItem, 'name' | 'quantity'>): string => (item.quantity === 1 ? item.name : `${item.name} × ${item.quantity}`);

/** What the bank called a transaction. */
export const transactionName = (transaction: Pick<OrderTransaction, 'merchant_name' | 'description'>): string =>
  transaction.merchant_name ?? transaction.description ?? 'Transaction';

/** The way to a transaction's page, and back to where it was opened. */
export const transactionPath = (uuid: string, returnTo: string): string => `/transactions/${uuid}?${new URLSearchParams({ returnTo })}`;

/** How an order's charges stand with the bank's transactions. */
export const ChargesState: React.FC<{ charges: readonly StoreOrderCharge[] }> = ({ charges }) => {
  const needing = charges.filter(needsTransaction).length;
  if (charges.length === 0) return <Text color="gray">No charges yet</Text>;
  if (needing > 0) return <StatusDot tone="amber">{plural(needing, 'charge to find', 'charges to find')}</StatusDot>;
  if (charges.every((charge) => charge.transaction === null)) return <StatusDot tone="gray">Paid elsewhere</StatusDot>;
  return <StatusDot tone="green">Linked</StatusDot>;
};
