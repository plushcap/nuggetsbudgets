import React from 'react';
import TabNav, { type RouteTab } from './TabNav';

/** The reports, as tabs: the hub and each report. The money-flow report keeps its per-tag address. */
export const REPORT_TABS: readonly RouteTab[] = [
  { label: 'All reports', to: '/reports' },
  { label: 'Net worth', to: '/reports/networth' },
  { label: 'Money flow', to: '/reports/sankey', also: ['/reports/sankey/:rootTagUuid'] },
  { label: 'Statement', to: '/reports/monthly-statement' },
  { label: 'Merchants', to: '/reports/spending-by-merchant' },
  { label: 'Envelopes', to: '/reports/envelope-balances' },
  { label: 'Reimbursable', to: '/reports/reimbursable' },
  { label: 'Paychecks', to: '/reports/paychecks' },
];

/** The tab bar every report page shows under its header, to switch reports without going back to the hub. */
const ReportTabs: React.FC = () => <TabNav label="Reports" tabs={REPORT_TABS} />;

export default ReportTabs;
