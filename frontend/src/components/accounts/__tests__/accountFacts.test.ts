import { describe, expect, it } from 'vitest';
import { accountFactsBody, accountFactsChanged, accountFactsForm, accountFactsProblem } from '../accountFacts';

// The one definition of an account's tax facts as a form, which the edit account page's tab and
// the Retirement page's dialog both save with.
describe('accountFacts', () => {
  const SAM = 'sam-uuid';
  const personId = (uuid: string) => (uuid === SAM ? 1 : null);
  const stored = { tax_treatment: null, tax_split: null, tax_split_as_of: null, asset_mix: { stock: 80, bond: 20, cash: 0 }, asset_mix_as_of: '2026-06-30', use_look_through: false };

  it('reads the stored facts, an unknown treatment as unset', () => {
    expect(accountFactsForm(stored, SAM)).toMatchObject({ tax_treatment: 'unset', owner_person: SAM, asset_mix: { stock: '80', bond: '20', cash: '0' }, asset_mix_as_of: '2026-06-30' });
    expect(accountFactsForm({ ...stored, tax_treatment: 'bogus' }, null)).toMatchObject({ tax_treatment: 'unset', owner_person: 'none' });
  });

  it('sends only the group that changed, each whole', () => {
    const initial = accountFactsForm(stored, SAM);
    expect(accountFactsBody(initial, initial, 'roth', personId)).toBeNull();
    expect(accountFactsChanged(initial, initial)).toBe(false);
    const treated = { ...initial, tax_treatment: 'traditional' as const };
    expect(accountFactsBody(treated, initial, 'roth', personId)).toEqual({ tax_treatment: 'traditional', owner_person_id: 1, tax_split: null, tax_split_as_of: null });
    const lookThrough = { ...initial, use_look_through: true };
    expect(accountFactsBody(lookThrough, initial, 'roth', personId)).toEqual({ asset_mix: { stock: 80, bond: 20, cash: 0 }, asset_mix_as_of: '2026-06-30', use_look_through: true });
  });

  it('asks a mixed account for its split and its date, and a mix for its date', () => {
    const initial = accountFactsForm(stored, null);
    const mixed = { ...initial, tax_treatment: 'mixed' as const };
    expect(accountFactsProblem(mixed, 'roth')?.field).toBe('tax_split');
    const split = { ...mixed, tax_split: { ...mixed.tax_split, traditional: '60', roth: '40' } };
    expect(accountFactsProblem(split, 'roth')?.field).toBe('tax_split_as_of');
    expect(accountFactsProblem({ ...split, tax_split_as_of: '2026-01-31' }, 'roth')).toBeNull();
    expect(accountFactsProblem({ ...initial, asset_mix_as_of: '' }, 'roth')?.field).toBe('asset_mix_as_of');
    expect(accountFactsBody({ ...split, tax_split_as_of: '2026-01-31' }, initial, 'roth', personId)).toMatchObject({ tax_treatment: 'mixed', tax_split: { traditional: 60, roth: 40 }, tax_split_as_of: '2026-01-31' });
  });
});
