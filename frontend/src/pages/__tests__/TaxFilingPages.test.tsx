import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { Route, Routes } from 'react-router-dom';
import { ledgerMoney } from '../../components/LedgerMoneyFormat';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRoute } from '../../test/apiServer';
import { uuidFor } from '../../test/fixtures';
import { FILING_2026, alex, estimate, estimateInput, filedReturn, filingDetail, filingList, filingSummary, taxPayment } from '../../test/taxFilingFixtures';
import { estimateTax } from '@nuggets/shared';
import EditTaxFilingPage from '../EditTaxFilingPage';
import StartTaxFilingPage from '../StartTaxFilingPage';
import TaxFilingPage from '../TaxFilingPage';
import TaxFilingsPage from '../TaxFilingsPage';

/**
 * The Tax filings pages: the two years with an estimate and every year kept; one year's estimate
 * without and with the vests to come, beside the return once filed; its payments, forms, returns and
 * documents; and the form that sends only what was typed.
 */

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const PATH = `/paychecks/tax-filings/${FILING_2026}`;
let api: ReturnType<typeof mockApi>;
const show = (route: string, routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({
    'GET /settings/general': [],
    'GET /household-people': { people: [] },
    'GET /documents/folders': { folders: [], unfiled: 0, total: 0 },
    'GET /tax-filings/:uuid/payment-candidates': { transactions: [] },
    'GET /tax-filings': filingList([filingSummary()]),
    'GET /tax-filings/:uuid': filingDetail(),
    ...routes,
  });
  return renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/paychecks/tax-filings" element={<TaxFilingsPage />} />
        <Route path="/paychecks/tax-filings/new/:year" element={<StartTaxFilingPage />} />
        <Route path="/paychecks/tax-filings/:uuid" element={<TaxFilingPage />} />
        <Route path="/paychecks/tax-filings/:uuid/edit" element={<EditTaxFilingPage />} />
      </Routes>
    </Theme>,
    { route },
  );
};
const choose = async (user: UserEvent, combobox: HTMLElement, option: string | RegExp) => {
  await user.click(combobox);
  await user.click(await screen.findByRole('option', { name: option }));
};
const table = async (name: string) => within(await screen.findByRole('region', { name }));

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Tax filings', () => {
  it('shows the unfiled year’s estimate, offers the next, and lists every year', async () => {
    show('/paychecks/tax-filings', { 'GET /tax-filings': filingList([filingSummary(), filingSummary({ uuid: uuidFor(130, 25), tax_year: 2025, returns: [filedReturn({ refund: -320 })], forms_missing: 0, estimate: null })]) });
    const unfiled = await table('2026');
    expect(unfiled.getByText('Refund $5,123.00')).toBeInTheDocument();
    expect(unfiled.getByText('Owed $100.00')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start 2027' })).toHaveAttribute('href', '/paychecks/tax-filings/new/2027');
    const every = await table('Every year');
    expect(within(every.getByRole('row', { name: /2025/ })).getByText('Filed')).toBeInTheDocument();
    expect(within(every.getByRole('row', { name: /2025/ })).getByText('($320.00)')).toBeInTheDocument();
  });

  it('gives each filed year its net and the rate its federal return prints, and charts them', async () => {
    const user = userEvent.setup();
    const state = (refund: number) => filedReturn({ jurisdiction: 'state', refund, effective_tax_rate_percent: null });
    show('/paychecks/tax-filings', {
      'GET /tax-filings': filingList([
        filingSummary(),
        filingSummary({ uuid: uuidFor(130, 25), tax_year: 2025, returns: [filedReturn({ refund: -500.1 }), state(200.05)], estimate: null }),
        // The state's return isn't recorded: no net, rather than the federal one alone.
        filingSummary({ uuid: uuidFor(130, 24), tax_year: 2024, returns: [filedReturn({ refund: 700, effective_tax_rate_percent: null })], estimate: null }),
        // No income tax there: the federal one is the net.
        filingSummary({ uuid: uuidFor(130, 22), tax_year: 2022, state: 'TX', returns: [filedReturn({ refund: 900, effective_tax_rate_percent: 8.5 })], estimate: null }),
        // An extension's figures aren't a filed return's.
        filingSummary({ uuid: uuidFor(130, 21), tax_year: 2021, state: null, returns: [filedReturn({ status: 'extension', refund: -2000 })], estimate: null }),
      ]),
    });
    const every = await table('Every year');
    const cells = (year: string) => within(every.getByRole('row', { name: new RegExp(`^${year}`) })).getAllByRole('cell').map((cell) => cell.textContent);
    expect(every.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Year', 'Status', 'Effective tax rate', 'Federal refund', 'State refund', 'Net refund']);
    expect(cells('2025')).toEqual(['Filed', '9.12%', '($500.10)', '$200.05', '($300.05)']);
    expect(cells('2024')).toEqual(['Filed', '—', '$700.00', '—', '—']);
    expect(cells('2022')).toEqual(['Filed', '8.5%', '$900.00', '—', '$900.00']);
    expect(cells('2021')).toEqual(['Extension', '—', '—', '—', '—']);
    const chart = await table('Refunds and tax rate by year');
    expect(chart.getByText('2025: owed $300.05, a 9.12% federal rate. Most back $900.00 in 2022, most owed $300.05 in 2025.')).toBeInTheDocument();
    await user.click(chart.getByRole('button', { name: 'Show data' }));
    // 2024 has neither figure, and 2023 isn't kept: gaps.
    expect(chart.getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual(['2022$900.008.5%', '2023——', '2024——', '2025($300.05)9.12%']);
  });

  it('draws no chart until two years are filed', async () => {
    show('/paychecks/tax-filings', { 'GET /tax-filings': filingList([filingSummary(), filingSummary({ uuid: uuidFor(130, 25), tax_year: 2025, returns: [filedReturn()], estimate: null })]) });
    await table('Every year');
    expect(screen.queryByRole('region', { name: 'Refunds and tax rate by year' })).not.toBeInTheDocument();
  });

  it('adds the tax year asked for', async () => {
    const user = userEvent.setup();
    show('/paychecks/tax-filings');
    await user.click(await screen.findByRole('button', { name: 'Add tax year' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByRole('textbox', { name: /Tax year/ }), '202');
    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    expect(await dialog.findByText('Enter a year from 1970 to 2100.')).toBeInTheDocument();
    await user.type(dialog.getByRole('textbox', { name: /Tax year/ }), '1');
    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Start 2021 taxes' })).toBeInTheDocument();
  });

  it('says so when they don’t load', async () => {
    show('/paychecks/tax-filings', { 'GET /tax-filings': apiError(500, 'Internal server error', 'INTERNAL_ERROR') });
    expect(await screen.findByText("Couldn't load your tax filings")).toBeInTheDocument();
  });
});

describe('One tax year', () => {
  it('leads with the answer without the vests, and shows the one with them beside it', async () => {
    show(PATH);
    const { without_vests: without, with_vests: vested } = estimate();
    const band = within(await screen.findByRole('group', { name: '2026 at a glance' }));
    expect(band.getByText('Federal refund')).toBeInTheDocument();
    expect(band.getByText(ledgerMoney(without.refund / 100))).toBeInTheDocument();
    // The two together lead.
    expect(band.getByText('Net refund')).toBeInTheDocument();
    expect(band.getByText(ledgerMoney((without.refund + without.state.refund) / 100))).toBeInTheDocument();
    expect(band.getAllByText(/^If your stock vests: /)).toHaveLength(3);
    const federal = await table('Federal tax');
    const total = within(federal.getByRole('row', { name: /^Total tax/ }));
    expect(total.getByText(ledgerMoney(without.total_tax / 100))).toBeInTheDocument();
    expect(total.getByText(ledgerMoney((vested?.total_tax ?? 0) / 100))).toBeInTheDocument();
    expect(federal.queryByText('Filed')).not.toBeInTheDocument();
    // The withholding gap, and what each figure is from.
    expect(screen.getByText('Vests to come may leave you $900.00 short')).toBeInTheDocument();
    const based = await table('What it’s based on');
    expect(based.getByText(/From the paychecks, and 2 still to come/)).toBeInTheDocument();
    expect(based.getByText('You entered it. Your records come to $420.00')).toBeInTheDocument();
  });

  it('leads with what the two filed returns net to, and says which one it still needs', async () => {
    const federal = filedReturn({ refund: -500 });
    show(PATH, { 'GET /tax-filings/:uuid': filingDetail({ estimate: null, returns: [federal, filedReturn({ jurisdiction: 'state', refund: 220 })] }) });
    const band = within(await screen.findByRole('group', { name: '2026 at a glance' }));
    expect(band.getByText('Net owed').parentElement).toHaveTextContent('Net owed$280.00As filed');
    expect(band.getByText('Federal owed').parentElement).toHaveTextContent('Federal owed$500.00As filed');
    expect(band.getByText('SC refund').parentElement).toHaveTextContent('SC refund$220.00As filed');
    cleanup();
    show(PATH, { 'GET /tax-filings/:uuid': filingDetail({ estimate: null, returns: [federal] }) });
    expect((await screen.findByText('Net refund')).parentElement).toHaveTextContent('Net refundNot known yetNeeds the SC amount');
  });

  it('calls the net filed where the state has no income tax, and says when only part of it is', async () => {
    const notVesting = estimate({ with_vests: null, vests: null });
    const returns = [filedReturn({ refund: 500 })];
    show(PATH, { 'GET /tax-filings/:uuid': filingDetail({ filing: { state: 'TX' }, estimate: { ...notVesting, without_vests: estimateTax(estimateInput({ state: 'TX', state_withheld: 0 })) }, returns }) });
    expect((await screen.findByText('Net refund')).parentElement).toHaveTextContent('Net refund$500.00As filed');
    // Nothing to file there, so nothing to show.
    expect(screen.queryByText('TX refund')).not.toBeInTheDocument();
    cleanup();
    show(PATH, { 'GET /tax-filings/:uuid': filingDetail({ estimate: notVesting, returns }) });
    expect((await screen.findByText(/^Net (refund|owed)$/)).parentElement).toHaveTextContent('Part filed, part estimated');
  });

  it('says a filed return has no refund entered, rather than show the estimate as its own', async () => {
    show(PATH, { 'GET /tax-filings/:uuid': filingDetail({ returns: [filedReturn({ refund: null })] }) });
    expect((await screen.findByText('Federal refund')).parentElement).toHaveTextContent('Federal refundNot enteredThe filed return has no refund entered');
    expect(screen.getByText('Net refund').parentElement).toHaveTextContent('Net refundNot known yetNeeds the federal amount');
  });

  it('opens on the notes, with the forms and the documents on tabs of their own', async () => {
    const user = userEvent.setup();
    show(PATH, { 'GET /tax-filings/:uuid': filingDetail({ filing: { notes: 'Filed by hand.' } }), 'GET /documents': { documents: [], total: 0, page: 1, limit: 50 } });
    const notes = await screen.findByRole('region', { name: 'Notes' });
    expect(notes.closest('aside')).toBeNull();
    expect(notes.parentElement?.firstElementChild).toBe(notes);
    expect(screen.queryByRole('region', { name: 'Forms' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Forms still to come' }));
    expect(await screen.findByRole('region', { name: 'Forms' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /^Documents/ }));
    expect(await screen.findByText('No documents here yet')).toBeInTheDocument();
    const { query } = api.calls('GET /documents')[0]!;
    expect([query.get('kind'), query.get('record')]).toEqual(['tax_filing', FILING_2026]);
  });

  it('puts the filed return beside the estimate, and drops the warnings', async () => {
    show(PATH, { 'GET /tax-filings/:uuid': filingDetail({ returns: [filedReturn()] }) });
    const federal = await table('Federal tax');
    expect(federal.getByText('Filed')).toBeInTheDocument();
    expect(within(federal.getByRole('row', { name: /^Total tax/ })).getByText('$13,950.00')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: '2026 at a glance' })).getByText(/^As filed\. Estimated: refund/)).toBeInTheDocument();
    expect(screen.queryByText(/may leave you/)).not.toBeInTheDocument();
    expect((await table('Returns')).getByText('Filed Mar 2, 2027')).toBeInTheDocument();
  });

  it('warns of an underpayment penalty, and of a state with no rate', async () => {
    const short = estimateTax(estimateInput({ state: 'GA', federal_withheld: 100_000, prior_year_tax: 1_500_000, prior_year_agi: 14_000_000 }));
    show(PATH, { 'GET /tax-filings/:uuid': filingDetail({ filing: { state: 'GA' }, estimate: estimate({ without_vests: short, with_vests: null, vests: null, state_rules_year: null }) }) });
    expect(await screen.findByText('You may owe an underpayment penalty')).toBeInTheDocument();
    expect(screen.getByText(/doesn’t have GA’s tax rules/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'GA tax' })).not.toBeInTheDocument();
  });

  it('asks for last year’s figures when it can’t check for a penalty', async () => {
    const unknown = estimateTax(estimateInput({ federal_withheld: 100_000 }));
    show(PATH, { 'GET /tax-filings/:uuid': filingDetail({ estimate: estimate({ without_vests: unknown, with_vests: null, vests: null }) }) });
    expect(await screen.findByRole('link', { name: 'Enter last year’s figures' })).toHaveAttribute('href', `${PATH}/edit`);
  });

  it('keeps only the record of a year before the estimate’s tables', async () => {
    show(PATH, { 'GET /tax-filings/:uuid': filingDetail({ filing: { tax_year: 2024 }, estimate: null }) });
    expect(await screen.findByText(/estimates taxes from 2026 on, so 2024 keeps only its record/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Payments and refunds' })).toBeInTheDocument();
  });

  it('marks a form, adds one, changes and removes one added by hand', async () => {
    const user = userEvent.setup();
    show(`${PATH}?tab=forms`, { 'PUT /tax-filings/:uuid/forms': filingDetail(), 'DELETE /tax-filings/:uuid/forms/:formUuid': filingDetail() });
    const forms = await table('Forms');
    expect(forms.getByText('2 missing')).toBeInTheDocument();
    expect(forms.getByRole('link', { name: 'Add the W-2 from Initech' })).toHaveAttribute('href', '/paychecks/w2s/new');
    await choose(user, forms.getByRole('combobox', { name: '1099-INT from Rainy Day: status' }), 'Received');
    await waitFor(() => expect(api.calls('PUT /tax-filings/:uuid/forms')[0]?.body).toEqual({ form: '1099-INT', account_uuid: uuidFor(130, 10), status: 'received' }));
    // A job's W-2 is the W-2s page's; one the records expect is only marked.
    expect(forms.queryByRole('button', { name: /W-2 from Initech/ })).not.toBeInTheDocument();
    expect(forms.queryByRole('button', { name: 'Edit 1099-INT from Rainy Day' })).not.toBeInTheDocument();
    await user.click(forms.getByRole('button', { name: 'Remove 1098 from Hometown Bank' }));
    expect(api.calls('DELETE /tax-filings/:uuid/forms/:formUuid')).toHaveLength(0);
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(api.calls('DELETE /tax-filings/:uuid/forms/:formUuid')).toHaveLength(1));

    await user.click(forms.getByRole('button', { name: 'Add form' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Add form' }));
    expect(await dialog.findByText('Enter who sends it.')).toBeInTheDocument();
    await user.type(dialog.getByRole('textbox', { name: /Who sends it/ }), 'City Credit Union');
    await user.click(dialog.getByRole('button', { name: 'Add form' }));
    await waitFor(() => expect(api.calls('PUT /tax-filings/:uuid/forms')[1]?.body).toEqual({ form: '1099-MISC', issuer: 'City Credit Union', status: 'expected' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(forms.getByRole('button', { name: 'Edit 1098 from Hometown Bank' }));
    const edit = within(await screen.findByRole('dialog', { name: 'Edit form' }));
    const issuer = edit.getByRole('textbox', { name: /Who sends it/ });
    expect(issuer).toHaveValue('Hometown Bank');
    await user.clear(issuer);
    await user.type(issuer, 'Lakeside Bank');
    await choose(user, edit.getByRole('combobox', { name: 'Status' }), 'Missing');
    await user.click(edit.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PUT /tax-filings/:uuid/forms')[2]?.body).toEqual({ uuid: uuidFor(130, 11), form: '1098', issuer: 'Lakeside Bank', status: 'expected' }));
  });

  it('keeps an added form its account’s when only its status changes, a space in the account’s name or not', async () => {
    const user = userEvent.setup();
    const [, interest] = filingDetail().forms;
    const added = { ...interest!, uuid: uuidFor(130, 13), form: '1099-MISC' as const, issuer: 'Rainy Day ', from_records: false };
    show(`${PATH}?tab=forms`, { 'GET /tax-filings/:uuid': filingDetail({ forms: [added] }), 'PUT /tax-filings/:uuid/forms': filingDetail() });
    await user.click((await table('Forms')).getByRole('button', { name: /^Edit 1099-MISC from Rainy Day/ }));
    const edit = within(await screen.findByRole('dialog', { name: 'Edit form' }));
    await choose(user, edit.getByRole('combobox', { name: 'Status' }), 'Received');
    await user.click(edit.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PUT /tax-filings/:uuid/forms')[0]?.body).toEqual({ uuid: uuidFor(130, 13), form: '1099-MISC', account_uuid: uuidFor(130, 10), status: 'received' }));
  });

  it('removes a form the records expect by marking it not needed, out of the list until asked for', async () => {
    const user = userEvent.setup();
    const [w2, interest, mortgage] = filingDetail().forms;
    show(`${PATH}?tab=forms`, {
      'GET /tax-filings/:uuid': filingDetail({ forms: [w2!, interest!, { ...mortgage!, status: 'not_needed' }] }),
      'PUT /tax-filings/:uuid/forms': filingDetail({ forms: [w2!, { ...interest!, uuid: uuidFor(130, 12), status: 'not_needed' }, { ...mortgage!, status: 'not_needed' }] }),
    });
    const forms = await table('Forms');
    expect(forms.queryByText('Hometown Bank')).not.toBeInTheDocument();
    expect(screen.getByText('2 expected')).toBeInTheDocument();
    await user.click(forms.getByRole('button', { name: 'Remove 1099-INT from Rainy Day' }));
    await waitFor(() => expect(api.calls('PUT /tax-filings/:uuid/forms')[0]?.body).toEqual({ form: '1099-INT', account_uuid: uuidFor(130, 10), status: 'not_needed' }));
    await waitFor(() => expect(forms.queryByText('Rainy Day')).not.toBeInTheDocument());
    await user.click(forms.getByRole('button', { name: 'Show 2 not needed' }));
    expect(forms.getByRole('combobox', { name: '1099-INT from Rainy Day: status' })).toHaveTextContent('Not needed');
    expect(forms.queryByRole('button', { name: 'Remove 1099-INT from Rainy Day' })).not.toBeInTheDocument();
    expect(forms.getByRole('button', { name: 'Remove 1098 from Hometown Bank' })).toBeInTheDocument();
  });

  it('records a payment from its transaction, and a refund as one', async () => {
    const user = userEvent.setup();
    show(PATH, {
      'GET /tax-filings/:uuid/payment-candidates': { transactions: [{ uuid: uuidFor(130, 30), transaction_date: '2026-09-15', amount: '-750.00', name: 'IRS', account_name: 'Everyday' }, { uuid: uuidFor(130, 31), transaction_date: '2027-03-20', amount: '4050.00', name: 'IRS TREAS 310', account_name: 'Everyday' }] },
      'POST /tax-filings/:uuid/payments': filingDetail({ payments: [taxPayment()] }),
    });
    const payments = await table('Payments and refunds');
    await user.click(payments.getByRole('button', { name: 'Add' }));
    const dialog = within(await screen.findByRole('dialog'));
    await waitFor(() => expect(dialog.getByText('Picking one fills in its day and amount.')).toBeInTheDocument());
    await choose(user, dialog.getByRole('combobox', { name: 'Transaction' }), /IRS TREAS 310/);
    expect(dialog.getByRole('combobox', { name: 'What it is' })).toHaveTextContent('Refund received');
    await choose(user, dialog.getByRole('combobox', { name: 'Transaction' }), /\$750\.00 · IRS/);
    expect(dialog.getByRole('combobox', { name: 'What it is' })).toHaveTextContent('Estimated payment');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('POST /tax-filings/:uuid/payments')[0]?.body).toEqual({ jurisdiction: 'federal', kind: 'estimated', paid_on: '2026-09-15', amount: 750, transaction_uuid: uuidFor(130, 30) }));
    // The answer is on the page without another read.
    expect(await payments.findByText('Sep 15, 2026')).toBeInTheDocument();
  });

  it('records a return with tax owed below zero, one whose day isn’t known, and an extension without figures', async () => {
    const user = userEvent.setup();
    show(PATH, { 'GET /tax-filings/:uuid': filingDetail({ returns: [filedReturn({ refund: -90 })] }), 'PUT /tax-filings/:uuid/returns/:jurisdiction': filingDetail() });
    await user.click(await screen.findByRole('button', { name: 'Edit the federal return' }));
    let dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('textbox', { name: 'Refund or amount owed' })).toHaveValue('90.00');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PUT /tax-filings/:uuid/returns/:jurisdiction')[0]?.body).toMatchObject({ status: 'filed', filed_on: '2027-03-02', total_tax: 13_950, refund: -90, effective_tax_rate_percent: '9.12' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Record the state return' }));
    dialog = within(await screen.findByRole('dialog'));
    // Saved empty, it would mark the year filed.
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByText('Enter the day it was filed, or a figure from the return.')).toBeInTheDocument();
    await user.type(dialog.getByRole('textbox', { name: 'Taxable income' }), '80000');
    await user.type(dialog.getByRole('textbox', { name: 'Effective tax rate' }), '101');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByText('A rate is from 0 to 100%.')).toBeInTheDocument();
    await user.clear(dialog.getByRole('textbox', { name: 'Effective tax rate' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PUT /tax-filings/:uuid/returns/:jurisdiction')[1]).toMatchObject({ body: { status: 'filed', filed_on: null, taxable_income: 80_000, effective_tax_rate_percent: null } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Record the state return' }));
    dialog = within(await screen.findByRole('dialog'));
    // What its boxes can't read doesn't hold up an extension, which has neither, and is gone when they are back.
    await user.type(dialog.getByRole('textbox', { name: 'Filed on' }), 'abc');
    await user.type(dialog.getByRole('textbox', { name: 'Total tax' }), '15o');
    await user.type(dialog.getByRole('textbox', { name: 'Refund or amount owed' }), '99999999999');
    await user.tab();
    await user.click(dialog.getByRole('radio', { name: 'Extension only' }));
    await user.click(dialog.getByRole('radio', { name: 'Return filed' }));
    for (const name of ['Filed on', 'Total tax', 'Refund or amount owed']) expect(dialog.getByRole('textbox', { name })).toHaveValue('');
    await user.click(dialog.getByRole('radio', { name: 'Extension only' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PUT /tax-filings/:uuid/returns/:jurisdiction')[2]).toMatchObject({ body: { status: 'extension', filed_on: null } }));
  });

  it('clears a recorded filing day', async () => {
    const user = userEvent.setup();
    show(PATH, { 'GET /tax-filings/:uuid': filingDetail({ returns: [filedReturn()] }), 'PUT /tax-filings/:uuid/returns/:jurisdiction': filingDetail() });
    await user.click(await screen.findByRole('button', { name: 'Edit the federal return' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.clear(dialog.getByRole('textbox', { name: 'Filed on' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PUT /tax-filings/:uuid/returns/:jurisdiction')[0]?.body).toMatchObject({ status: 'filed', filed_on: null, total_tax: 13_950 }));
  });

  it('shows each filed return’s figures, for a year with no estimate and no day filed too', async () => {
    show(PATH, { 'GET /tax-filings/:uuid': filingDetail({ filing: { tax_year: 2019 }, estimate: null, returns: [filedReturn({ filed_on: null, refund: -870, effective_tax_rate_percent: 18.68 })] }) });
    expect(await screen.findByText('Filed')).toBeInTheDocument();
    for (const [label, value] of [['Adjusted gross income', '$150,600.00'], ['Taxable income', '$118,400.00'], ['Total tax', '$13,950.00'], ['Total payments and credits', '$18,000.00'], ['Owed', '$870.00'], ['Effective tax rate', '18.68%']] as const) {
      expect(screen.getByText(label).closest('dt')?.nextElementSibling).toHaveTextContent(value);
    }
  });

  it('puts a document it suggests on the year', async () => {
    const user = userEvent.setup();
    const link = { uuid: uuidFor(130, 40), name: '2026 1099-INT.pdf', file_extension: '.pdf', folder_name: '1099s' };
    show(`${PATH}?tab=documents`, { 'GET /documents': { documents: [], total: 0, page: 1, limit: 50 }, 'GET /tax-filings/:uuid': filingDetail({ suggested_documents: [link] }), 'POST /documents/:uuid/links': apiError(409, 'It is on it already.', 'ALREADY_LINKED') });
    await user.click(await screen.findByRole('button', { name: 'Add 2026 1099-INT.pdf to this year' }));
    await waitFor(() => expect(api.calls('POST /documents/:uuid/links')[0]?.body).toEqual({ kind: 'tax_filing', record_uuid: FILING_2026 }));
    expect(toast.error).toHaveBeenCalled();
  });

  it('deletes the year after a confirmation, and says when there is none', async () => {
    const user = userEvent.setup();
    show(PATH, { 'DELETE /tax-filings/:uuid': { deleted: true, uuid: FILING_2026 } });
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('2026 taxes deleted'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Tax filings' })).toBeInTheDocument();
  });

  it('says the year isn’t there', async () => {
    show(PATH, { 'GET /tax-filings/:uuid': apiError(404, 'Tax filing not found', 'TAX_FILING_NOT_FOUND') });
    expect(await screen.findByRole('heading', { level: 1, name: 'Tax year not found' })).toBeInTheDocument();
  });
});

describe('Starting and editing a tax year', () => {
  it('starts from how the household last filed, and sends nothing for the boxes left empty', async () => {
    const user = userEvent.setup();
    show('/paychecks/tax-filings/new/2027', { 'GET /household-people': { people: [] }, 'POST /tax-filings': filingDetail() });
    expect(await screen.findByRole('textbox', { name: 'State' })).toHaveValue('GA');
    // Georgia's rules aren't here: its rate is asked for.
    expect(screen.getByRole('textbox', { name: 'State tax rate' })).toHaveValue('5.19');
    await user.click(screen.getByRole('button', { name: 'Start 2027' }));
    await waitFor(() =>
      expect(api.calls('POST /tax-filings')[0]?.body).toEqual({ tax_year: 2027, filing_status: 'single', person_uuid: alex.uuid, state: 'GA', state_rate_percent: 5.19, filers_65: 0, children: 2, notes: '', amounts: {} }),
    );
  });

  it('offers one filer 65 or older on a single return, two on a joint one', async () => {
    const user = userEvent.setup();
    show('/paychecks/tax-filings/new/2027', { 'GET /household-people': { people: [] } });
    const filers = await screen.findByRole('combobox', { name: 'Filers 65 or older' });
    await user.click(filers);
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['None', 'One']);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('radio', { name: 'Married jointly' }));
    await user.click(screen.getByRole('combobox', { name: 'Filers 65 or older' }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['None', 'One', 'Two']);
  });

  it('opens a year begun already', async () => {
    show('/paychecks/tax-filings/new/2026');
    expect(await screen.findByRole('heading', { level: 1, name: '2026 taxes' })).toBeInTheDocument();
  });

  it('shows only typed figures as typed, says what an empty box counts as, and sends the ones kept', async () => {
    const user = userEvent.setup();
    show(`${PATH}/edit`, { 'PUT /tax-filings/:uuid': filingDetail() });
    const interest = await screen.findByRole('textbox', { name: 'Interest' });
    expect(interest).toHaveValue('500.00');
    expect(interest).toHaveAccessibleDescription(/Your records: \$420\.00\./);
    expect(screen.getByRole('textbox', { name: 'Mortgage interest' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Mortgage interest' })).toHaveAccessibleDescription(/Your records: \$3,000\.00\./);
    await user.clear(interest);
    await user.type(screen.getByRole('textbox', { name: 'Gifts to charity' }), '1,200');
    await user.clear(screen.getByRole('textbox', { name: 'Children under 17' }));
    await user.type(screen.getByRole('textbox', { name: 'Children under 17' }), 'two');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Enter a whole number, 0 to 20.')).toBeInTheDocument();
    await user.clear(screen.getByRole('textbox', { name: 'Children under 17' }));
    await user.type(screen.getByRole('textbox', { name: 'Children under 17' }), '2');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.calls('PUT /tax-filings/:uuid')[0]?.body).toMatchObject({ filing_status: 'married', person_uuid: null, state: 'SC', state_rate_percent: null, children: 2, amounts: { charitable_gifts: 1200 } }));
    expect((api.calls('PUT /tax-filings/:uuid')[0]?.body as { amounts: object }).amounts).toEqual({ charitable_gifts: 1200 });
  });
});
