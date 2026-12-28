import React from 'react';
import TabNav, { type RouteTab } from '../TabNav';

/**
 * The Orders area in tabs: every order (/orders), the stores' transactions no order explains
 * (/orders/missing), the stores with their cards (/orders/stores), and orders brought in from a
 * file (/orders/import). An order's own page belongs to the first.
 */
export const STORE_ORDER_TABS: readonly RouteTab[] = [
  { label: 'Orders', to: '/orders', also: ['/orders/:uuid'] },
  { label: 'Without an order', to: '/orders/missing' },
  { label: 'Stores and cards', to: '/orders/stores' },
  { label: 'Import a file', to: '/orders/import' },
];

const StoreOrderTabs: React.FC = () => <TabNav label="Orders" tabs={STORE_ORDER_TABS} />;

export default StoreOrderTabs;
