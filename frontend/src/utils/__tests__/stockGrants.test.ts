import { describe, expect, it } from 'vitest';
import { stockGrantSchema } from '@nuggets/shared';
import { addUp, grantName, nextVestRow, scheduledShares, sharesKept, stockGrantBody, stockGrantFormFrom, vestsOf } from '../stockGrants';
import { GLBX_STOCK, grant, vest } from '../../test/stockGrantFixtures';

const row = (vest_date: string, shares: string) => ({ uuid: null, vest_date, shares });
const saved = stockGrantSchema.parse(
  grant(1, [vest(1, '2026-05-15', '10', { status: 'vested', shares_withheld: '3.5' }), vest(2, '2027-05-15', '20.5', { value: '2460.10', value_after_withholding: '1883.21' })], { shares: '100', grant_number: 'G-1', notes: 'Joining' }),
);
const other = stockGrantSchema.parse(grant(2, [vest(3, '2027-01-15', '5', { value: '0.20' })], { security: GLBX_STOCK }));

describe('stock grant helpers', () => {
  it('names a grant by its own stock and day', () => {
    expect([grantName(saved), grantName(other)]).toEqual(['ACME grant of May 15, 2025', 'GLBX grant of May 15, 2025']);
  });

  it('orders the upcoming vests of every grant soonest first', () => {
    expect(vestsOf([saved, other], 'upcoming').map((v) => v.vest.vest_date)).toEqual(['2027-01-15', '2027-05-15']);
  });

  it('adds estimates in cents, and has none when one is missing', () => {
    const upcoming = vestsOf([saved, other], 'upcoming');
    expect(addUp(upcoming, 'value')).toBe(2460.3);
    expect(addUp(upcoming, 'value_after_withholding')).toBeNull();
  });

  it('knows the shares kept only once the withheld ones are', () => {
    expect(saved.vests.map(sharesKept)).toEqual([6.5, null]);
  });

  it('round-trips a saved grant through the form, its vests by their uuid', () => {
    expect(stockGrantBody(stockGrantFormFrom(saved))).toEqual({
      person_uuid: saved.person.uuid,
      employer_uuid: saved.employer.uuid,
      security_uuid: saved.security.uuid,
      grant_date: '2025-05-15',
      grant_number: 'G-1',
      shares: '100',
      notes: 'Joining',
      vests: [
        { uuid: saved.vests[0]?.uuid, vest_date: '2026-05-15', shares: '10' },
        { uuid: saved.vests[1]?.uuid, vest_date: '2027-05-15', shares: '20.5' },
      ],
    });
  });

  it('offers the next vest a year after the grant, then six months after the last', () => {
    expect(nextVestRow({ grant_date: '2025-08-31', vests: [] })).toEqual(row('2026-08-31', ''));
    expect(nextVestRow({ grant_date: '2025-08-31', vests: [row('2026-08-31', '12')] })).toEqual(row('2027-02-28', '12'));
    expect(nextVestRow({ grant_date: '', vests: [] })).toEqual(row('', ''));
  });

  it('counts the shares scheduled exactly, and says when they are too many', () => {
    expect(scheduledShares({ shares: '0.3', vests: [row('', '0.1'), row('', '0.2')] })).toEqual({ scheduled: '0.3', left: '0', over: false });
    expect(scheduledShares({ shares: '10', vests: [row('', '12')] })).toEqual({ scheduled: '12', left: '2', over: true });
    expect(scheduledShares({ shares: '10', vests: [row('', '')] })).toBeNull();
  });
});
