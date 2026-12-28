import { DomainError } from '../domainErrors.js';

/** A refusal of the store order services, answered by the route wrapper. */
export class StoreOrderError extends DomainError {}

export const storeNotFound = (): StoreOrderError => new StoreOrderError(404, 'STORE_NOT_FOUND', 'Store not found');
export const orderNotFound = (): StoreOrderError => new StoreOrderError(404, 'STORE_ORDER_NOT_FOUND', 'Order not found');
export const chargeNotFound = (): StoreOrderError => new StoreOrderError(404, 'STORE_ORDER_CHARGE_NOT_FOUND', 'Order charge not found');

export const storeNameTaken = (): StoreOrderError => new StoreOrderError(409, 'STORE_NAME_TAKEN', 'There is already a store with that name. Use that one.');
export const storeHasOrders = (count: number): StoreOrderError =>
  new StoreOrderError(409, 'STORE_HAS_ORDERS', 'This store has orders. Delete them first.', { order_count: count });

/** A uuid the body sends that names no row of this tenant (another tenant's answers alike). */
export const invalidReference = (field: string, what: string): StoreOrderError =>
  new StoreOrderError(400, 'INVALID_REFERENCE', `${field} names ${what} that isn’t in this tenant`, { field });

/** A person an import names who isn't one of the household's, or whose first name two of them share. */
export const unknownPerson = (person: string, orderNumber: string): StoreOrderError =>
  new StoreOrderError(400, 'UNKNOWN_PERSON', `Order ${orderNumber}: “${person}” doesn’t name one of the household’s people. Send their full name, their uuid, or no person.`, {
    field: 'person',
    order_number: orderNumber,
  });

export const tooManyLines = (orderNumber: string): StoreOrderError =>
  new StoreOrderError(400, 'TOO_MANY_CHARGES', `Order ${orderNumber} would have more charges than an order can have.`, { order_number: orderNumber });

export const transactionHasOrder = (order: { uuid: string; order_number: string }): StoreOrderError =>
  new StoreOrderError(409, 'TRANSACTION_HAS_ORDER', `That transaction already belongs to order ${order.order_number}. Unlink it there first.`, { order_uuid: order.uuid, order_number: order.order_number });

export const transactionIsSplit = (): StoreOrderError =>
  new StoreOrderError(400, 'TRANSACTION_IS_A_SPLIT', 'That is one split of a transaction. Link the whole transaction instead.', { field: 'transaction_uuid' });

export const chargeNotLinked = (): StoreOrderError =>
  new StoreOrderError(409, 'CHARGE_NOT_LINKED', 'This charge has no transaction yet, so there is nothing to split. Link its transaction first.');

export const transactionWithoutPeriod = (): StoreOrderError =>
  new StoreOrderError(409, 'TRANSACTION_WITHOUT_PERIOD', 'This transaction is in no budget period, so no budget would count it. Choose its budget period on its own page first.');

export const alreadySplit = (): StoreOrderError =>
  new StoreOrderError(409, 'TRANSACTION_ALREADY_SPLIT', 'This transaction is split already. Send replace to split it again by these items.');

export const oneBudgetItemOfSplit = (): StoreOrderError =>
  new StoreOrderError(409, 'TRANSACTION_ALREADY_SPLIT', 'Every item goes under one budget item, and this transaction is split. Unsplit it first.');

export const cannotSplit = (problem: 'unpriced' | 'nothing'): StoreOrderError =>
  new StoreOrderError(
    400,
    'ORDER_CANNOT_SPLIT',
    problem === 'unpriced'
      ? 'One of these items has no price, so its share can’t be worked out. Leave it out, or split the transaction by hand.'
      : 'A budget item’s share comes to nothing. Leave the items that cost nothing out, or put them under another item’s budget item.',
    { problem },
  );

export const orderBusy = (): StoreOrderError =>
  new StoreOrderError(409, 'STORE_ORDERS_BUSY', 'Another change to the orders was being saved at the same time, so nothing was saved. Try again.');
