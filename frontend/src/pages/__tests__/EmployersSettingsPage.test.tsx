import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRequest, type ApiRoute } from '../../test/apiServer';
import { category, categoryAt, defaultTree, employer, groupOf, rule, withCategories } from '../../test/paycheckFixtures';
import EmployersSettingsPage from '../EmployersSettingsPage';

/**
 * Settings → Employers: the list (add, rename, archive, delete one without paychecks), and each
 * employer's category rules (add, refile, delete).
 */

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() }, toast: { success: vi.fn(), error: vi.fn() } }));
Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const acme = employer(1, 'Acme Corp', { paycheck_count: 26, notes: 'Biweekly, Fridays.' });
const globex = employer(2, 'Globex', { archived: true });
const anthem = category(1, groupOf(defaultTree(), 'Health & benefits'), 'Anthem PPO', { counts_as: 'health_premium', tax_treatment: 'pre_tax' });
const federal = categoryAt('Taxes › Federal income tax');

let api: ReturnType<typeof mockApi>;
const show = (route: string, routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({
    'GET /settings/general': [],
    'GET /employers': (req: ApiRequest) => ({ employers: req.query.get('include_archived') === 'true' ? [acme, globex] : [acme] }),
    'GET /paycheck-categories': withCategories(defaultTree(), anthem),
    'GET /paycheck-category-rules': { rules: [rule(1, acme, 'fed wh', federal), rule(2, acme, 'med pretax', anthem)] },
    ...routes,
  });
  return renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/settings/employers/*" element={<EmployersSettingsPage />} />
      </Routes>
    </Theme>,
    { route },
  );
};

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

describe('Employers', () => {
  it('lists the employers with their paychecks, and the archived ones when asked', async () => {
    show('/settings/employers');
    expect(await screen.findByRole('heading', { level: 1, name: 'Employers' })).toBeInTheDocument();
    const row = await screen.findByRole('row', { name: /Acme Corp/ });
    expect(within(row).getByLabelText('26 paychecks')).toHaveTextContent('26');
    expect(within(row).getByText('Biweekly, Fridays.')).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Acme Corp' })).toHaveAttribute('href', `/settings/employers/${acme.uuid}`);
    expect(screen.queryByRole('row', { name: /Globex/ })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Show archived' }));
    const archived = await screen.findByRole('row', { name: /Globex/ });
    expect(within(archived).getByText('Archived')).toBeInTheDocument();
  });

  it('adds an employer, and says when the name is taken', async () => {
    const user = userEvent.setup();
    show('/settings/employers', { 'POST /employers': apiError(409, 'An employer has that name', 'EMPLOYER_NAME_TAKEN') });
    await user.click(await screen.findByRole('button', { name: 'Add employer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add employer' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'Acme Corp');
    await user.click(within(dialog).getByRole('button', { name: 'Add employer' }));
    expect(await within(dialog).findByText('Another employer has this name.')).toBeInTheDocument();
    expect(api.calls('POST /employers')[0]?.body).toEqual({ name: 'Acme Corp', ein: null, notes: null });
  });

  it('keeps an employer’s EIN as its W-2s print it, and shows it in the list', async () => {
    const user = userEvent.setup();
    const initech = employer(3, 'Initech', { ein: '98-7654321' });
    show('/settings/employers', {
      'GET /employers': { employers: [acme, initech] },
      'PUT /employers/:uuid': (req: ApiRequest) => ({ ...acme, ein: '12-3456789', ...(req.body as object) }),
    });
    const row = await screen.findByRole('row', { name: /Initech/ });
    expect(within(row).getAllByText('98-7654321')[0]).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit Acme Corp' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Acme Corp' });
    const ein = within(dialog).getByLabelText(/^EIN/);
    expect(ein).toHaveAccessibleDescription('As printed in box b of a W-2: 12-3456789');
    // Refused as typed, under the field.
    await user.type(ein, '12-345');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('An EIN is 9 digits, as printed: 12-3456789.')).toBeInTheDocument();
    expect(api.calls('PUT /employers/:uuid')).toHaveLength(0);

    await user.clear(ein);
    await user.type(ein, '123456789');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.calls('PUT /employers/:uuid')).toHaveLength(1));
    // Sent as typed: the server stores it as printed.
    expect(api.calls('PUT /employers/:uuid')[0]).toMatchObject({ params: { uuid: acme.uuid }, body: { name: 'Acme Corp', ein: '123456789', notes: 'Biweekly, Fridays.' } });
  });

  it('archives one with W-2s rather than delete it', async () => {
    const user = userEvent.setup();
    const initech = employer(3, 'Initech', { w2_count: 2 });
    show('/settings/employers', { 'GET /employers': { employers: [acme, initech] }, 'PUT /employers/:uuid': { ...initech, archived: true } });
    const row = await screen.findByRole('row', { name: /Initech/ });
    expect(within(row).getByLabelText('2 W-2s')).toHaveTextContent('2');
    await user.click(screen.getByRole('button', { name: 'More for Initech' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
    const refusal = await screen.findByRole('alertdialog', { name: '“Initech” has W-2s' });
    expect(refusal).toHaveTextContent('2 W-2s name it, so it stays. Archive it instead');
    await user.click(within(refusal).getByRole('button', { name: 'OK' }));

    await user.click(screen.getByRole('button', { name: 'More for Initech' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(api.calls('PUT /employers/:uuid')).toHaveLength(1));
    expect(api.calls('PUT /employers/:uuid')[0]).toMatchObject({ params: { uuid: initech.uuid }, body: { archived: true } });
  });

  it('says the server’s reason when an employer has W-2s by the time it is deleted', async () => {
    const user = userEvent.setup();
    const initech = employer(3, 'Initech');
    const reason = '1 W-2 is from this employer. Archive it instead.';
    show('/settings/employers', {
      'GET /employers': { employers: [acme, initech] },
      'DELETE /employers/:uuid': { status: 409, body: { error: reason, code: 'EMPLOYER_HAS_W2S', message: reason, w2_count: 1, requestId: 'req-409' } },
    });
    await screen.findByRole('row', { name: /Initech/ });
    const loads = api.calls('GET /employers').length;
    await user.click(screen.getByRole('button', { name: 'More for Initech' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete employer' });
    expect(dialog).toHaveTextContent('It has no paychecks or W-2s.');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.calls('DELETE /employers/:uuid')).toHaveLength(1));
    const toast = (await import('react-hot-toast')).default;
    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith(reason));
    // Its counts were out of date: the list is fetched again.
    await waitFor(() => expect(api.calls('GET /employers').length).toBeGreaterThan(loads));
  });

  it('archives one with paychecks rather than delete it', async () => {
    const user = userEvent.setup();
    show('/settings/employers', { 'PUT /employers/:uuid': { ...acme, archived: true } });
    await user.click(await screen.findByRole('button', { name: 'More for Acme Corp' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
    const refusal = await screen.findByRole('alertdialog', { name: '“Acme Corp” has paychecks' });
    await user.click(within(refusal).getByRole('button', { name: 'OK' }));

    await user.click(screen.getByRole('button', { name: 'More for Acme Corp' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(api.calls('PUT /employers/:uuid')).toHaveLength(1));
    expect(api.calls('PUT /employers/:uuid')[0]).toMatchObject({ params: { uuid: acme.uuid }, body: { archived: true } });
  });
});

describe('An employer’s category rules', () => {
  it('lists each description as compared and the category it files line items under, by its place', async () => {
    show(`/settings/employers/${acme.uuid}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Acme Corp' })).toBeInTheDocument();
    const rules = within(await screen.findByRole('region', { name: 'Category rules' }));
    expect(rules.getByRole('row', { name: /fed wh/ })).toHaveTextContent('Taxes › Federal income tax');
    expect(rules.getByRole('row', { name: /med pretax/ })).toHaveTextContent('Health & benefits › Anthem PPO');
    expect(api.calls('GET /paycheck-category-rules')[0]?.query.get('employer')).toBe(acme.uuid);
  });

  it('adds a rule, and refiles one under another category', async () => {
    const user = userEvent.setup();
    show(`/settings/employers/${acme.uuid}`, {
      'POST /paycheck-category-rules': { status: 201, body: rule(3, acme, 'dental', categoryAt('Health & benefits › Dental')) },
      'PUT /paycheck-category-rules/:uuid': rule(1, acme, 'fed wh', categoryAt('Taxes › State income tax')),
    });
    const form = within(await screen.findByRole('form', { name: 'Add a rule' }));
    await user.type(form.getByLabelText(/^Description on the stub/), 'DENTAL');
    await user.click(form.getByRole('button', { name: /^Category/ }));
    await user.type(screen.getByRole('combobox', { name: 'Search paycheck categories' }), 'dental');
    await user.click(await screen.findByRole('option', { name: 'Dental' }));
    await user.click(form.getByRole('button', { name: 'Add rule' }));
    await waitFor(() => expect(api.calls('POST /paycheck-category-rules')).toHaveLength(1));
    expect(api.calls('POST /paycheck-category-rules')[0]?.body).toEqual({ employer_uuid: acme.uuid, description: 'DENTAL', category_uuid: categoryAt('Health & benefits › Dental').uuid });

    await user.click(screen.getByRole('button', { name: 'Change the category for fed wh' }));
    const dialog = await screen.findByRole('dialog', { name: 'File “fed wh” under…' });
    await user.click(within(dialog).getByRole('button', { name: /^Category/ }));
    await user.click(await screen.findByRole('option', { name: 'State income tax' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(api.calls('PUT /paycheck-category-rules/:uuid')).toHaveLength(1));
    expect(api.calls('PUT /paycheck-category-rules/:uuid')[0]?.body).toEqual({ category_uuid: categoryAt('Taxes › State income tax').uuid });
  });

  it('says under each field what a new rule lacks, and when the description has a rule already', async () => {
    const user = userEvent.setup();
    show(`/settings/employers/${acme.uuid}`, { 'POST /paycheck-category-rules': apiError(409, 'This employer already has a rule', 'RULE_EXISTS') });
    const form = within(await screen.findByRole('form', { name: 'Add a rule' }));
    await user.click(form.getByRole('button', { name: 'Add rule' }));
    expect(await form.findByText('Enter the description as the stub prints it.')).toBeInTheDocument();
    expect(form.getByText('Choose the category it files line items under.')).toBeInTheDocument();
    expect(api.calls('POST /paycheck-category-rules')).toHaveLength(0);

    await user.type(form.getByLabelText(/^Description on the stub/), 'FED WH');
    await user.click(form.getByRole('button', { name: /^Category/ }));
    await user.click(await screen.findByRole('option', { name: 'Federal income tax' }));
    await user.click(form.getByRole('button', { name: 'Add rule' }));
    expect(await form.findByText('This employer has a rule for this description already: change its category below.')).toBeInTheDocument();
    expect(api.calls('POST /paycheck-category-rules')[0]?.body).toEqual({ employer_uuid: acme.uuid, description: 'FED WH', category_uuid: federal.uuid });
    expect(form.getByLabelText(/^Description on the stub/)).toHaveValue('FED WH');
  });
});
