import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import type { Loan } from '@nuggets/shared';
import { apiError, mockApi, type ApiRequest } from '../../test/apiServer';
import { loan } from '../../test/loanFixtures';
import { UPLOADS_TO_TOP, uuidFor } from '../../test/fixtures';
import { renderWithProviders } from '../../test/renderWithProviders';
import AddLoanPage from '../AddLoanPage';
import EditLoanPage from '../EditLoanPage';
import LoanPage from '../LoanPage';
import LoanPayoffOrderPage from '../LoanPayoffOrderPage';
import LoansPage from '../LoansPage';

Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });
// The charts draw to a canvas jsdom has no size for: what they are given is what is checked.
vi.mock('../../components/reports/TrendChart', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../components/reports/TrendChart')>()),
  default: ({ series }: { series: { id: string; data: { x: string; y: number }[] }[] }) => (
    <ul aria-label="Chart">{series.map((line) => <li key={line.id}>{`${line.id}: ends ${line.data[line.data.length - 1]?.x}`}</li>)}</ul>
  ),
}));

const TODAY = '2026-11-15';
const car = loan({
  uuid: uuidFor(70, 2), name: 'Car loan', kind: 'auto', website: null, rate: 9, owed: 8000, original_amount: 16000, paid_percent: 50,
  outlook: { monthly_payment: 400, payoff_date: '2028-08-01', months: 21, interest: 700, covers_interest: true },
});
const paid = loan({ uuid: uuidFor(70, 3), name: 'Student loan', owed: 0, paid_off: true, paid_percent: 100, outlook: null });
const plan = { uuid: uuidFor(73, 1), name: 'Faster', in_use: false, monthly_payment: 2200, one_time_amount: null, one_time_date: null, yearly_amount: null, yearly_month: null };

type Api = Parameters<typeof mockApi>[0];
let api: ReturnType<typeof mockApi>;
const render = (route: string, routes: Api) => {
  api = mockApi({ 'GET /settings/general': [], ...routes });
  return renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/loans" element={<LoansPage />} />
        <Route path="/loans/add" element={<AddLoanPage />} />
        <Route path="/loans/payoff-order" element={<LoanPayoffOrderPage />} />
        <Route path="/loans/:uuid/edit" element={<EditLoanPage />} />
        <Route path="/loans/:uuid" element={<LoanPage />} />
      </Routes>
    </Theme>,
    { route },
  );
};
const detailRoutes = (shown: Loan): Api => ({
  'GET /loans/:uuid': { today: TODAY, loan: shown, history: [{ date: '2026-10-31', owed: 200700 }, { date: TODAY, owed: 200000 }] },
  'GET /loans/:uuid/payments': {
    payments: [{ transaction_uuid: uuidFor(74, 1), date: '2026-11-01', description: 'EXAMPLE BANK', account: 'Checking', type: 'expense', amount: 1700, interest: 1003.5, escrow: 200, principal: 496.5, extra: 0 }],
    total: 1,
  },
  'GET /loans/:uuid/attachments': { attachments: [], upload_folder: UPLOADS_TO_TOP },
});

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('LoansPage', () => {
  const list = { 'GET /loans': { today: TODAY, loans: [loan(), car, paid] } };
  const names = () => screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);

  it('shows the active loans, soonest paid off first, with their totals and the lender’s site', async () => {
    render('/loans', list);
    const card = await screen.findByRole('article', { name: 'Cabin mortgage' });
    expect(names()).toEqual(['Car loan', 'Cabin mortgage']);
    expect(card).toHaveTextContent('$200,000.00');
    expect(card).toHaveTextContent('Aug 2044');
    expect(within(card).getByRole('link', { name: /Details/ })).toHaveAttribute('href', `/loans/${loan().uuid}`);
    const site = within(card).getByRole('link', { name: /site|website|lender/i });
    expect(site).toHaveAttribute('href', 'https://lender.example/');
    expect(site).toHaveAttribute('rel', expect.stringContaining('noopener'));
    const totals = screen.getByRole('group', { name: 'Loans together' });
    expect(totals).toHaveTextContent('$208,000.00');
    expect(totals).toHaveTextContent('Aug 2044');
  });

  it('sorts by rate, and shows the ones paid off under their filter', async () => {
    render('/loans?sort=balance', list);
    await screen.findByRole('article', { name: 'Car loan' });
    expect(names()).toEqual(['Cabin mortgage', 'Car loan']);
    await userEvent.click(screen.getByRole('button', { name: 'Paid off' }));
    expect(names()).toEqual(['Student loan']);
  });

  it('offers the first loan when there is none', async () => {
    render('/loans', { 'GET /loans': { today: TODAY, loans: [] } });
    expect(await screen.findByRole('link', { name: 'Add your first loan' })).toHaveAttribute('href', '/loans/add');
  });
});

describe('LoanPage', () => {
  it('says where the loan stands, and shows a payment split into its parts', async () => {
    render(`/loans/${loan().uuid}`, detailRoutes(loan()));
    const standing = await screen.findByRole('group', { name: 'Where the loan stands' });
    expect(standing).toHaveTextContent('1 year 6 months ahead of schedule');
    const row = await screen.findByRole('row', { name: /EXAMPLE BANK/ });
    for (const part of ['$1,003.50', '$496.50', '$200.00']) expect(row).toHaveTextContent(part);
  });

  it('works out a bigger payment as it is typed, draws it beside the present one, and saves it as a plan', async () => {
    render(`/loans/${loan().uuid}`, { ...detailRoutes(loan()), 'POST /loans/:uuid/plans': { loan: loan() } });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '+$250' }));
    expect(screen.getByText('Interest saved')).toBeInTheDocument();
    expect(screen.getByText(/sooner$/)).toBeInTheDocument();
    expect(screen.getByText('$250.00 more than now.')).toBeInTheDocument();
    expect(within(screen.getAllByRole('list', { name: 'Chart' })[0]!).getAllByRole('listitem')).toHaveLength(3);
    await user.type(screen.getByRole('textbox', { name: 'Save this as a plan' }), 'Faster');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('POST /loans/:uuid/plans')).toHaveLength(1));
    expect(api.calls('POST /loans/:uuid/plans')[0]!.body).toMatchObject({ name: 'Faster', monthly_payment: 1950 });
  });

  it('uses a plan only once it is confirmed, saying the bill changes', async () => {
    const shown = loan({ plans: [plan] });
    render(`/loans/${loan().uuid}`, { ...detailRoutes(shown), 'POST /loans/:uuid/plans/:planUuid/use': { loan: shown } });
    await userEvent.click(await screen.findByRole('button', { name: 'Use this plan: Faster' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Cabin payment becomes $2,200.00 a month');
    expect(api.calls('POST /loans/:uuid/plans/:planUuid/use')).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Use this plan' }));
    await waitFor(() => expect(api.calls('POST /loans/:uuid/plans/:planUuid/use')).toHaveLength(1));
  });

  it('warns when the payment doesn’t cover the interest', async () => {
    render(`/loans/${loan().uuid}`, detailRoutes(loan({ bill: { ...loan().bill!, monthly_amount: 900 }, outlook: { monthly_payment: 900, payoff_date: null, months: null, interest: null, covers_interest: false } })));
    expect((await screen.findAllByText(/doesn’t cover/)).length).toBeGreaterThan(0);
    expect(screen.getByRole('group', { name: 'Where the loan stands' })).toHaveTextContent('Never');
  });

  it('says so when there is no such loan', async () => {
    render(`/loans/${loan().uuid}`, {});
    expect(await screen.findByRole('heading', { name: 'Loan not found' })).toBeInTheDocument();
  });
});

describe('LoanPayoffOrderPage', () => {
  it('compares both orders with the present payments, asking again when the extra changes', async () => {
    const order = (which: string, interest: number) => ({ order: which, debt_free_date: '2040-02-01', interest, loans: [{ uuid: car.uuid, name: 'Car loan', payoff_date: '2027-10-01' }] });
    render('/loans/payoff-order', {
      'GET /loans/payoff-order': (req: ApiRequest) => ({
        extra_monthly: Number(req.query.get('extra_monthly')), now: { debt_free_date: '2044-08-01', interest: 118700 },
        plans: [order('avalanche', 80000), order('snowball', 81000)], without_bill: [{ uuid: paid.uuid, name: 'Family loan' }],
      }),
    });
    expect(await screen.findByText('Highest rate first')).toBeInTheDocument();
    expect(screen.getByText('$38,700.00')).toBeInTheDocument();
    expect(screen.getAllByText('4 years 6 months sooner')).toHaveLength(2);
    expect(screen.getByText(/Family loan/)).toBeInTheDocument();
    const extra = screen.getByRole('textbox', { name: 'On top of today’s payments' });
    await userEvent.clear(extra);
    await userEvent.type(extra, '300');
    await waitFor(() => expect(api.calls('GET /loans/payoff-order').some((call) => call.query.get('extra_monthly') === '300')).toBe(true));
  });
});

describe('AddLoanPage', () => {
  const empty: Api = { 'GET /loans': { today: TODAY, loans: [] }, 'GET /accounts': [], 'GET /budgets/items': [], 'GET /categories': [] };

  it('says what is missing beside each box, and sends nothing', async () => {
    render('/loans/add', empty);
    await userEvent.click(await screen.findByRole('button', { name: 'Add loan' }));
    expect(await screen.findByText('Name the loan.')).toBeInTheDocument();
    for (const message of ['Give the rate as a percent, like 6.5.', 'Enter what you owe today.', 'Enter the payment.']) expect(screen.getByText(message)).toBeInTheDocument();
    expect(api.calls('POST /loans')).toHaveLength(0);
  });

  it('adds a loan with its new account, and no bill for now', async () => {
    render('/loans/add', { ...empty, ...detailRoutes(loan({ bill: null, outlook: null })), 'POST /loans': { loan: loan() } });
    const user = userEvent.setup();
    await user.type(await screen.findByRole('textbox', { name: /^Name/ }), 'Cabin mortgage');
    await user.type(screen.getByRole('textbox', { name: /^Interest rate/ }), '6');
    await user.type(screen.getByRole('textbox', { name: /^Owed today/ }), '200000');
    await user.click(screen.getByRole('radio', { name: 'None yet' }));
    await user.click(screen.getByRole('button', { name: 'Add loan' }));
    await waitFor(() => expect(api.calls('POST /loans')).toHaveLength(1));
    expect(api.calls('POST /loans')[0]!.body).toMatchObject({ name: 'Cabin mortgage', bill_uuid: null, new_account: { name: 'Cabin mortgage', owed: 200000 } });
    expect(await screen.findByRole('heading', { level: 1, name: 'Cabin mortgage' })).toBeInTheDocument();
  });
});

describe('EditLoanPage', () => {
  it('goes to the loan when only its photo failed, so the rest isn’t saved twice', async () => {
    const { container } = render(`/loans/${loan().uuid}/edit`, {
      ...detailRoutes(loan()),
      'GET /loans': { today: TODAY, loans: [loan()] },
      'GET /accounts': [],
      'GET /budgets/items': [],
      'GET /categories': [],
      'PUT /loans/:uuid': { loan: loan() },
      'POST /loans/:uuid/image': apiError(500, 'Internal server error', 'INTERNAL_ERROR'),
    });
    const user = userEvent.setup();
    await screen.findByRole('button', { name: /^Save/ });
    await user.upload(container.querySelector<HTMLInputElement>('input[type="file"]')!, new File(['x'], 'cabin.png', { type: 'image/png' }));
    await user.click(screen.getByRole('button', { name: /^Save/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Cabin mortgage' })).toBeInTheDocument();
    expect(api.calls('PUT /loans/:uuid')).toHaveLength(1);
    expect(api.calls('POST /loans/:uuid/image')).toHaveLength(1);
  });
});
