import { describe, it, expect } from 'vitest';
import type { Transaction } from '../../../services/api';
import { assignToAllTargets } from '../assignToAll';

const tx = (uuid: string, over: Partial<Transaction> = {}) => ({ uuid, type: 'expense', closed_period_name: null, ...over }) as unknown as Transaction;

describe('assignToAllTargets', () => {
  it('files every open transaction', () => {
    expect(assignToAllTargets([tx('a'), tx('b')])).toEqual({ uuids: ['a', 'b'], lockedCount: 0, movesCount: 0, notes: [] });
  });

  it('leaves out a closed period’s transactions and both sides of a savings move, saying so', () => {
    const result = assignToAllTargets([
      tx('a'),
      tx('closed', { closed_period_name: 'October 2026' }),
      tx('out', { type: 'savings move' }),
      tx('in', { type: 'savings move' }),
    ]);
    expect(result.uuids).toEqual(['a']);
    expect(result.notes).toEqual([
      '1 transaction in a closed budget period stays as it is.',
      '2 sides of savings moves stay as they are: only one side of each counts in the budget, so give that side its budget item on its own page.',
    ]);
  });

  it('counts a closed savings move as closed, not twice', () => {
    expect(assignToAllTargets([tx('m', { type: 'savings move', closed_period_name: 'October 2026' })])).toMatchObject({ uuids: [], lockedCount: 1, movesCount: 0 });
  });
});
