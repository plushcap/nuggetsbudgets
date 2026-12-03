import { describe, it, expect } from 'vitest';
import { violates } from '../errors.js';
import { DomainError } from '../../services/domainErrors.js';

/** A Postgres error as pg throws it: a SQLSTATE `code` and, for a constraint, its name. */
const pgError = (code: string, constraint?: string) => Object.assign(new Error('violates a constraint'), { code, ...(constraint === undefined ? {} : { constraint }) });

describe('violates', () => {
  it('tells the kinds of constraint apart by their SQLSTATE', () => {
    expect(violates(pgError('23505', 'k'), 'unique')).toBe(true);
    expect(violates(pgError('23503', 'k'), 'foreignKey')).toBe(true);
    expect(violates(pgError('23514', 'k'), 'check')).toBe(true);
    expect(violates(pgError('23001', 'k'), 'restrict')).toBe(true);
    expect(violates(pgError('23505', 'k'), 'foreignKey')).toBe(false);
    expect(violates(pgError('23503', 'k'), 'restrict')).toBe(false);
  });

  it('matches a constraint by name, or one of several names', () => {
    expect(violates(pgError('23505', 'tags_name_key'), 'unique', 'tags_name_key')).toBe(true);
    expect(violates(pgError('23505', 'tags_name_key'), 'unique', 'tags_uuid_key')).toBe(false);
    expect(violates(pgError('23503', 'b_fkey'), 'foreignKey', ['a_fkey', 'b_fkey'])).toBe(true);
    expect(violates(pgError('23503', 'c_fkey'), 'foreignKey', ['a_fkey', 'b_fkey'])).toBe(false);
    expect(violates(pgError('23503', 'a_fkey'), 'foreignKey', [])).toBe(false);
  });

  it('is false for an error with no constraint name when one is asked for, and for anything else', () => {
    expect(violates(pgError('23505'), 'unique', 'tags_name_key')).toBe(false);
    expect(violates(pgError('23505'), 'unique')).toBe(true);
    expect(violates(pgError('55P03'), 'unique')).toBe(false);
    expect(violates(new DomainError(409, 'RECORD_BUSY', 'Busy'), 'unique')).toBe(false);
    expect(violates(Object.assign(new Error('x'), { code: 23505, constraint: 'k' }), 'unique', 'k')).toBe(false);
    for (const value of [null, undefined, 'duplicate key', 23505]) expect(violates(value, 'unique')).toBe(false);
  });
});
