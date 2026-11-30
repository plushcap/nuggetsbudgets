import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Route, Routes } from 'react-router-dom';
import toast from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRoute } from '../../test/apiServer';
import { pinTimeZone } from '../../test/timeZone';
import { category, categoryAt, defaultTree, employer, group, groupOf, lineItem, paycheck, person, rule, withCategories, type TreeWire } from '../../test/paycheckFixtures';
import { closedPayYearOf, openPayYearRoute, payYearClosedAnswer } from '../../test/payYearFixtures';
import AddPaycheckPage from '../AddPaycheckPage';
import EditPaycheckPage from '../EditPaycheckPage';

/**
 * The add and edit paycheck form: the ledger's categories under their groups, the totals worked
 * out from the line items by their groups' effects against gross and net pay, amounts taken as
 * printed and sent pre-signed, hours and rate only where the group adds to gross pay, an
 * employer's rule filing a line item by its description, and "Copy last paycheck".
 */

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() }, toast: { success: vi.fn(), error: vi.fn() } }));
Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const robin = person(1, 'Robin');
const acme = employer(1, 'Acme Corp');
const base = defaultTree();
// A category of the ledger's own, beside the defaults.
const anthem = category(1, groupOf(base, 'Health & benefits'), 'Anthem PPO', { counts_as: 'health_premium', tax_treatment: 'pre_tax' });
const categories = withCategories(base, anthem);
const regular = categoryAt('Earnings › Regular pay');
const federal = categoryAt('Taxes › Federal income tax');

const last = paycheck({
  n: 1,
  person: robin,
  employer: acme,
  pay_date: '2026-10-30',
  line_items: [
    lineItem(1, regular, 'REGULAR', '2500.00', { hours: '80.00', rate: '31.2500', ytd_amount: '47500.00' }),
    lineItem(2, federal, 'FED WH', '-300.00', { ytd_amount: '-5700.00' }),
    lineItem(3, anthem, 'MED PRETAX', '-80.50'),
  ],
});

let api: ReturnType<typeof mockApi>;
const routes = (extra: Record<string, ApiRoute> = {}) => ({
  'GET /settings/general': [],
  'GET /household-people': { people: [robin] },
  'GET /employers': { employers: [acme] },
  'GET /paycheck-categories': categories,
  'GET /paycheck-category-rules': { rules: [rule(1, acme, 'fed wh', federal), rule(2, acme, 'med pretax', anthem)] },
  'GET /pay-years/:personUuid/:year': openPayYearRoute(robin),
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

const lineGroup = (n: number) => screen.getByRole('group', { name: `Line item ${n}` });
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
  await screen.findByRole('group', { name: 'Line item 1' });
  await choose(user, /^Person/, 'Robin');
  await choose(user, /^Employer/, 'Acme Corp');
};

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

describe('Adding a paycheck', () => {
  pinTimeZone('UTC', '2026-11-14T12:00:00Z');

  it('works out the totals from the line items, says when net pay doesn’t match, and sends the amounts pre-signed', async () => {
    const user = userEvent.setup();
    show({ 'POST /paychecks': { status: 201, body: last } });
    await startForm(user);

    // The form starts with a line item under the ledger's regular pay, and one under its income tax.
    expect(within(lineGroup(1)).getByRole('button', { name: /^Category/ })).toHaveTextContent('Earnings › Regular pay');
    expect(within(lineGroup(2)).getByRole('button', { name: /^Category/ })).toHaveTextContent('Taxes › Federal income tax');
    await typeInto(user, within(lineGroup(1)).getByLabelText(/^Amount/), '2500');
    await typeInto(user, within(lineGroup(1)).getByLabelText(/^Hours/), '80');
    await typeInto(user, within(lineGroup(2)).getByLabelText(/^Amount/), '300');
    // Hours and rate only where the group adds to gross pay.
    expect(within(lineGroup(2)).queryByLabelText(/^Hours/)).toBeNull();
    expect(within(lineGroup(2)).queryByLabelText(/^Rate/)).toBeNull();

    await typeInto(user, screen.getByLabelText(/^Gross pay/), '2500');
    await typeInto(user, screen.getByLabelText(/^Net pay/), '2000');
    await user.tab();
    const totals = within(screen.getByRole('region', { name: 'From the line items' }));
    expect(totals.getByText('Less: Taxes').closest('.kv-row')).toHaveTextContent('$300.00');
    expect(totals.getByText('Net pay doesn’t match')).toBeInTheDocument();
    expect(totals.getByText(/Net pay is \$2,000\.00, but gross pay less what comes off it is \$2,200\.00/)).toBeInTheDocument();
    expect(totals.queryByText('Gross pay doesn’t match')).toBeNull();

    // Saving refuses it, under the field, and sends nothing.
    await user.click(screen.getByRole('button', { name: 'Add paycheck' }));
    expect(await screen.findByText('Gross pay less what comes off it is $2,200.00.')).toBeInTheDocument();
    expect(api.calls('POST /paychecks')).toHaveLength(0);

    await user.click(totals.getByRole('button', { name: 'Use $2,200.00' }));
    expect(await totals.findByText('Gross and net pay agree with the line items.')).toBeInTheDocument();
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
      line_items: [
        { category_uuid: regular.uuid, description: '', amount: 2500, ytd_amount: null, hours: '80', rate: null },
        { category_uuid: federal.uuid, description: '', amount: -300, ytd_amount: null, hours: null, rate: null },
      ],
    });
    expect(await screen.findByText('The saved paycheck')).toBeInTheDocument();
  });

  it('lists the categories under their groups’ headings, and takes hours only where the group adds to gross pay', async () => {
    const user = userEvent.setup();
    // A group of the ledger's own that adds to gross pay, and one paid on top.
    const tips = group(7, 'Tips', 'adds_to_gross');
    const cashTips = category(2, tips, 'Cash tips');
    const ownTree: TreeWire = withCategories({ groups: [...categories.groups, tips] }, cashTips);
    show({ 'GET /paycheck-categories': ownTree });
    await startForm(user);

    await user.click(within(lineGroup(1)).getByRole('button', { name: /^Category/ }));
    const list = screen.getByRole('listbox', { name: 'Paycheck categories' });
    const headings = within(list)
      .getAllByRole('group')
      .map((g) => document.getElementById(g.getAttribute('aria-labelledby') ?? '')?.textContent);
    expect(headings).toEqual([...base.groups.map((g) => g.name), 'Tips']);
    expect(within(within(list).getByRole('group', { name: 'Taxes' })).getAllByRole('option').map((o) => o.textContent)).toEqual(
      groupOf(base, 'Taxes').categories.map((c) => c.name),
    );
    // Typing matches a group's name too.
    await user.type(screen.getByRole('combobox', { name: 'Search paycheck categories' }), 'employer-paid');
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(groupOf(base, 'Employer-paid').categories.map((c) => c.name));
    await user.click(within(list).getByRole('option', { name: '401(k) match' }));
    expect(within(lineGroup(1)).getByRole('button', { name: /^Category/ })).toHaveTextContent('Employer-paid › 401(k) match');
    expect(within(lineGroup(1)).queryByLabelText(/^Hours/)).toBeNull();
    expect(within(lineGroup(1)).getByText('Line item 1 · Employer-paid')).toBeInTheDocument();

    // A group of its own that adds to gross pay takes hours like Earnings does.
    await user.click(within(lineGroup(1)).getByRole('button', { name: /^Category/ }));
    await user.click(await screen.findByRole('option', { name: 'Cash tips' }));
    expect(within(lineGroup(1)).getByLabelText(/^Hours/)).toBeInTheDocument();

    // What is paid on top shows apart from gross and net pay.
    await user.click(within(lineGroup(2)).getByRole('button', { name: /^Category/ }));
    await user.click(await screen.findByRole('option', { name: 'Employer HSA' }));
    await typeInto(user, within(lineGroup(2)).getByLabelText(/^Amount/), '50');
    const totals = within(screen.getByRole('region', { name: 'From the line items' }));
    expect(totals.getByText('Employer-paid (not in gross or net pay)').closest('.kv-row')).toHaveTextContent('$50.00');
    expect(totals.getByText('Net pay').closest('.kv-row')).toHaveTextContent('$0.00');
  });

  it('starts with one empty line item where the ledger has no regular pay or income tax category', async () => {
    const user = userEvent.setup();
    const bare = withCategories({ groups: [group(1, 'Pay', 'adds_to_gross')] }, category(5, group(1, 'Pay', 'adds_to_gross'), 'Salary'));
    show({ 'GET /paycheck-categories': bare });
    await startForm(user);
    expect(screen.getAllByRole('group', { name: /^Line item \d$/ })).toHaveLength(1);
    expect(within(lineGroup(1)).getByRole('button', { name: /^Category/ })).toHaveTextContent('Choose a category');
  });

  it('files a line item by the employer’s rule for its description, and says so', async () => {
    const user = userEvent.setup();
    show();
    await startForm(user);
    await user.click(screen.getByRole('button', { name: 'Add line item' }));
    const third = within(lineGroup(3));
    expect(third.getByRole('button', { name: /^Category/ })).toHaveTextContent('Choose a category');
    await user.type(third.getByLabelText(/^Description on the stub/), 'MED  PRETAX');
    await user.tab();
    await waitFor(() => expect(third.getByRole('button', { name: /^Category/ })).toHaveTextContent('Health & benefits › Anthem PPO'));
    expect(third.getByText('Filed by Acme Corp’s rule.')).toBeInTheDocument();
    expect(api.calls('GET /paycheck-category-rules')[0]?.query.get('employer')).toBe(acme.uuid);

    // A description with no rule yet is flagged, not guessed.
    await user.type(within(lineGroup(1)).getByLabelText(/^Description on the stub/), 'SALARY');
    await user.tab();
    expect(within(lineGroup(1)).getByText(/No rule for this description yet/)).toBeInTheDocument();
    expect(within(lineGroup(1)).getByRole('button', { name: /^Category/ })).toHaveTextContent('Earnings › Regular pay');
  });

  it('copies the person’s last paycheck from the employer: its line items, gross and net, not its year to date', async () => {
    const user = userEvent.setup();
    show({ 'GET /paychecks/latest': last });
    await startForm(user);
    await user.click(screen.getByRole('button', { name: 'Copy last paycheck' }));
    expect(await screen.findByText(/Copied the Oct 30, 2026 paycheck/)).toBeInTheDocument();
    expect(Object.fromEntries(api.calls('GET /paychecks/latest')[0]?.query ?? [])).toEqual({ person: robin.uuid, employer: acme.uuid });

    expect(screen.getAllByRole('group', { name: /^Line item \d$/ })).toHaveLength(3);
    expect(within(lineGroup(1)).getByLabelText(/^Amount/)).toHaveValue('2,500.00');
    expect(within(lineGroup(1)).getByLabelText(/^Hours/)).toHaveValue('80');
    expect(within(lineGroup(1)).getByLabelText(/^Year to date/)).toHaveValue('');
    expect(within(lineGroup(2)).getByLabelText(/^Amount/)).toHaveValue('300.00');
    expect(within(lineGroup(3)).getByRole('button', { name: /^Category/ })).toHaveTextContent('Health & benefits › Anthem PPO');
    expect(screen.getByLabelText(/^Gross pay/)).toHaveValue('2,500.00');
    expect(screen.getByLabelText(/^Net pay/)).toHaveValue('2,119.50');
    expect(within(screen.getByRole('region', { name: 'From the line items' })).getByText('Gross and net pay agree with the line items.')).toBeInTheDocument();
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

  it('starts from the saved paycheck, as printed, and saves the header and every line item', async () => {
    const user = userEvent.setup();
    show({ 'GET /paychecks/:uuid': last, 'PUT /paychecks/:uuid': last }, `/paychecks/${last.uuid}/edit`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit paycheck' })).toBeInTheDocument();
    await screen.findByRole('group', { name: 'Line item 3' });
    expect(within(lineGroup(1)).getByLabelText(/^Year to date/)).toHaveValue('47,500.00');
    expect(within(lineGroup(2)).getByLabelText(/^Year to date/)).toHaveValue('5,700.00');
    expect(within(lineGroup(1)).getByLabelText(/^Rate/)).toHaveValue('31.25');

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.calls('PUT /paychecks/:uuid')).toHaveLength(1));
    const body = api.calls('PUT /paychecks/:uuid')[0]?.body as { line_items: unknown[]; gross_pay: number; net_pay: number };
    expect(body.gross_pay).toBe(2500);
    expect(body.net_pay).toBe(2119.5);
    expect(body.line_items).toEqual([
      { category_uuid: regular.uuid, description: 'REGULAR', amount: 2500, ytd_amount: 47500, hours: '80', rate: 31.25 },
      { category_uuid: federal.uuid, description: 'FED WH', amount: -300, ytd_amount: -5700, hours: null, rate: null },
      { category_uuid: anthem.uuid, description: 'MED PRETAX', amount: -80.5, ytd_amount: null, hours: null, rate: null },
    ]);
    expect(await screen.findByText('The saved paycheck')).toBeInTheDocument();
  });

  it('keeps a reversal line item’s negative hours, and refuses a rate below zero', async () => {
    const user = userEvent.setup();
    const reversed = paycheck({
      n: 2,
      person: robin,
      employer: acme,
      line_items: [
        lineItem(11, regular, 'REGULAR', '2500.00', { hours: '80.00', rate: '31.2500' }),
        lineItem(12, regular, 'REG REVERSAL', '-250.00', { hours: '-8.00', rate: '31.2500' }),
        lineItem(13, federal, 'FED WH', '-270.00'),
      ],
    });
    show({ 'GET /paychecks/:uuid': reversed, 'PUT /paychecks/:uuid': reversed }, `/paychecks/${reversed.uuid}/edit`);
    await screen.findByRole('group', { name: 'Line item 3' });
    expect(within(lineGroup(2)).getByLabelText(/^Hours/)).toHaveValue('-8');

    // A rate is never negative, whatever the line item's sign: the box refuses one, and so does the save.
    await typeInto(user, within(lineGroup(2)).getByLabelText(/^Rate/), '-31.25');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(within(lineGroup(2)).getByLabelText(/^Rate/)).toHaveAttribute('aria-invalid', 'true'));
    expect(within(lineGroup(2)).getByLabelText(/^Hours/)).not.toHaveAttribute('aria-invalid');
    expect(api.calls('PUT /paychecks/:uuid')).toHaveLength(0);

    await typeInto(user, within(lineGroup(2)).getByLabelText(/^Rate/), '31.25');
    await typeInto(user, within(lineGroup(2)).getByLabelText(/^Hours/), '-7.5');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.calls('PUT /paychecks/:uuid')).toHaveLength(1));
    const body = api.calls('PUT /paychecks/:uuid')[0]?.body as { line_items: { description: string; amount: number; hours: string | null }[] };
    expect(body.line_items.map(({ description, amount, hours }) => ({ description, amount, hours }))).toEqual([
      { description: 'REGULAR', amount: 2500, hours: '80' },
      { description: 'REG REVERSAL', amount: -250, hours: '-7.5' },
      { description: 'FED WH', amount: -270, hours: null },
    ]);
  });

  it('refuses to save a line item whose category isn’t in the list any more, rather than drop it', async () => {
    const user = userEvent.setup();
    // Anthem PPO was merged away since: the tree no longer has the third line item's category.
    show({ 'GET /paycheck-categories': defaultTree(), 'GET /paychecks/:uuid': last, 'PUT /paychecks/:uuid': last }, `/paychecks/${last.uuid}/edit`);
    await screen.findByRole('group', { name: 'Line item 3' });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await within(lineGroup(3)).findByText(/This line item’s category isn’t in the list any more/)).toBeInTheDocument();
    expect(within(lineGroup(1)).queryByText(/isn’t in the list any more/)).toBeNull();
    expect(api.calls('PUT /paychecks/:uuid')).toHaveLength(0);

    // Filed under a category the tree has, it saves with every line.
    await user.click(within(lineGroup(3)).getByRole('button', { name: /^Category/ }));
    await user.type(screen.getByRole('combobox', { name: 'Search paycheck categories' }), 'medical');
    await user.click(await screen.findByRole('option', { name: 'Medical' }));
    await waitFor(() => expect(within(lineGroup(3)).queryByText(/isn’t in the list any more/)).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.calls('PUT /paychecks/:uuid')).toHaveLength(1));
    const body = api.calls('PUT /paychecks/:uuid')[0]?.body as { line_items: unknown[] };
    expect(body.line_items).toHaveLength(3);
    expect(body.line_items[2]).toEqual({ category_uuid: categoryAt('Health & benefits › Medical').uuid, description: 'MED PRETAX', amount: -80.5, ytd_amount: null, hours: null, rate: null });
  });

  it('says where a reference the server refused points, in words, and never the API’s field', async () => {
    const user = userEvent.setup();
    const refusal = (field: string, what: string) => ({
      status: 400,
      body: { error: `${field} does not name a ${what} in this tenant.`, message: `${field} does not name a ${what} in this tenant.`, code: 'INVALID_REFERENCE', requestId: 'req-400', field },
    });
    let reply = refusal('line_items[2].category_uuid', 'paycheck category');
    show({ 'GET /paychecks/:uuid': last, 'PUT /paychecks/:uuid': () => reply }, `/paychecks/${last.uuid}/edit`);
    await screen.findByRole('group', { name: 'Line item 3' });
    const treeLoads = api.calls('GET /paycheck-categories').length;
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await within(lineGroup(3)).findByText(/This line item’s category isn’t in the list any more/)).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET /paycheck-categories').length).toBeGreaterThan(treeLoads));
    expect(toast.error).toHaveBeenLastCalledWith('Something this paycheck names isn’t there any more. Check the fields marked, and save again.');

    reply = refusal('person_uuid', 'household person');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('This person isn’t in the household any more: choose another.')).toBeInTheDocument();

    // A refusal naming no field of the form's (the database's check of the whole list) marks nothing, and says so.
    reply = { status: 400, body: { error: 'That is a group: choose one of its categories.', message: 'That is a group: choose one of its categories.', code: 'GROUP_NOT_CATEGORY', requestId: 'req-401', field: 'line_items' } };
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenLastCalledWith('A category this paycheck uses changed since the form loaded. Check the line items, and save again.'),
    );
    for (const call of vi.mocked(toast.error).mock.calls) expect(String(call[0])).not.toMatch(/_uuid|line_items/);
    expect(document.body.textContent).not.toMatch(/_uuid|line_items\[/);
  });
  it('says its pay year is closed, with a link to the year, and can’t be saved', async () => {
    show({ 'GET /paychecks/:uuid': last, 'GET /pay-years/:personUuid/:year': closedPayYearOf(robin, 2026) }, `/paychecks/${last.uuid}/edit`);
    const notice = (await screen.findByText('2026 is closed')).closest('.rt-CalloutRoot') as HTMLElement;
    expect(notice).toHaveTextContent('2026 is closed for Robin: its paychecks and W-2s can’t be changed. A ledger admin can reopen it from Pay years.');
    expect(within(notice).getByRole('link', { name: 'Open the 2026 pay year' })).toHaveAttribute('href', `/paychecks/pay-years/${robin.uuid}/2026`);
    await screen.findByRole('group', { name: 'Line item 3' });
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('says so, with the server’s words and a link to the year it names, when a save is refused because a pay year is closed', async () => {
    const user = userEvent.setup();
    vi.mocked(toast.error).mockClear();
    // Moved into 2025, which is closed: the refusal names that year, not the paycheck's own.
    show({ 'GET /paychecks/:uuid': last, 'PUT /paychecks/:uuid': payYearClosedAnswer(robin, 2025) }, `/paychecks/${last.uuid}/edit`);
    await screen.findByRole('group', { name: 'Line item 3' });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    const refusal = (await screen.findByText('The 2025 pay year is closed')).closest('.rt-CalloutRoot') as HTMLElement;
    expect(refusal).toHaveTextContent('This person’s 2025 pay year is closed, so its paychecks and W-2s can’t be changed. A ledger admin can reopen it from Pay years.');
    expect(within(refusal).getByRole('link', { name: 'Open the 2025 pay year' })).toHaveAttribute('href', `/paychecks/pay-years/${robin.uuid}/2025`);
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.queryByText('The saved paycheck')).toBeNull();
  });
});
