import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import type { HouseholdPerson } from '@nuggets/shared';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi } from '../../test/apiServer';
import { uuidFor } from '../../test/fixtures';
import HouseholdPeopleSettingsPage from '../HouseholdPeopleSettingsPage';

const STAMP = '2026-01-01T00:00:00.000Z';
const person = (over: Partial<HouseholdPerson>): HouseholdPerson => ({
  id: 1,
  uuid: uuidFor(41, 1),
  name: 'Robin',
  birth_date: '1972-03-04',
  relationship: 'self',
  user_id: null,
  sex: null,
  sort_order: 0,
  in_high_school: false,
  former_spouse: null,
  created_at: STAMP,
  updated_at: STAMP,
  ...over,
});

const show = () => renderWithProviders(<Theme><HouseholdPeopleSettingsPage /></Theme>);

afterEach(() => vi.unstubAllGlobals());

describe('Settings → Household people', () => {
  it('lists the household’s people from the household-people API, under the page’s one heading', async () => {
    const api = mockApi({ 'GET /settings/general': [], 'GET /household-people': { people: [person({}), person({ id: 2, uuid: uuidFor(41, 2), name: 'Kit', relationship: 'child', birth_date: '2012-06-07' })] } });
    show();
    expect(screen.getByRole('heading', { level: 1, name: 'Household people' })).toBeInTheDocument();
    expect(await screen.findByRole('rowheader', { name: 'Robin' })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: 'Kit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Robin' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add person' })).toBeInTheDocument();
    expect(api.unhandled).toEqual([]);
  });

  it('says so when the household can’t be loaded', async () => {
    mockApi({ 'GET /settings/general': [], 'GET /household-people': { status: 500, body: { error: 'Server error', code: 'INTERNAL', requestId: 'req-1' } } });
    show();
    expect(await screen.findByRole('heading', { name: 'Couldn’t load the household' })).toBeInTheDocument();
  });
});
