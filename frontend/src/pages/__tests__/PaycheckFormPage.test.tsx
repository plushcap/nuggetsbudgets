import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRoute } from '../../test/apiServer';
import { pinTimeZone } from '../../test/timeZone';
import { builtin, detailNode, employer, line, paycheck, person, rule, tree } from '../../test/paycheckFixtures';
import AddPaycheckPage from '../AddPaycheckPage';
import EditPaycheckPage from '../EditPaycheckPage';

/**
 * The add and edit paycheck form: the totals worked out from the lines against gross and net
 * pay, amounts taken as printed and sent pre-signed, hours and rate on earnings lines only, an
 * employer's rule filing a line by its description, and "Copy last paycheck".
 */

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() }, toast: { success: vi.fn(), error: vi.fn() } }));
Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const robin = person(1, 'Robin');
const acme = employer(1, 'Acme Corp');
const anthem = detailNode(1, 'medical', 'Anthem PPO');
const categories = tree(anthem);

const last = paycheck({
  n: 1,
  person: robin,
  employer: acme,
  pay_date: '2026-10-30',
  lines: [
    line(1, builtin('regular_pay'), 'REGULAR', '2500.00', { hours: '80.00', rate: '31.2500', ytd_amount: '47500.00' }),
    line(2, builtin('federal_income_tax'), 'FED WH', '-300.00', { ytd_amount: '-5700.00' }),
    line(3, anthem, 'MED PRETAX', '-80.50'),
  ],
});

let api: ReturnType<typeof mockApi>;
const routes = (extra: Record<string, ApiRoute> = {}) => ({
  'GET /settings/general': [],
  'GET /household-people': { people: [robin] },
  'GET /employers': { employers: [acme] },
  'GET /paycheck-categories': categories,
  'GET /paycheck-category-rules': { rules: [rule(1, acme, 'fed wh', builtin('federal_income_tax')), rule(2, acme, 'med pretax', anthem)] },
  ...extra,
});
const show = (extra: Record<string, ApiRoute> = {}, route = '/paychecks/new') => {
  api = mockApi(routes(extra));
  return renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/paychecks/new" element={<AddPaycheckPage />} />
        <Route path="/paychecks/:uuid/edit" element={<EditPaycheckPage />} />
        <Route path="/paychecks/:uuid" element={<p>The saved paycheck</p>} />
      </Routes>
    </Theme>,
    { route },
  );
};

const lineGroup = (n: number) => screen.getByRole('group', { name: `Line ${n}` });
const choose = async (user: UserEvent, label: RegExp, option: string) => {
  await user.click(screen.getByRole('combobox', { name: label }));
  await user.click(await screen.findByRole('option', { name: option }));
};
const typeInto = async (user: UserEvent, field: HTMLElement, text: string) => {
  await user.clear(field);
  await user.type(field, text);
};
const startForm = async (user: UserEvent) => {
  await screen.findByRole('heading', { level: 1, name: 'Add paycheck' });
  await screen.findByRole('group', { name: 'Line 1' });
  await choose(user, /^Person/, 'Robin');
  await choose(user, /^Employer/, 'Acme Corp');
};

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

describe('Adding a paycheck', () => {
  pinTimeZone('UTC', '2026-11-14T12:00:00Z');

  it('works out the totals from the lines, says when net pay doesn’t match, and sends the amounts pre-signed', async () => {
    const user = userEvent.setup();
    show({ 'POST /paychecks': { status: 201, body: last } });
    await startForm(user);

    // The form starts with a regular-pay line and a federal tax line.
    await typeInto(user, within(lineGroup(1)).getByLabelText(/^Amount/), '2500');
    await typeInto(user, within(lineGroup(1)).getByLabelText(/^Hours/), '80');
    await typeInto(user, within(lineGroup(2)).getByLabelText(/^Amount/), '300');
    // Hours and rate only on an earnings line.
    expect(within(lineGroup(2)).queryByLabelText(/^Hours/)).toBeNull();
    expect(within(lineGroup(2)).queryByLabelText(/^Rate/)).toBeNull();

    await typeInto(user, screen.getByLabelText(/^Gross pay/), '2500');
    await typeInto(user, screen.getByLabelText(/^Net pay/), '2000');
    await user.tab();
    const totals = within(screen.getByRole('region', { name: 'From the lines' }));
    expect(totals.getByText('Net pay doesn’t match')).toBeInTheDocument();
    expect(totals.getByText(/Net pay is \$2,000\.00, but gross pay less the taxes and deductions is \$2,200\.00/)).toBeInTheDocument();
    expect(totals.queryByText('Gross pay doesn’t match')).toBeNull();

    // Saving refuses it, under the field, and sends nothing.
    await user.click(screen.getByRole('button', { name: 'Add paycheck' }));
    expect(await screen.findByText('Gross pay less the taxes and deductions is $2,200.00.')).toBeInTheDocument();
    expect(api.calls('POST /paychecks')).toHaveLength(0);

    await user.click(totals.getByRole('button', { name: 'Use $2,200.00' }));
    expect(await totals.findByText('Gross and net pay agree with the lines.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add paycheck' }));

    await waitFor(() => expect(api.calls('POST /paychecks')).toHaveLength(1));
    expect(api.calls('POST /paychecks')[0]?.body).toEqual({
      person_uuid: robin.uuid,
      employer_uuid: acme.uuid,
      pay_date: '2026-11-14',
      period_start: null,
      period_end: null,
      sequence: 1,
      gross_pay: 2500,
      net_pay: 2200,
      notes: null,
      lines: [
        { type_key: 'regular_pay', description: '', amount: 2500, ytd_amount: null, hours: '80', rate: null },
        { type_key: 'federal_income_tax', description: '', amount: -300, ytd_amount: null, hours: null, rate: null },
      ],
    });
    expect(await screen.findByText('The saved paycheck')).toBeInTheDocument();
  });

  it('files a line by the employer’s rule for its description, and says so', async () => {
    const user = userEvent.setup();
    show();
    await startForm(user);
    await user.click(screen.getByRole('button', { name: 'Add line' }));
    const third = within(lineGroup(3));
    expect(third.getByRole('button', { name: /^Category/ })).toHaveTextContent('Choose a category');
    await user.type(third.getByLabelText(/^Description on the stub/), 'MED  PRETAX');
    await user.tab();
    await waitFor(() => expect(third.getByRole('button', { name: /^Category/ })).toHaveTextContent('Health & benefits › Medical › Anthem PPO'));
    expect(third.getByText('Filed by Acme Corp’s rule.')).toBeInTheDocument();
    expect(api.calls('GET /paycheck-category-rules')[0]?.query.get('employer')).toBe(acme.uuid);

    // A description with no rule yet is flagged, not guessed.
    await user.type(within(lineGroup(1)).getByLabelText(/^Description on the stub/), 'SALARY');
    await user.tab();
    expect(within(lineGroup(1)).getByText(/No rule for this description yet/)).toBeInTheDocument();
    expect(within(lineGroup(1)).getByRole('button', { name: /^Category/ })).toHaveTextContent('Earnings › Regular pay');
  });

  it('copies the person’s last paycheck from the employer: its lines, gross and net, not its year to date', async () => {
    const user = userEvent.setup();
    show({ 'GET /paychecks/latest': last });
    await startForm(user);
    await user.click(screen.getByRole('button', { name: 'Copy last paycheck' }));
    expect(await screen.findByText(/Copied the Oct 30, 2026 paycheck/)).toBeInTheDocument();
    expect(Object.fromEntries(api.calls('GET /paychecks/latest')[0]?.query ?? [])).toEqual({ person: robin.uuid, employer: acme.uuid });

    expect(screen.getAllByRole('group', { name: /^Line \d$/ })).toHaveLength(3);
    expect(within(lineGroup(1)).getByLabelText(/^Amount/)).toHaveValue('2,500.00');
    expect(within(lineGroup(1)).getByLabelText(/^Hours/)).toHaveValue('80');
    expect(within(lineGroup(1)).getByLabelText(/^Year to date/)).toHaveValue('');
    expect(within(lineGroup(2)).getByLabelText(/^Amount/)).toHaveValue('300.00');
    expect(within(lineGroup(3)).getByRole('button', { name: /^Category/ })).toHaveTextContent('Health & benefits › Medical › Anthem PPO');
    expect(screen.getByLabelText(/^Gross pay/)).toHaveValue('2,500.00');
    expect(screen.getByLabelText(/^Net pay/)).toHaveValue('2,119.50');
    expect(within(screen.getByRole('region', { name: 'From the lines' })).getByText('Gross and net pay agree with the lines.')).toBeInTheDocument();
  });

  it('says so when there is no earlier paycheck to copy', async () => {
    const user = userEvent.setup();
    show({ 'GET /paychecks/latest': { status: 404, body: { error: 'Paycheck not found', code: 'PAYCHECK_NOT_FOUND', requestId: 'req-1' } } });
    await startForm(user);
    await user.click(screen.getByRole('button', { name: 'Copy last paycheck' }));
    expect(await screen.findByText('Robin has no earlier paycheck from Acme Corp to copy.')).toBeInTheDocument();
  });
});

describe('Editing a paycheck', () => {
  pinTimeZone('UTC', '2026-11-14T12:00:00Z');

  it('starts from the saved paycheck, as printed, and saves the header and every line', async () => {
    const user = userEvent.setup();
    show({ 'GET /paychecks/:uuid': last, 'PUT /paychecks/:uuid': last }, `/paychecks/${last.uuid}/edit`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit paycheck' })).toBeInTheDocument();
    await screen.findByRole('group', { name: 'Line 3' });
    expect(within(lineGroup(1)).getByLabelText(/^Year to date/)).toHaveValue('47,500.00');
    expect(within(lineGroup(2)).getByLabelText(/^Year to date/)).toHaveValue('5,700.00');
    expect(within(lineGroup(1)).getByLabelText(/^Rate/)).toHaveValue('31.25');

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.calls('PUT /paychecks/:uuid')).toHaveLength(1));
    const body = api.calls('PUT /paychecks/:uuid')[0]?.body as { lines: unknown[]; gross_pay: number; net_pay: number };
    expect(body.gross_pay).toBe(2500);
    expect(body.net_pay).toBe(2119.5);
    expect(body.lines).toEqual([
      { type_key: 'regular_pay', description: 'REGULAR', amount: 2500, ytd_amount: 47500, hours: '80', rate: 31.25 },
      { type_key: 'federal_income_tax', description: 'FED WH', amount: -300, ytd_amount: -5700, hours: null, rate: null },
      { category_uuid: anthem.uuid, description: 'MED PRETAX', amount: -80.5, ytd_amount: null, hours: null, rate: null },
    ]);
    expect(await screen.findByText('The saved paycheck')).toBeInTheDocument();
  });

  it('keeps a reversal line’s negative hours, and refuses a rate below zero', async () => {
    const user = userEvent.setup();
    const reversed = paycheck({
      n: 2,
      person: robin,
      employer: acme,
      lines: [
        line(11, builtin('regular_pay'), 'REGULAR', '2500.00', { hours: '80.00', rate: '31.2500' }),
        line(12, builtin('regular_pay'), 'REG REVERSAL', '-250.00', { hours: '-8.00', rate: '31.2500' }),
        line(13, builtin('federal_income_tax'), 'FED WH', '-270.00'),
      ],
    });
    show({ 'GET /paychecks/:uuid': reversed, 'PUT /paychecks/:uuid': reversed }, `/paychecks/${reversed.uuid}/edit`);
    await screen.findByRole('group', { name: 'Line 3' });
    expect(within(lineGroup(2)).getByLabelText(/^Hours/)).toHaveValue('-8');

    // A rate is never negative, whatever the line's sign: the box refuses one, and so does the save.
    await typeInto(user, within(lineGroup(2)).getByLabelText(/^Rate/), '-31.25');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(within(lineGroup(2)).getByLabelText(/^Rate/)).toHaveAttribute('aria-invalid', 'true'));
    expect(within(lineGroup(2)).getByLabelText(/^Hours/)).not.toHaveAttribute('aria-invalid');
    expect(api.calls('PUT /paychecks/:uuid')).toHaveLength(0);

    await typeInto(user, within(lineGroup(2)).getByLabelText(/^Rate/), '31.25');
    await typeInto(user, within(lineGroup(2)).getByLabelText(/^Hours/), '-7.5');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.calls('PUT /paychecks/:uuid')).toHaveLength(1));
    const body = api.calls('PUT /paychecks/:uuid')[0]?.body as { lines: { description: string; amount: number; hours: string | null }[] };
    expect(body.lines.map(({ description, amount, hours }) => ({ description, amount, hours }))).toEqual([
      { description: 'REGULAR', amount: 2500, hours: '80' },
      { description: 'REG REVERSAL', amount: -250, hours: '-7.5' },
      { description: 'FED WH', amount: -270, hours: null },
    ]);
  });

  it('refuses to save a line whose category isn’t in the list any more, rather than drop it', async () => {
    const user = userEvent.setup();
    // Anthem PPO was merged away since: the tree no longer has the third line's category.
    show({ 'GET /paycheck-categories': tree(), 'GET /paychecks/:uuid': last, 'PUT /paychecks/:uuid': last }, `/paychecks/${last.uuid}/edit`);
    await screen.findByRole('group', { name: 'Line 3' });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await within(lineGroup(3)).findByText(/This line’s category isn’t in the list any more/)).toBeInTheDocument();
    expect(within(lineGroup(1)).queryByText(/isn’t in the list any more/)).toBeNull();
    expect(api.calls('PUT /paychecks/:uuid')).toHaveLength(0);

    // Filed under a category the tree has, it saves with every line.
    await user.click(within(lineGroup(3)).getByRole('button', { name: /^Category/ }));
    await user.type(screen.getByRole('combobox', { name: 'Search paycheck categories' }), 'medical');
    await user.click(await screen.findByRole('option', { name: 'Health & benefits › Medical' }));
    await waitFor(() => expect(within(lineGroup(3)).queryByText(/isn’t in the list any more/)).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.calls('PUT /paychecks/:uuid')).toHaveLength(1));
    const body = api.calls('PUT /paychecks/:uuid')[0]?.body as { lines: unknown[] };
    expect(body.lines).toHaveLength(3);
    expect(body.lines[2]).toEqual({ type_key: 'medical', description: 'MED PRETAX', amount: -80.5, ytd_amount: null, hours: null, rate: null });
  });
});
