import React from 'react';
import TabNav, { type RouteTab } from '../TabNav';

/**
 * The Pay & Taxes area in tabs: each paystub (/paychecks), the stock an employer granted and the
 * days it vests (/paychecks/stock-grants), the W-2s that sum up a year of
 * them (/paychecks/w2s), and each person's pay years (/paychecks/pay-years), where the two are
 * compared and a year is closed, and each year's tax return with its estimate (/paychecks/tax-filings). Every route of the area has its place (`also` lists the detail
 * and entry pages that belong to a tab); a written-out route (/paychecks/w2s,
 * /paychecks/tax-filings) wins over the paycheck pattern that also fits it.
 */
export const PAYCHECK_TABS: readonly RouteTab[] = [
  {
    label: 'Paychecks',
    to: '/paychecks',
    also: ['/paychecks/new', '/paychecks/:uuid', '/paychecks/:uuid/edit'],
  },
  {
    label: 'Stock grants',
    to: '/paychecks/stock-grants',
    also: ['/paychecks/stock-grants/new', '/paychecks/stock-grants/:uuid', '/paychecks/stock-grants/:uuid/edit', '/paychecks/stock-vests/:uuid'],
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
  {
    label: 'Tax filings',
    to: '/paychecks/tax-filings',
    also: ['/paychecks/tax-filings/new/:year', '/paychecks/tax-filings/:uuid', '/paychecks/tax-filings/:uuid/edit'],
  },
];

/** The tab bar the area's lists show under their headers. It reads the address, so a page renders it with no props. */
const PaycheckTabs: React.FC = () => <TabNav label="Pay and taxes" tabs={PAYCHECK_TABS} />;

export default PaycheckTabs;
