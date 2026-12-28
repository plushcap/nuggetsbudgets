import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { ACTIVITY_KINDS, ACTIVITY_KIND_INFO, activityReportSchema, type ActivityReport, type ActivityReportRow, type ActivityTypes } from '@nuggets/shared';
import { apiError, labelledLine, mockApi } from '../../test/apiServer';
import { account, accountsResponse, uuidFor } from '../../test/fixtures';
import { renderWithProviders } from '../../test/renderWithProviders';
import ActivityTypesSettingsPage from '../ActivityTypesSettingsPage';
import HelpPage from '../HelpPage';
import ImportInvestmentActivityPage from '../ImportInvestmentActivityPage';
import InvestmentActivityReportPage from '../InvestmentActivityReportPage';

Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const PLAN = uuidFor(151, 1);
const BROKER = uuidFor(151, 2);
const OWN = uuidFor(151, 3);
const accounts = accountsResponse([
  account({ id: 7, uuid: PLAN, name: 'Made-up 401(k)', account_type: 'investment', account_group: 'investments', import_account_rebalance: true }),
  account({ id: 8, uuid: BROKER, name: 'Made-up brokerage', account_type: 'investment', account_group: 'investments', import_account_rebalance: false }),
  account({ id: 9, uuid: uuidFor(151, 4), name: 'Checking' }),
]);
const row = (over: Partial<ActivityReportRow>): ActivityReportRow => ({
  account_uuid: PLAN,
  account_name: 'Made-up 401(k)',
  year: 2026,
  kind: 'contribution',
  type_uuid: null,
  name: 'Contribution',
  group: 'money_in',
  source: 'pre_tax',
  count: 2,
  transactions: 2,
  amount: 200.1,
  sign_unusual: 0,
  ...over,
});
const report: ActivityReport = activityReportSchema.parse({
  rows: [
    row({}),
    row({ source: 'employer_match', name: 'Employer match', count: 1, amount: 50.2 }),
    row({ year: 2025, source: 'roth', count: 1, amount: 100 }),
    row({ account_uuid: BROKER, account_name: 'Made-up brokerage', kind: 'advisory_fee', name: 'Advisory fee', group: 'costs', source: null, count: 1, amount: -12.5 }),
    row({ account_uuid: BROKER, account_name: 'Made-up brokerage', kind: 'realized_gain', name: 'Realized gain or loss', group: 'earnings', source: null, count: 1, transactions: 0, amount: 30 }),
    row({ account_uuid: BROKER, account_name: 'Made-up brokerage', kind: null, name: null, group: null, source: null, count: 3, amount: 9 }),
    row({ account_uuid: BROKER, account_name: 'Made-up brokerage', kind: 'fee', name: 'Fee', group: 'costs', source: null, count: 1, amount: 2, sign_unusual: 1 }),
  ],
  shares: [{ account_uuid: PLAN, account_name: 'Made-up 401(k)', investment: 'Made-up Fund', source: 'pre_tax', shares: '10.125' }],
});

describe('InvestmentActivityReportPage', () => {
  const show = (route = '/investments/activity-report', answer: unknown = report) => {
    const api = mockApi({ 'GET /investments/reports/activity': answer, 'GET /accounts': accounts });
    renderWithProviders(<Theme><InvestmentActivityReportPage /></Theme>, { route });
    return api;
  };
  const lines = (name: string) => within(screen.getByRole('region', { name })).getAllByRole('row').slice(1).map((one) => one.textContent);

  it('adds up every account and year by type, and says what needs a look', async () => {
    const api = show();
    const band = within(await screen.findByRole('group', { name: 'Activity totals for every year on record' }));
    expect(labelledLine(band.getByText('Money in'))).toBe('Money in$350.30Contributions and rollovers');
    expect(labelledLine(band.getByText('Costs'))).toBe('Costs($10.50)Fees and tax withheld');
    expect(lines('Money in')).toEqual(['Contribution3$300.10', 'Employer match1$50.20']);
    expect(lines('Costs')).toEqual(['Advisory fee1($12.50)', 'Fee1$2.00']);
    expect(lines('Year by year')).toEqual(['2026$250.30$30.00($10.50)$0.00', '2025$100.00$0.00$0.00$0.00']);
    expect(lines('Shares by source')).toEqual(['Made-up FundMade-up 401(k)Pre-tax10.125']);
    expect(screen.getByRole('link', { name: 'Choose their types' })).toHaveAttribute('href', '/transactions?activity=none');
    expect(screen.getByRole('link', { name: 'Look at them' })).toHaveAttribute('href', '/transactions?activity=sign');
    // A gain worked out from the shares sold has no transactions to open.
    expect(screen.queryByRole('link', { name: 'Realized gain or loss' })).toBeNull();
    expect(api.unhandled).toEqual([]);
  });

  it('keeps to a year and an account, broken down by source', async () => {
    show(`/investments/activity-report?year=2026&account=${PLAN}&by=source`);
    await screen.findByRole('group', { name: 'Activity totals for 2026' });
    expect(lines('Money in')).toEqual(['ContributionPre-tax2$200.10', 'Employer match1$50.20']);
    expect(screen.queryByRole('region', { name: 'Costs' })).toBeNull();
    await waitFor(() => expect(screen.getByRole('link', { name: 'Contribution' })).toHaveAttribute('href', '/transactions?activity=contribution&dateFrom=2026-01-01&dateTo=2026-12-31&accountId=7'));
  });

  it('says so when there is nothing, and when it did not load', async () => {
    show(undefined, { rows: [], shares: [] });
    expect(await screen.findByText('No investment activity yet')).toBeInTheDocument();
    show(undefined, apiError(500, 'Internal server error', 'INTERNAL_ERROR'));
    expect(await screen.findByText("The activity report didn't load", undefined, { timeout: 8000 })).toBeInTheDocument();
  }, 15_000);
});

describe('ImportInvestmentActivityPage', () => {
  const IMPORT = 'POST /investments/activity/import';
  const CSV = [
    'Plan name:,MADE-UP PLAN',
    '',
    'Date,Transaction Type,Investment,Source,Shares/Units,Amount',
    '01/05/2026,CONTRIBUTION,MADE-UP FUND,PRE-TAX,2.5,100.00',
    '01/05/2026,CONTRIBUTION,MADE-UP FUND,COMPANY MATCH,1.25,50.00',
  ].join('\n');

  it('checks the file first, shows every row, and imports only once it is confirmed', async () => {
    const seen = { uuid: uuidFor(151, 5), date: '2026-01-06', amount: '100.00', description: 'CONTRIBUTIONS' };
    const api = mockApi({
      'GET /accounts': accounts,
      [IMPORT]: (req: { body: unknown }) => ({
        dry_run: (req.body as { dry_run: boolean }).dry_run,
        rows: [{ result: 'matched', transaction: seen }, { result: 'added', transaction: null }],
        counts: { matched: 1, added: 1, recorded: 0, skipped: 0 },
        added_amount: '50.00',
        adjusted_amount: '-50.00',
        unmatched: [{ ...seen, uuid: uuidFor(151, 6), description: 'SOMETHING ELSE' }],
        counted_twice: [{ ...seen, uuid: uuidFor(151, 7), description: 'POSTED SINCE' }],
      }),
    });
    const { container } = renderWithProviders(<Theme><ImportInvestmentActivityPage /></Theme>, { route: `/investments/activity-report/import?account=${PLAN}` });
    await waitFor(() => expect(screen.getByRole('combobox', { name: /Account/ })).toHaveTextContent('Made-up 401(k)'));
    expect(screen.getByRole('button', { name: 'Check the file' })).toBeDisabled();
    // The account follows the bank's balance, so it is kept without asking.
    expect(screen.getByRole('switch')).toBeChecked();

    const input = container.ownerDocument.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.upload(input, new File([CSV], 'history.csv', { type: 'text/csv' }));
    await screen.findByText('history.csv: 2 rows');
    await userEvent.click(screen.getByRole('button', { name: 'Check the file' }));

    const rows = within(await screen.findByRole('region', { name: 'Rows of the file' })).getAllByRole('row').slice(1);
    expect(rows.map((one) => one.textContent)).toEqual([expect.stringContaining('ContributionPre-taxMADE-UP FUND2.5$100.00In Nuggets already'), expect.stringContaining('Employer matchMADE-UP FUND1.25$50.00New')]);
    expect(within(screen.getByRole('region', { name: 'Counted twice' })).getByRole('link', { name: 'POSTED SINCE' })).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Not in the file' })).getByRole('link', { name: 'SOMETHING ELSE' })).toBeInTheDocument();
    expect(api.calls(IMPORT).map((call) => (call.body as { dry_run: boolean }).dry_run)).toEqual([true]);

    await userEvent.click(screen.getByRole('button', { name: 'Import' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText(/1 transaction is added, \$50\.00 in all/)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole('button', { name: 'Import' }));
    expect(await screen.findByText('Imported')).toBeInTheDocument();
    expect(api.calls(IMPORT)[1]?.body).toMatchObject({ account_uuid: PLAN, keep_balance: true, dry_run: false, rows: [{ date: '2026-01-05', kind: 'contribution', source: 'pre_tax' }, { source: 'employer_match' }] });
  });

  it('names the lines it couldn’t read, and forgets a check when the balance choice changes', async () => {
    mockApi({
      'GET /accounts': accounts,
      [IMPORT]: { dry_run: true, rows: [{ result: 'skipped', transaction: null }], counts: { matched: 0, added: 0, recorded: 0, skipped: 1 }, added_amount: '0', adjusted_amount: '0', unmatched: [], counted_twice: [] },
    });
    const { container } = renderWithProviders(<Theme><ImportInvestmentActivityPage /></Theme>, { route: `/investments/activity-report/import?account=${BROKER}` });
    await waitFor(() => expect(screen.getByRole('switch')).not.toBeChecked());
    const bad = `${CSV.split('\n').slice(0, 4).join('\n')}\n13/45/2026,CONTRIBUTION,MADE-UP FUND,PRE-TAX,1,10.00`;
    await userEvent.upload(container.ownerDocument.querySelector<HTMLInputElement>('input[type="file"]')!, new File([bad], 'history.csv', { type: 'text/csv' }));
    expect(await screen.findByText(/Line 5 is left out/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Check the file' }));
    expect(await screen.findByText('Every row is in Nuggets already')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
    await userEvent.click(screen.getByRole('switch'));
    expect(screen.queryByText('Every row is in Nuggets already')).toBeNull();
  });
});

describe('ActivityTypesSettingsPage', () => {
  const types: ActivityTypes = {
    kinds: ACTIVITY_KINDS.map((kind) => ({
      kind,
      group: ACTIVITY_KIND_INFO[kind].group,
      name: kind === 'plan_fee' ? 'Recordkeeping' : ACTIVITY_KIND_INFO[kind].label,
      renamed: kind === 'plan_fee',
      types: kind === 'fee' ? [{ uuid: OWN, name: 'Loan fee', transactions: 2 }] : [],
    })),
  };
  const menu = async (name: string, item: string) => {
    await userEvent.click(await screen.findByRole('button', { name: `More for ${name}` }));
    await userEvent.click(await screen.findByRole('menuitem', { name: item }));
  };

  it('renames, resets, adds and deletes', async () => {
    const api = mockApi({
      'GET /activity-types': types,
      'PUT /activity-types/kinds': types,
      'POST /activity-types': apiError(409, 'There is already an activity type called “Fee”.', 'ACTIVITY_NAME_TAKEN'),
      'DELETE /activity-types/:uuid': types,
    });
    renderWithProviders(<Theme><ActivityTypesSettingsPage /></Theme>, { route: '/settings/activity-types' });

    await menu('Contribution', 'Rename…');
    const name = await screen.findByRole('textbox', { name: /Name/ });
    expect(name).toHaveValue('Contribution');
    await userEvent.clear(name);
    await userEvent.type(name, 'Deposit');
    await userEvent.click(screen.getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(api.calls('PUT /activity-types/kinds')[0]?.body).toEqual({ kind: 'contribution', name: 'Deposit' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await menu('Recordkeeping', 'Use Nuggets’ name');
    await waitFor(() => expect(api.calls('PUT /activity-types/kinds')[1]?.body).toEqual({ kind: 'plan_fee', name: null }));

    await menu('Dividend', 'Add a type under it…');
    await userEvent.type(await screen.findByRole('textbox', { name: /Name/ }), 'Fee');
    await userEvent.click(screen.getByRole('button', { name: 'Add type' }));
    expect(await screen.findByText('Another type has this name.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await menu('Loan fee', 'Delete…');
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText(/2 transactions set to it by hand will be Fee instead/)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.calls('DELETE /activity-types/:uuid')).toHaveLength(1));
  }, 20_000);
});

describe('HelpPage', () => {
  it('explains every activity type, source and tax type', () => {
    renderWithProviders(<Theme><HelpPage /></Theme>, { route: '/help' });
    for (const kind of ACTIVITY_KINDS) expect(screen.getByText(ACTIVITY_KIND_INFO[kind].help)).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['Activity type', 'Source', 'Tax type', 'When the bank has the sign wrong', 'Copying backups to Amazon S3']);
  });
});
