import { describe, it, expect } from 'vitest';
import { startingBalanceDateControl } from '../DefinitionLock';

/**
 * The starting balance date field follows the server's `starting_balance_date` exactly: off when
 * no date may be set, the clear button as `can_clear` says, and the calendar's first and last
 * days as `earliest` and `latest`, each with the reason.
 */
describe('startingBalanceDateControl', () => {
  it('leaves any date while the usage has not loaded, or the item does not roll over', () => {
    const open = { disabled: false, canClear: true, earliest: null, latest: null, hint: null };
    expect(startingBalanceDateControl(undefined)).toEqual(open);
    expect(startingBalanceDateControl(null)).toEqual(open);
    expect(startingBalanceDateControl({ can_set: true, can_clear: true, earliest: null, latest: null, closed_period_name: null })).toEqual(open);
  });

  it('turns the picker off when no date may be set, keeping the clear button the server allows', () => {
    expect(startingBalanceDateControl({ can_set: false, can_clear: true, earliest: null, latest: null, closed_period_name: 'June 2031' })).toEqual({
      disabled: true,
      canClear: true,
      earliest: null,
      latest: null,
      hint: 'This can’t change while June 2031 is closed: the starting balance stays in the month it is in. The date can still be cleared, which leaves it there.',
    });
    expect(startingBalanceDateControl({ can_set: false, can_clear: false, earliest: null, latest: null, closed_period_name: 'June 2031' })).toMatchObject({
      disabled: true,
      canClear: false,
      hint: 'This can’t change while June 2031 is closed: the starting balance stays in the month it is in.',
    });
  });

  it('offers the days from earliest to latest, and says so', () => {
    expect(startingBalanceDateControl({ can_set: true, can_clear: true, earliest: '2031-07-01', latest: null, closed_period_name: 'June 2031' })).toEqual({
      disabled: false,
      canClear: true,
      earliest: '2031-07-01',
      latest: null,
      hint: 'June 2031 is closed, so a new date can be from Jul 1, 2031 on: the starting balance can’t move across a closed month.',
    });
    expect(startingBalanceDateControl({ can_set: true, can_clear: true, earliest: null, latest: '2031-08-31', closed_period_name: 'September 2031' }).hint).toBe(
      'September 2031 is closed, so a new date can be up to Aug 31, 2031: the starting balance can’t move across a closed month.',
    );
    expect(startingBalanceDateControl({ can_set: true, can_clear: true, earliest: '2031-07-01', latest: '2031-08-31', closed_period_name: 'June 2031' }).hint).toBe(
      'June 2031 is closed, so a new date can be from Jul 1, 2031 to Aug 31, 2031: the starting balance can’t move across a closed month.',
    );
  });
});
