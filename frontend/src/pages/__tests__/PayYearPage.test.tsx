import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Route, Routes } from 'react-router-dom';
import toast from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRoute } from '../../test/apiServer';
import { pinTimeZone } from '../../test/timeZone';
import { employer, person } from '../../test/paycheckFixtures';
import { closedPayYear, employerRef, payYearCheck, payYearEmployer, payYearRow, payYearSummary, yearEndedCheck } from '../../test/payYearFixtures';
import PayYearPage from '../PayYearPage';

/**
 * One person's pay year: its pay and where it comes from, each employer's W-2 figures beside its
 * paystubs' box by box (no W-2, a difference, box 3's cap), the checks (what a close waits for
 * first, then what was found, each leading where it is looked into), closing after asking with the
 * open checks listed, and a closed year's saved figures, what changed since, and Reopen for a
 * ledger admin only.
 */

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() }, toast: { success: vi.fn(), error: vi.fn() } }));
const role = vi.hoisted(() => ({ tenantRole: 'member' as 'admin' | 'member' | null, orgRole: null as 'admin' | 'member' | null, isDeploymentAdmin: false }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => role }));

const robin = person(1, 'Robin');
const acme = employer(1, 'Acme Corp');
const globex = employer(2, 'Globex');

const acmeYear = payYearEmployer(acme, {
  pay: 90000,
  pay_source: 'w2_box_5',
  stub_gross_pay: 88000,
  paycheck_count: 24,
  w2_count: 1,
  rows: [
    payYearRow('box_1', 84000, 82000),
    payYearRow('box_2', 9800, 9800),
    payYearRow('box_3', 176100, 176100, {
      capped_at: 176100,
      note: 'The stubs’ figure is cut to the year’s Social Security wage base, where Social Security wages stop.',
    }),
    payYearRow('box_6', 1305, 1330.5),
  ],
});
const globexYear = payYearEmployer(globex, {
  pay: 12000,
  pay_source: 'stubs',
  stub_gross_pay: 12000,
  paycheck_count: 4,
  w2_count: 0,
  rows: [payYearRow('box_1', null, 12000)],
});

const missingW2 = payYearCheck({
  kind: 'missing_w2',
  employer: employerRef(globex),
  message: 'Paychecks in 2025, but no W-2 for 2025 on file: this employer’s pay counts from the stubs’ gross pay.',
});
const ssa = payYearCheck({
  kind: 'ssa_medicare_earnings',
  w2_amount: 90000,
  compared_amount: 88000,
  difference: 2000,
  message: 'The W-2s’ Medicare wages (box 5) differ from the Social Security statement’s Medicare earnings for 2025: a W-2 may not be on file, or SSA’s record may need correcting.',
});
const box1Differs = payYearCheck({
  kind: 'box_difference',
  employer: employerRef(acme),
  row_key: 'box_1',
  w2_amount: 84000,
  compared_amount: 82000,
  difference: 2000,
  message: 'Box 1, wages: the W-2 reports more than the stubs on file. A paystub may not be on file, or a line may be filed under a category that counts as something else.',
});
const agrees = payYearCheck({
  kind: 'ssa_medicare_earnings',
  ok: true,
  w2_amount: 90000,
  compared_amount: 90000.4,
  difference: -0.4,
  message: 'The W-2s’ Medicare wages (box 5) agree with the Social Security statement’s Medicare earnings for 2025.',
});

const open2025 = payYearSummary({
  person: robin,
  tax_year: 2025,
  pay: 102000,
  pay_source: 'mixed',
  stub_gross_pay: 100000,
  w2_count: 1,
  paycheck_count: 28,
  employer_count: 2,
  issue_count: 3,
  employers: [acmeYear, globexYear],
  // In the server's order: the year's end first, the agreeing one before the differences.
  checks: [yearEndedCheck(2025, true), agrees, box1Differs, missingW2, ssa],
});

const closed2025 = closedPayYear({
  ...open2025,
  checks: [yearEndedCheck(2025, true), missingW2],
  since_close: {
    rows: [
      {
        employer: employerRef(acme),
        key: 'box_1',
        label: 'Box 1, wages',
        saved: { w2_amount: 84000, stub_amount: 82000, difference: 2000 },
        now: { w2_amount: 84000, stub_amount: 83000, difference: 1000 },
      },
      { employer: employerRef(acme), key: 'box_10', label: 'Box 10, dependent care benefits', saved: null, now: { w2_amount: 0, stub_amount: 500, difference: -500 } },
    ],
    checks: [],
  },
});

let api: ReturnType<typeof mockApi>;
const show = (routes: Record<string, ApiRoute> = {}, route = `/paychecks/pay-years/${robin.uuid}/2025`) => {
  api = mockApi({
    'GET /settings/general': [],
    'GET /pay-years/:personUuid/:year': open2025,
    ...routes,
  });
  return renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/paychecks/pay-years/:personUuid/:year" element={<PayYearPage />} />
        <Route path="/paychecks/pay-years" element={<p>The list</p>} />
      </Routes>
    </Theme>,
    { route },
  );
};

/** An employer's table: its rows after the header, each as its cells' text. */
const tableRows = (name: string) =>
  within(screen.getByRole('region', { name }))
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));

const checkLinks = () => within(screen.getByRole('list', { name: '2025 checks' })).getAllByRole('link');

beforeEach(() => {
  role.tenantRole = 'member';
  role.orgRole = null;
  role.isDeploymentAdmin = false;
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

describe('A pay year', () => {
  pinTimeZone('UTC', '2026-11-30T12:00:00Z');

  it('shows the year’s pay with its source, the paystubs’ gross, the counts, and links to the year’s W-2s and paychecks', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Robin, 2025' })).toBeInTheDocument();
    expect(api.calls('GET /pay-years/:personUuid/:year')[0]?.params).toEqual({ personUuid: robin.uuid, year: '2025' });
    expect(screen.getByText('Open: its paychecks and W-2s can change.')).toBeInTheDocument();

    const band = within(screen.getByRole('group', { name: 'Robin’s 2025 pay' }));
    expect(band.getByText('Wages (W-2 box 5)').closest('.stat')).toHaveTextContent('$102,000.00W-2s and paystubs');
    expect(band.getByText('Paystubs’ gross pay').closest('.stat')).toHaveTextContent('$100,000.00');
    expect(band.getByRole('link', { name: 'W-2s' })).toHaveAttribute('href', `/paychecks/w2s?person=${robin.uuid}&year=2025`);
    expect(band.getByRole('link', { name: 'W-2s' }).closest('.stat')).toHaveTextContent('1');
    expect(band.getByRole('link', { name: 'Paychecks' })).toHaveAttribute('href', `/paychecks?person=${robin.uuid}&year=2025`);
    expect(band.getByRole('link', { name: 'Paychecks' }).closest('.stat')).toHaveTextContent('28');
  });

  it('calls the pay the paystubs’ gross pay when it comes from them alone', async () => {
    show({ 'GET /pay-years/:personUuid/:year': { ...open2025, pay: 12000, pay_source: 'stubs', employers: [globexYear], checks: [yearEndedCheck(2025, true), missingW2] } });
    const band = within(await screen.findByRole('group', { name: 'Robin’s 2025 pay' }));
    expect(band.getByText('Gross pay (paystubs)').closest('.stat')).toHaveTextContent('$12,000.00from paystubs');
  });

  it('compares each employer’s W-2 with its paystubs box by box: no W-2, a difference in amber, box 3’s cap', async () => {
    show();
    await screen.findByRole('heading', { level: 1, name: 'Robin, 2025' });

    const acmeTable = screen.getByRole('region', { name: 'Acme Corp' });
    expect(acmeTable).toHaveTextContent('Pay $90,000.00 from W-2s (box 5) · Paystubs’ gross pay $88,000.00 · 24 paychecks · 1 W-2');
    expect(within(acmeTable).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Box', 'W-2', 'Paystubs', 'Not on file']);
    expect(tableRows('Acme Corp')).toEqual([
      ['Box 1, wages', '$84,000.00', '$82,000.00', '+$2,000.00'],
      ['Box 2, federal income tax', '$9,800.00', '$9,800.00', '$0.00'],
      [
        'Box 3, Social Security wagesThe stubs’ figure is cut to the year’s Social Security wage base, where Social Security wages stop. Wage base $176,100.00.',
        '$176,100.00',
        '$176,100.00',
        '$0.00',
      ],
      ['Box 6, Medicare tax', '$1,305.00', '$1,330.50', '($25.50)'],
    ]);
    // A difference is amber, and only a difference.
    const differs = within(acmeTable).getByText('+$2,000.00').closest('[data-differs]');
    expect(differs).toHaveAttribute('data-accent-color', 'amber');
    expect(within(acmeTable).getByText('($25.50)').closest('[data-differs]')).toHaveAttribute('data-accent-color', 'amber');
    expect(within(acmeTable).getAllByText('$9,800.00')[0]?.closest('[data-differs]')).toBeNull();
    expect(within(acmeTable).getAllByText('$0.00')[0]?.closest('[data-differs]')).toBeNull();
    expect(within(acmeTable).getByRole('link', { name: 'Acme Corp’s 2025 paychecks' })).toHaveAttribute('href', `/paychecks?person=${robin.uuid}&year=2025&employer=${acme.uuid}`);
    expect(within(acmeTable).getByRole('link', { name: 'Acme Corp’s 2025 W-2s' })).toHaveAttribute('href', `/paychecks/w2s?person=${robin.uuid}&year=2025&employer=${acme.uuid}`);

    // An employer with stubs and no W-2: its pay is the stubs', and its W-2 column says there is none.
    expect(screen.getByRole('region', { name: 'Globex' })).toHaveTextContent('Pay $12,000.00 from paystubs · Paystubs’ gross pay $12,000.00 · 4 paychecks · 0 W-2s');
    expect(tableRows('Globex')).toEqual([['Box 1, wages', 'No W-2', '$12,000.00', '—']]);
  });

  it('lists the checks that found something first, each leading where it is looked into, and leaves out the year’s end once it has passed', async () => {
    show();
    await screen.findByRole('heading', { level: 1, name: 'Robin, 2025' });
    const checks = screen.getByRole('region', { name: 'Checks' });
    expect(within(checks).queryByText('2025 has ended.')).toBeNull();
    expect(within(checks).queryByText('Not ready to close')).toBeNull();

    const links = checkLinks();
    expect(links.map((link) => link.querySelector('.rt-Text')?.textContent)).toEqual([
      'Acme Corp · Box 1, wages',
      'Globex · No W-2 on file',
      'Social Security statement',
      'Social Security statement',
    ]);
    // The difference, the missing W-2 (add one for the person, the year and the employer), SSA's statement, then what agrees.
    expect(links[0]).toHaveAttribute('href', `/paychecks?person=${robin.uuid}&year=2025&employer=${acme.uuid}`);
    expect(links[0]).toHaveTextContent('W-2s $84,000.00 · paystubs $82,000.00.');
    expect(links[0]).toHaveTextContent('+$2,000.00');
    expect(links[1]).toHaveAttribute('href', `/paychecks/w2s/new?person=${robin.uuid}&year=2025&employer=${globex.uuid}`);
    expect(links[1]).toHaveTextContent('Paychecks in 2025, but no W-2 for 2025 on file');
    expect(links[2]).toHaveAttribute('href', '/retirement?tab=social-security');
    expect(links[2]).toHaveTextContent('differ from the Social Security statement’s Medicare earnings for 2025');
    expect(links[2]).toHaveTextContent('W-2s $90,000.00 · Social Security statement $88,000.00.');
    expect(links[2]?.querySelector('[data-tone]')).toHaveAttribute('data-tone', 'amber');
    expect(links[3]).toHaveTextContent('agree with the Social Security statement’s Medicare earnings for 2025');
    expect(links[3]?.querySelector('[data-tone]')).toHaveAttribute('data-tone', 'green');
  });

  it('reads a check of any kind by its employer and its own message', async () => {
    const noBox5 = payYearCheck({
      kind: 'w2_without_medicare_wages',
      employer: employerRef(acme),
      w2_amount: 0,
      compared_amount: 88000,
      difference: -88000,
      message: 'This employer’s W-2 shows no Medicare wages (box 5), so the year’s pay from it is 0.',
    });
    show({ 'GET /pay-years/:personUuid/:year': { ...open2025, checks: [yearEndedCheck(2025, true), noBox5] } });
    await screen.findByRole('heading', { level: 1, name: 'Robin, 2025' });
    const [link] = checkLinks();
    expect(link).toHaveTextContent('Acme Corp · No Medicare wages on the W-2');
    expect(link).toHaveTextContent('This employer’s W-2 shows no Medicare wages (box 5), so the year’s pay from it is 0. W-2s $0.00 · paystubs’ gross pay $88,000.00.');
    expect(link).toHaveAttribute('href', `/paychecks/w2s?person=${robin.uuid}&year=2025&employer=${acme.uuid}`);
  });

  it('closes the year after asking, listing the checks still open, and then shows it closed', async () => {
    const user = userEvent.setup();
    // The server answers the year as it is: closed once the close is taken.
    let year = open2025;
    show({
      'GET /pay-years/:personUuid/:year': () => year,
      'POST /pay-years/:personUuid/:year/close': () => {
        year = closedPayYear(open2025);
        return year;
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Close 2025' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent(
      'Closing 2025 saves its figures as they are and locks Robin’s 2025 paychecks and W-2s: they can’t be changed until a ledger admin reopens the year. These 3 checks are still open:',
    );
    const listed = within(dialog).getAllByRole('listitem').map((item) => item.textContent);
    expect(listed).toEqual([
      expect.stringContaining('Acme Corp: Box 1, wages: the W-2 reports more than the stubs on file.'),
      expect.stringContaining('Globex: Paychecks in 2025, but no W-2 for 2025 on file'),
      expect.stringContaining('The W-2s’ Medicare wages (box 5) differ from the Social Security statement’s'),
    ]);
    // Nothing is closed until it is confirmed.
    expect(api.calls('POST /pay-years/:personUuid/:year/close')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Close 2025' }));
    await waitFor(() => expect(api.calls('POST /pay-years/:personUuid/:year/close')).toHaveLength(1));
    expect(api.calls('POST /pay-years/:personUuid/:year/close')[0]?.params).toEqual({ personUuid: robin.uuid, year: '2025' });
    expect(await screen.findByText('Closed on Feb 1, 2026 by Sam Lee.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close 2025' })).toBeNull();
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('2025 closed for Robin');
  });

  it('keeps it open when the close is cancelled, and says why when the server refuses it', async () => {
    const user = userEvent.setup();
    show({ 'POST /pay-years/:personUuid/:year/close': apiError(409, 'The pay year was being closed, reopened or written at the same time, so nothing was closed. Try again.', 'RECORD_BUSY') });
    await user.click(await screen.findByRole('button', { name: 'Close 2025' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Not yet' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.calls('POST /pay-years/:personUuid/:year/close')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Close 2025' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Close 2025' }));
    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith('The pay year was being closed, reopened or written at the same time, so nothing was closed. Try again.'));
    expect(screen.getByRole('button', { name: 'Close 2025' })).toBeInTheDocument();
  });

  it('says before the year ends that it can be closed once 31 December has passed, and offers no close', async () => {
    const open2026 = payYearSummary({ person: robin, tax_year: 2026, year_ended: false, employers: [acmeYear], pay: 90000, pay_source: 'w2_box_5' });
    show({ 'GET /pay-years/:personUuid/:year': open2026 }, `/paychecks/pay-years/${robin.uuid}/2026`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Robin, 2026' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Close/ })).toBeNull();
    const notice = within(screen.getByRole('region', { name: 'Checks' })).getByText('Not ready to close').closest('.rt-CalloutRoot');
    expect(notice).toHaveTextContent('2026 hasn’t ended yet: its pay year can be closed once 31 December has passed.');
  });

  it('shows a closed year: when and by whom, its saved figures, what changed since, and Reopen for a ledger admin', async () => {
    const user = userEvent.setup();
    role.tenantRole = 'admin';
    let year = closed2025;
    show({
      'GET /pay-years/:personUuid/:year': () => year,
      'POST /pay-years/:personUuid/:year/reopen': () => {
        year = open2025;
        return year;
      },
    });
    expect(await screen.findByText('Closed on Feb 1, 2026 by Sam Lee.')).toBeInTheDocument();
    expect(screen.getByText('2025 is closed for Robin').closest('.rt-CalloutRoot')).toHaveTextContent(
      'Its paychecks and W-2s can’t be changed, and these are its figures as saved at the close. Reopen it to change them.',
    );
    const changed = screen.getByText('Since this year was closed, these figures changed:').closest('.rt-CalloutRoot');
    expect(changed).toHaveTextContent('Acme Corp · Box 1, wages: W-2 $84,000.00, paystubs $82,000.00 at the close; W-2 $84,000.00, paystubs $83,000.00 now.');
    expect(changed).toHaveTextContent('Acme Corp · Box 10, dependent care benefits: new since the close (W-2 $0.00, paystubs $500.00 now).');
    // The saved figures, and the saved checks: the missing W-2 leads to the year's W-2s now (none can be added to a closed year).
    expect(screen.getByRole('region', { name: 'Checks' })).toHaveTextContent('As they stood when the year was closed.');
    expect(checkLinks()[0]).toHaveAttribute('href', `/paychecks/w2s?person=${robin.uuid}&year=2025&employer=${globex.uuid}`);
    expect(screen.queryByRole('button', { name: 'Close 2025' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Reopen 2025' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Robin’s 2025 paychecks and W-2s can be changed again');
    expect(api.calls('POST /pay-years/:personUuid/:year/reopen')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Reopen 2025' }));
    await waitFor(() => expect(api.calls('POST /pay-years/:personUuid/:year/reopen')).toHaveLength(1));
    expect(api.calls('POST /pay-years/:personUuid/:year/reopen')[0]?.params).toEqual({ personUuid: robin.uuid, year: '2025' });
    expect(await screen.findByText('Open: its paychecks and W-2s can change.')).toBeInTheDocument();
    expect(screen.queryByText('Since this year was closed, these figures changed:')).toBeNull();
  });

  it('says which checks stand otherwise today, such as the Social Security statement corrected since the close', async () => {
    const differsNow = payYearCheck({
      kind: 'ssa_medicare_earnings',
      w2_amount: 90000,
      compared_amount: 85000,
      difference: 5000,
      message: 'The W-2s’ Medicare wages (box 5) differ from the Social Security statement’s Medicare earnings for 2025: a W-2 may not be on file, or SSA’s record may need correcting.',
    });
    const box1Now = { ...box1Differs, compared_amount: 83000, difference: 1000 };
    show({
      'GET /pay-years/:personUuid/:year': closedPayYear({
        ...open2025,
        checks: [yearEndedCheck(2025, true), agrees, box1Differs, missingW2],
        since_close: {
          rows: [closed2025.since_close?.rows[0] as never],
          // Today: SSA's statement differs; the missing W-2 is unchanged; box 1's difference is the row's to say.
          checks: [yearEndedCheck(2025, true), differsNow, box1Now, missingW2],
        },
      }),
    });
    await screen.findByText('Closed on Feb 1, 2026 by Sam Lee.');
    const changed = screen.getByText('Since this year was closed, these figures changed:').closest('.rt-CalloutRoot');
    expect(changed).toHaveTextContent(
      'Social Security statement: agreed at the close (W-2s $90,000.00 · Social Security statement $90,000.40); differs now (W-2s $90,000.00 · Social Security statement $85,000.00).',
    );
    expect(changed).toHaveTextContent('or the Social Security statement may have changed');
    // Box 1 once, by its row; the missing W-2 not at all.
    expect(changed?.textContent?.match(/Box 1, wages/g)).toHaveLength(1);
    expect(changed).not.toHaveTextContent('No W-2 on file');
    // The checks card keeps the saved checks, and points at the notice.
    const checks = screen.getByRole('region', { name: 'Checks' });
    expect(checks).toHaveTextContent('As they stood when the year was closed. The notice above says which stand otherwise today.');
    expect(within(checks).getByText('Social Security statement').closest('a')?.querySelector('[data-tone]')).toHaveAttribute('data-tone', 'green');
  });

  it('says when a check is new or gone since the close, and only checks: no row changed', async () => {
    show({
      'GET /pay-years/:personUuid/:year': closedPayYear({
        ...open2025,
        checks: [yearEndedCheck(2025, true), agrees],
        since_close: { rows: [], checks: [yearEndedCheck(2025, true), missingW2] },
      }),
    });
    await screen.findByText('Closed on Feb 1, 2026 by Sam Lee.');
    const changed = screen.getByText('Since this year was closed, these figures changed:').closest('.rt-CalloutRoot');
    expect(changed).toHaveTextContent('Social Security statement: gone since the close (W-2s $90,000.00 · Social Security statement $90,000.40).');
    expect(changed).toHaveTextContent('Globex · No W-2 on file: new since the close. Paychecks in 2025, but no W-2 for 2025 on file');
  });

  it('says when the figures saved at the close couldn’t be read, so these are today’s', async () => {
    show({ 'GET /pay-years/:personUuid/:year': { ...closedPayYear(open2025), statement_unreadable: true, since_close: null } });
    await screen.findByText('Closed on Feb 1, 2026 by Sam Lee.');
    const notice = screen.getByText('The figures saved at the close couldn’t be read').closest('.rt-CalloutRoot');
    expect(notice).toHaveTextContent('These are today’s figures instead. A ledger admin can reopen the year and close it again to save them anew.');
    // Nothing says they are the ones saved.
    expect(screen.getByText('2025 is closed for Robin').closest('.rt-CalloutRoot')).toHaveTextContent('Its paychecks and W-2s can’t be changed. A ledger admin can reopen it.');
    expect(document.body).not.toHaveTextContent('as saved at the close');
    expect(screen.getByRole('region', { name: 'Checks' })).toHaveTextContent('As they stand today: the ones saved at the close couldn’t be read.');
  });

  it('says a year with W-2s and no paystubs has nothing to compare them with, rather than that they agree', async () => {
    const w2Only = payYearEmployer(acme, { pay: 5000, stub_gross_pay: null, paycheck_count: 0, w2_count: 1, rows: [payYearRow('box_1', 5000, 0)] });
    show({
      'GET /pay-years/:personUuid/:year': { ...open2025, pay: 5000, pay_source: 'w2_box_5', stub_gross_pay: null, paycheck_count: 0, employer_count: 1, issue_count: 0, employers: [w2Only], checks: [yearEndedCheck(2025, true)] },
    });
    const checks = await screen.findByRole('region', { name: 'Checks' });
    expect(checks).toHaveTextContent('Nothing to look into: there are no paystubs on file to compare the W-2s with.');
    expect(checks).not.toHaveTextContent('agree');
  });

  it.each([
    ['an organization admin', () => (role.orgRole = 'admin')],
    ['a deployment admin', () => (role.isDeploymentAdmin = true)],
  ])('offers Reopen to %s too', async (_who, make) => {
    make();
    show({ 'GET /pay-years/:personUuid/:year': closed2025 });
    expect(await screen.findByRole('button', { name: 'Reopen 2025' })).toBeInTheDocument();
  });

  it('tells a member that a ledger admin can reopen a closed year, and offers no Reopen', async () => {
    show({ 'GET /pay-years/:personUuid/:year': closedPayYear(open2025) });
    expect(await screen.findByText('2025 is closed for Robin')).toBeInTheDocument();
    expect(screen.getByText('2025 is closed for Robin').closest('.rt-CalloutRoot')).toHaveTextContent('A ledger admin can reopen it.');
    expect(screen.queryByRole('button', { name: /Reopen/ })).toBeNull();
    // Nothing changed since its close: no notice of changes.
    expect(screen.queryByText('Since this year was closed, these figures changed:')).toBeNull();
  });

  it('says it isn’t there for a 404, and for an address no pay year can be, without asking', async () => {
    show({ 'GET /pay-years/:personUuid/:year': apiError(404, 'Household person not found', 'NOT_FOUND') });
    expect(await screen.findByRole('heading', { level: 1, name: 'Pay year not found' })).toBeInTheDocument();
    expect(screen.getByText('This person isn’t in the household any more.')).toBeInTheDocument();
  });

  it.each([`/paychecks/pay-years/not-a-uuid/2025`, `/paychecks/pay-years/${robin.uuid}/1969`, `/paychecks/pay-years/${robin.uuid}/25`])(
    'asks nothing for %s',
    async (route) => {
      show({}, route);
      expect(await screen.findByRole('heading', { level: 1, name: 'Pay year not found' })).toBeInTheDocument();
      expect(api.calls('GET /pay-years/:personUuid/:year')).toHaveLength(0);
    },
  );
});
