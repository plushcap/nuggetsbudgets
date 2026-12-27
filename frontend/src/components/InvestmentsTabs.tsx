import React from 'react';
import TabNav, { type RouteTab } from './TabNav';

/**
 * The investment pages, in five tabs. Activity, Analysis, Costs & tax and Data are groups: each shows its
 * pages as pills under the bar. Every existing /investments route has a place here (`also`
 * lists the detail and entry pages that belong to a tab), and none of them moves.
 */
export const INVESTMENT_TABS: readonly RouteTab[] = [
  { label: 'Overview', to: '/investments', also: ['/investments/positions/:securityUuid'] },
  {
    label: 'Activity',
    to: '/investments/activity',
    pills: [
      {
        label: 'Events',
        to: '/investments/activity',
        also: ['/investments/buy', '/investments/sell', '/investments/dividend', '/investments/fee', '/investments/prices/add', '/investments/corporate-action'],
      },
      { label: 'Activity report', to: '/investments/activity-report', also: ['/investments/activity-report/import'] },
    ],
  },
  {
    label: 'Analysis',
    to: '/investments/allocation',
    pills: [
      { label: 'Allocation', to: '/investments/allocation' },
      { label: 'Exposure', to: '/investments/exposure' },
      { label: 'Performance', to: '/investments/performance' },
      { label: 'Value', to: '/investments/value-series' },
    ],
  },
  {
    label: 'Costs & tax',
    to: '/investments/costs',
    // Where the cost-basis settings were: it sends to the account's Edit account → Investments.
    also: ['/investments/settings'],
    pills: [
      { label: 'Costs', to: '/investments/costs' },
      { label: 'Tax', to: '/investments/tax' },
      { label: 'Tax planning', to: '/investments/planning' },
    ],
  },
  {
    label: 'Data',
    to: '/investments/securities',
    pills: [
      { label: 'Securities', to: '/investments/securities', also: ['/investments/securities/add', '/investments/securities/:uuid/edit'] },
      { label: 'Reconciliation', to: '/investments/reconciliation' },
      { label: 'Data health', to: '/investments/freshness' },
    ],
  },
];

/**
 * The tab bar every investment page shows under its header: Overview, Activity, Analysis,
 * Costs & tax, Data. It reads the address, so a page renders it with no props.
 */
const InvestmentsTabs: React.FC = () => <TabNav label="Investments" tabs={INVESTMENT_TABS} />;

export default InvestmentsTabs;
