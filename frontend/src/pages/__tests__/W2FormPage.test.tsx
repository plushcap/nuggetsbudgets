import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRoute } from '../../test/apiServer';
import { pinTimeZone } from '../../test/timeZone';
import { uuidFor } from '../../test/fixtures';
import { employer, person } from '../../test/paycheckFixtures';
import { box12, box14, stateLine, w2 } from '../../test/w2Fixtures';
import { closedPayYearOf, openPayYearRoute, payYearClosedAnswer } from '../../test/payYearFixtures';
import AddW2Page from '../AddW2Page';
import EditW2Page from '../EditW2Page';
import { w2FormSchema } from '../../components/w2s/W2Form';
import { createDefaultW2Form } from '../../types/forms';

/**
 * The add and edit W-2 form, laid out as the W-2 reads: the boxes as printed (a blank box 0), box
 * 12's codes by what they report, box 13's checkboxes, box 14's and boxes 15-20's lines, box b
 * from the employer's EIN; a W-2 already recorded says so and links to it; a person or employer
 * gone is said under its field.
 */

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() }, toast: { success: vi.fn(), error: vi.fn() } }));
Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const robin = person(1, 'Robin');
const acme = employer(1, 'Acme Corp', { ein: '12-3456789' });
const globex = employer(2, 'Globex');

const saved = w2({ n: 1, person: robin, employer: acme });

let api: ReturnType<typeof mockApi>;
const show = (extra: Record<string, ApiRoute> = {}, route = '/paychecks/w2s/new') => {
  api = mockApi({
    'GET /settings/general': [],
    'GET /household-people': { people: [robin] },
    'GET /employers': { employers: [acme, globex] },
    'GET /pay-years/:personUuid/:year': openPayYearRoute(robin),
    ...extra,
  });
  return renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/paychecks/w2s/new" element={<AddW2Page />} />
        <Route path="/paychecks/w2s/:uuid/edit" element={<EditW2Page />} />
        <Route path="/paychecks/w2s/:uuid" element={<p>The saved W-2</p>} />
      </Routes>
    </Theme>,
    { route },
  );
};

const choose = async (user: UserEvent, combobox: HTMLElement, option: string) => {
  await user.click(combobox);
  await user.click(await screen.findByRole('option', { name: option }));
};
const typeInto = async (user: UserEvent, field: HTMLElement, text: string) => {
  await user.clear(field);
  await user.type(field, text);
};
const lineGroup = (name: string) => within(screen.getByRole('group', { name }));
/** The form, once the people and employers it offers have loaded. */
const formReady = async (heading = 'Add W-2') => {
  await screen.findByRole('heading', { level: 1, name: heading });
  await screen.findByRole('form', { name: heading });
};
const startForm = async (user: UserEvent) => {
  await formReady();
  await choose(user, screen.getByRole('combobox', { name: /^Person/ }), 'Robin');
  await choose(user, screen.getByRole('combobox', { name: /^Employer/ }), 'Acme Corp');
};

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

describe('Adding a W-2', () => {
  pinTimeZone('UTC', '2026-02-14T12:00:00Z');

  it('sends every box as printed, its lines by box, box 13’s checkboxes and box b', async () => {
    const user = userEvent.setup();
    show({ 'POST /w2s': { status: 201, body: saved } });
    await formReady();
    expect(screen.getByText('Enter the boxes as printed. Never enter the Social Security number (box a).')).toBeInTheDocument();
    // Last year's, by default: a W-2 comes in January.
    expect(screen.getByLabelText(/^Tax year/)).toHaveValue('2025');
    await startForm(user);
    // Box b from the employer's EIN.
    expect(screen.getByLabelText(/^b · Employer identification number/)).toHaveValue('12-3456789');

    // Boxes 1-6, each by its number and the IRS's name.
    await typeInto(user, screen.getByLabelText(/^1 · Wages, tips, other compensation/), '84,000');
    await typeInto(user, screen.getByLabelText(/^2 · Federal income tax withheld/), '9800');
    await typeInto(user, screen.getByLabelText(/^3 · Social security wages/), '90000');
    await typeInto(user, screen.getByLabelText(/^4 · Social security tax withheld/), '5580');
    await typeInto(user, screen.getByLabelText(/^5 · Medicare wages and tips/), '90000');
    await typeInto(user, screen.getByLabelText(/^6 · Medicare tax withheld/), '1305');
    // The other boxes are folded away until wanted.
    await user.click(screen.getByRole('button', { name: 'Other boxes' }));
    await typeInto(user, screen.getByLabelText(/^10 · Dependent care benefits/), '2500');

    // Box 12: a code by what it reports, and its amount.
    await user.click(screen.getByRole('button', { name: 'Add a box 12 code' }));
    await choose(user, lineGroup('Box 12 line 1').getByRole('combobox', { name: /^Code/ }), 'D: Elective deferrals to a 401(k) plan');
    expect(lineGroup('Box 12 line 1').getByRole('combobox', { name: /^Code/ })).toHaveTextContent('D: Elective deferrals to a 401(k) plan');
    await typeInto(user, lineGroup('Box 12 line 1').getByLabelText(/^Amount/), '6000');
    await user.click(screen.getByRole('button', { name: 'Add a box 12 code' }));
    await choose(user, lineGroup('Box 12 line 2').getByRole('combobox', { name: /^Code/ }), 'DD: Cost of employer-sponsored health coverage');
    await typeInto(user, lineGroup('Box 12 line 2').getByLabelText(/^Amount/), '14200.50');

    // Box 13.
    await user.click(screen.getByRole('checkbox', { name: 'Retirement plan' }));

    // Box 14: the employer's label and its amount.
    await user.click(screen.getByRole('button', { name: 'Add a box 14 line' }));
    await user.type(lineGroup('Box 14 line 1').getByLabelText(/^Label/), 'CASDI');
    await typeInto(user, lineGroup('Box 14 line 1').getByLabelText(/^Amount/), '1008');

    // Boxes 15-20: a state line and a locality's line.
    await user.click(screen.getByRole('button', { name: 'Add a state or local line' }));
    await user.type(lineGroup('State and local line 1').getByLabelText(/^15 · State$/), 'ca');
    await user.type(lineGroup('State and local line 1').getByLabelText(/^15 · Employer’s state ID number/), '123-4567-8');
    await typeInto(user, lineGroup('State and local line 1').getByLabelText(/^16 · State wages/), '84000');
    await typeInto(user, lineGroup('State and local line 1').getByLabelText(/^17 · State income tax/), '4100');
    await user.click(screen.getByRole('button', { name: 'Add a state or local line' }));
    await typeInto(user, lineGroup('State and local line 2').getByLabelText(/^18 · Local wages/), '84000');
    await typeInto(user, lineGroup('State and local line 2').getByLabelText(/^19 · Local income tax/), '210.25');
    await user.type(lineGroup('State and local line 2').getByLabelText(/^20 · Locality name/), 'SF');

    await user.type(screen.getByLabelText(/^Notes/), 'Second job’s W-2 is separate.');
    await user.click(screen.getByRole('button', { name: 'Add W-2' }));

    await waitFor(() => expect(api.calls('POST /w2s')).toHaveLength(1));
    expect(api.calls('POST /w2s')[0]?.body).toEqual({
      person_uuid: robin.uuid,
      employer_uuid: acme.uuid,
      tax_year: 2025,
      sequence: 1,
      employer_ein: '12-3456789',
      corrected: false,
      wages: 84000,
      federal_income_tax: 9800,
      social_security_wages: 90000,
      social_security_tax: 5580,
      medicare_wages: 90000,
      medicare_tax: 1305,
      social_security_tips: 0,
      allocated_tips: 0,
      dependent_care_benefits: 2500,
      nonqualified_plans: 0,
      statutory_employee: false,
      retirement_plan: true,
      third_party_sick_pay: false,
      notes: 'Second job’s W-2 is separate.',
      lines: [
        { box: 'box_12', code: 'D', amount: 6000 },
        { box: 'box_12', code: 'DD', amount: 14200.5 },
        { box: 'box_14', label: 'CASDI', amount: 1008 },
        {
          box: 'state_local',
          state: 'CA',
          employer_state_id: '123-4567-8',
          state_wages: 84000,
          state_income_tax: 4100,
          local_wages: null,
          local_income_tax: null,
          locality: null,
        },
        {
          box: 'state_local',
          state: null,
          employer_state_id: null,
          state_wages: null,
          state_income_tax: null,
          local_wages: 84000,
          local_income_tax: 210.25,
          locality: 'SF',
        },
      ],
    });
    expect(await screen.findByText('The saved W-2')).toBeInTheDocument();
  });

  it('says under each field what is missing, and sends nothing', async () => {
    const user = userEvent.setup();
    show();
    await formReady();
    await typeInto(user, screen.getByLabelText(/^Tax year/), '25');
    await user.type(screen.getByLabelText(/^b · Employer identification number/), '12-345');
    await user.click(screen.getByRole('button', { name: 'Add a box 12 code' }));
    await user.click(screen.getByRole('button', { name: 'Add a state or local line' }));
    await user.click(screen.getByRole('button', { name: 'Add W-2' }));

    expect(await screen.findByText('Choose whose W-2 it is.')).toBeInTheDocument();
    expect(screen.getByText('Choose the employer.')).toBeInTheDocument();
    expect(screen.getByText('Enter the tax year, such as 2025.')).toBeInTheDocument();
    expect(screen.getByText('An EIN is 9 digits, as printed: 12-3456789.')).toBeInTheDocument();
    expect(lineGroup('Box 12 line 1').getByText('Choose the box 12 code.')).toBeInTheDocument();
    expect(lineGroup('Box 12 line 1').getByText('Enter the amount as printed, like 1,234.56.')).toBeInTheDocument();
    expect(lineGroup('State and local line 1').getByText('Name the state (box 15), the locality (box 20), or both.')).toBeInTheDocument();
    expect(api.calls('POST /w2s')).toHaveLength(0);

    // A line removed is gone from the form.
    await user.click(screen.getByRole('button', { name: 'Remove box 12 line 1' }));
    expect(screen.queryByRole('group', { name: 'Box 12 line 1' })).toBeNull();
  });

  it('says a W-2 from that employer for that person and year is recorded already, and links to it', async () => {
    const user = userEvent.setup();
    const existing = uuidFor(101, 9);
    show({
      'POST /w2s': {
        status: 409,
        body: {
          error: 'This person already has a W-2 from this employer for that tax year with that sequence.',
          code: 'W2_ALREADY_RECORDED',
          message: 'This person already has a W-2 from this employer for that tax year with that sequence.',
          uuid: existing,
          requestId: 'req-409',
        },
      },
    });
    await startForm(user);
    await typeInto(user, screen.getByLabelText(/^1 · Wages/), '84000');
    await user.click(screen.getByRole('button', { name: 'Add W-2' }));

    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('This W-2 is already recorded');
    expect(notice).toHaveTextContent('A W-2 from this employer for this person and tax year is already recorded.');
    expect(within(notice).getByRole('link', { name: 'Open that W-2' })).toHaveAttribute('href', `/paychecks/w2s/${existing}`);
    // The W-2's number shows, to make this one a second W-2 from the employer for the year.
    expect(screen.getByLabelText(/^W-2 number/)).toHaveValue('1');
    expect(screen.getByText('Or, for a second W-2 from this employer for the year, make this one 2.')).toBeInTheDocument();

    await typeInto(user, screen.getByLabelText(/^W-2 number/), '2');
    await user.click(screen.getByRole('button', { name: 'Add W-2' }));
    await waitFor(() => expect(api.calls('POST /w2s')).toHaveLength(2));
    expect(api.calls('POST /w2s')[1]?.body).toMatchObject({ sequence: 2 });
  });

  it('says under the employer when it isn’t there any more', async () => {
    const user = userEvent.setup();
    show({
      'POST /w2s': {
        status: 400,
        body: { error: 'employer_uuid does not name an employer in this tenant.', code: 'INVALID_REFERENCE', field: 'employer_uuid', requestId: 'req-400' },
      },
    });
    await startForm(user);
    await user.click(screen.getByRole('button', { name: 'Add W-2' }));
    expect(await screen.findByText('This employer isn’t there any more: choose another.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /^Employer/ })).toHaveAttribute('aria-invalid', 'true');
  });

  it('says under the person when they aren’t in the household any more', async () => {
    const user = userEvent.setup();
    show({
      'POST /w2s': {
        status: 400,
        body: { error: 'person_uuid does not name a household person in this tenant.', code: 'INVALID_REFERENCE', field: 'person_uuid', requestId: 'req-400' },
      },
    });
    await startForm(user);
    await user.click(screen.getByRole('button', { name: 'Add W-2' }));
    expect(await screen.findByText('This person isn’t in the household any more: choose another.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /^Person/ })).toHaveAttribute('aria-invalid', 'true');
  });

  it('puts an amount the server refuses under its line, counting the lines box by box as they are sent', async () => {
    const user = userEvent.setup();
    const reason = 'lines[3].amount must be at most 9,999,999,999.99';
    show({ 'POST /w2s': { status: 400, body: { error: reason, message: reason, code: 'INVALID_AMOUNT', field: 'lines[3].amount', requestId: 'req-400' } } });
    await startForm(user);
    for (const [n, code] of [
      [1, 'A: Uncollected Social Security or RRTA tax on tips'],
      [2, 'B: Uncollected Medicare tax on tips'],
    ] as const) {
      await user.click(screen.getByRole('button', { name: 'Add a box 12 code' }));
      await choose(user, lineGroup(`Box 12 line ${n}`).getByRole('combobox', { name: /^Code/ }), code);
      await typeInto(user, lineGroup(`Box 12 line ${n}`).getByLabelText(/^Amount/), '10');
    }
    for (const n of [1, 2]) {
      await user.click(screen.getByRole('button', { name: 'Add a box 14 line' }));
      await user.type(lineGroup(`Box 14 line ${n}`).getByLabelText(/^Label/), `LINE ${n}`);
      await typeInto(user, lineGroup(`Box 14 line ${n}`).getByLabelText(/^Amount/), '10');
    }
    await user.click(screen.getByRole('button', { name: 'Add W-2' }));
    // The body's fourth line is the second of box 14.
    expect(await lineGroup('Box 14 line 2').findByText(reason)).toBeInTheDocument();
    expect(lineGroup('Box 14 line 1').queryByText(reason)).toBeNull();
  });

  it('starts with the person the address names, and takes the EIN only into a blank box b', async () => {
    const user = userEvent.setup();
    show({}, `/paychecks/w2s/new?person=${robin.uuid}`);
    await formReady();
    expect(screen.getByRole('combobox', { name: /^Person/ })).toHaveTextContent('Robin');
    await user.type(screen.getByLabelText(/^b · Employer identification number/), '98-7654321');
    await choose(user, screen.getByRole('combobox', { name: /^Employer/ }), 'Acme Corp');
    expect(screen.getByLabelText(/^b · Employer identification number/)).toHaveValue('98-7654321');
  });

  it('starts with the year and the employer the address names, as a pay year’s missing W-2 links, with the employer’s EIN in box b', async () => {
    show({}, `/paychecks/w2s/new?person=${robin.uuid}&year=2023&employer=${acme.uuid}`);
    await formReady();
    expect(screen.getByRole('combobox', { name: /^Person/ })).toHaveTextContent('Robin');
    expect(screen.getByLabelText(/^Tax year/)).toHaveValue('2023');
    expect(screen.getByRole('combobox', { name: /^Employer/ })).toHaveTextContent('Acme Corp');
    expect(screen.getByLabelText(/^b · Employer identification number/)).toHaveValue('12-3456789');
  });

  it.each([
    ['a year no W-2 can be for, and an employer not of the ledger', `year=1969&employer=${uuidFor(51, 99)}`],
    ['a year that isn’t one, and an employer that isn’t a uuid', 'year=20x5&employer=acme'],
  ])('leaves out %s', async (_what, query) => {
    show({}, `/paychecks/w2s/new?${query}`);
    await formReady();
    // Last year's, and no employer chosen.
    expect(screen.getByLabelText(/^Tax year/)).toHaveValue('2025');
    expect(screen.getByRole('combobox', { name: /^Employer/ })).toHaveTextContent('Choose an employer');
    expect(screen.getByLabelText(/^b · Employer identification number/)).toHaveValue('');
  });
});

describe('Editing a W-2', () => {
  pinTimeZone('UTC', '2026-02-14T12:00:00Z');

  const record = w2({
    n: 2,
    person: robin,
    employer: acme,
    sequence: 2,
    corrected: false,
    social_security_tips: '0.00',
    allocated_tips: '120.00',
    lines: [stateLine(3, { local_wages: '84000.00', local_income_tax: '210.25', locality: 'SF' }), box12(1, 'W', '1500.00'), box14(2, 'UNION DUES', '480.00')],
    notes: 'Mailed late.',
  });

  it('starts from the W-2, every box and line, and replaces them all as a W-2c', async () => {
    const user = userEvent.setup();
    show({ 'GET /w2s/:uuid': record, 'PUT /w2s/:uuid': { ...record, corrected: true } }, `/paychecks/w2s/${record.uuid}/edit`);
    await formReady('Edit W-2');
    expect(screen.getByLabelText(/^1 · Wages/)).toHaveValue('84,000.00');
    // A second W-2 shows its number; the other boxes open where one is printed.
    expect(screen.getByLabelText(/^W-2 number/)).toHaveValue('2');
    expect(screen.getByLabelText(/^8 · Allocated tips/)).toHaveValue('120.00');
    expect(screen.getByLabelText(/^7 · Social security tips/)).toHaveValue('');
    expect(lineGroup('Box 12 line 1').getByRole('combobox', { name: /^Code/ })).toHaveTextContent(/^W: Employer contributions to a health savings account/);
    expect(lineGroup('Box 14 line 1').getByLabelText(/^Label/)).toHaveValue('UNION DUES');
    expect(lineGroup('State and local line 1').getByLabelText(/^20 · Locality name/)).toHaveValue('SF');
    expect(screen.getByRole('checkbox', { name: 'Retirement plan' })).toBeChecked();

    await user.click(screen.getByRole('checkbox', { name: /^Corrected \(W-2c\)/ }));
    await typeInto(user, screen.getByLabelText(/^2 · Federal income tax withheld/), '9900');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(api.calls('PUT /w2s/:uuid')).toHaveLength(1));
    const put = api.calls('PUT /w2s/:uuid')[0];
    expect(put?.params.uuid).toBe(record.uuid);
    expect(put?.body).toMatchObject({
      sequence: 2,
      corrected: true,
      federal_income_tax: 9900,
      social_security_tips: 0,
      allocated_tips: 120,
      employer_ein: '12-3456789',
      notes: 'Mailed late.',
      lines: [
        { box: 'box_12', code: 'W', amount: 1500 },
        { box: 'box_14', label: 'UNION DUES', amount: 480 },
        {
          box: 'state_local',
          state: 'CA',
          employer_state_id: '123-4567-8',
          state_wages: 84000,
          state_income_tax: 4100,
          local_wages: 84000,
          local_income_tax: 210.25,
          locality: 'SF',
        },
      ],
    });
    expect(await screen.findByText('The saved W-2')).toBeInTheDocument();
  });

  it('says its pay year is closed, with a link to the year, and can’t be saved', async () => {
    show({ 'GET /w2s/:uuid': record, 'GET /pay-years/:personUuid/:year': closedPayYearOf(robin, 2025) }, `/paychecks/w2s/${record.uuid}/edit`);
    const notice = (await screen.findByText('2025 is closed')).closest('.rt-CalloutRoot') as HTMLElement;
    expect(notice).toHaveTextContent('2025 is closed for Robin: its paychecks and W-2s can’t be changed. A ledger admin can reopen it from Pay years.');
    expect(within(notice).getByRole('link', { name: 'Open the 2025 pay year' })).toHaveAttribute('href', `/paychecks/pay-years/${robin.uuid}/2025`);
    await formReady('Edit W-2');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('says so, with the server’s words and a link to the year, when a save is refused because the year is closed', async () => {
    const user = userEvent.setup();
    const toast = (await import('react-hot-toast')).default;
    vi.mocked(toast.error).mockClear();
    show({ 'GET /w2s/:uuid': record, 'PUT /w2s/:uuid': payYearClosedAnswer(robin, 2024) }, `/paychecks/w2s/${record.uuid}/edit`);
    await formReady('Edit W-2');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    const refusal = (await screen.findByText('The 2024 pay year is closed')).closest('.rt-CalloutRoot') as HTMLElement;
    expect(refusal).toHaveTextContent('A ledger admin can reopen it from Pay years.');
    expect(within(refusal).getByRole('link', { name: 'Open the 2024 pay year' })).toHaveAttribute('href', `/paychecks/pay-years/${robin.uuid}/2024`);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
  });
});

describe('The W-2 form’s own checks', () => {
  it('refuses a negative box or line, as the W-2 never prints one', () => {
    const form = { ...createDefaultW2Form('2025', { person_uuid: robin.uuid, employer_uuid: acme.uuid }), wages: -1, box14: [{ label: 'SDI', amount: -5 }] };
    const result = w2FormSchema.safeParse(form);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => [issue.path.join('.'), issue.message])).toEqual([
      ['wages', 'A box is never negative: enter it as the W-2 prints it.'],
      ['box14.0.amount', 'A box is never negative: enter it as the W-2 prints it.'],
    ]);
    expect(w2FormSchema.safeParse({ ...form, wages: 0, box14: [{ label: 'SDI', amount: 5 }] }).success).toBe(true);
  });
});
