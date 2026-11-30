import React from 'react';
import TabNav, { type RouteTab } from '../TabNav';

/**
 * The Paychecks area in two tabs: each paystub (/paychecks), and the W-2s that sum up a year of
 * them (/paychecks/w2s). Every route of the area has its place (`also` lists the detail and
 * entry pages that belong to a tab); a written-out route (/paychecks/w2s) wins over the paycheck
 * pattern that also fits it.
 */
export const PAYCHECK_TABS: readonly RouteTab[] = [
  {
    label: 'Paychecks',
    to: '/paychecks',
    also: ['/paychecks/new', '/paychecks/:uuid', '/paychecks/:uuid/edit'],
  },
  {
    label: 'W-2s',
    to: '/paychecks/w2s',
    also: ['/paychecks/w2s/new', '/paychecks/w2s/:uuid', '/paychecks/w2s/:uuid/edit'],
  },
];

/** The tab bar the Paychecks and W-2s lists show under their headers. It reads the address, so a page renders it with no props. */
const PaycheckTabs: React.FC = () => <TabNav label="Paychecks" tabs={PAYCHECK_TABS} />;

export default PaycheckTabs;
