import React from 'react';
import TabNav, { type RouteTab } from '../TabNav';

/**
 * The Paychecks area in three tabs: each paystub (/paychecks), the W-2s that sum up a year of
 * them (/paychecks/w2s), and each person's pay years (/paychecks/pay-years), where the two are
 * compared and a year is closed. Every route of the area has its place (`also` lists the detail
 * and entry pages that belong to a tab); a written-out route (/paychecks/w2s,
 * /paychecks/pay-years) wins over the paycheck pattern that also fits it.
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
  {
    label: 'Pay years',
    to: '/paychecks/pay-years',
    also: ['/paychecks/pay-years/:personUuid/:year'],
  },
];

/** The tab bar the Paychecks, W-2s and Pay years lists show under their headers. It reads the address, so a page renders it with no props. */
const PaycheckTabs: React.FC = () => <TabNav label="Paychecks" tabs={PAYCHECK_TABS} />;

export default PaycheckTabs;
