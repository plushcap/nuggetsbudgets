import React from 'react';
import TabNav, { type RouteTab } from './TabNav';

/** The six investment entry pages: one form, switched by its event type. */
export const INVESTMENT_EVENT_TABS: readonly RouteTab[] = [
  { label: 'Buy', to: '/investments/buy' },
  { label: 'Sell', to: '/investments/sell' },
  { label: 'Dividend', to: '/investments/dividend' },
  { label: 'Fee', to: '/investments/fee' },
  { label: 'Price', to: '/investments/prices/add' },
  { label: 'Corporate action', to: '/investments/corporate-action' },
];

/**
 * The event-type tabs above the investment entry form. Switching keeps the address's query
 * string, so the account and security a page was opened with carry to the next type.
 */
const InvestmentEventTabs: React.FC = () => <TabNav label="Event type" tabs={INVESTMENT_EVENT_TABS} keepSearch />;

export default InvestmentEventTabs;
