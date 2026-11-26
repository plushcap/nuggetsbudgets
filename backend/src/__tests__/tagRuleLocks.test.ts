import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { getDirname } from '../utils/esm-compat.js';
import { TAG_RULES_LOCK_CLASS } from '../services/tagRules/locks.js';

/**
 * The tag rule lock's class is written out as a number in the migrations' triggers (they take the
 * lock shared, and the delete trigger whole) and as TAG_RULES_LOCK_CLASS in the code: the two must
 * be one key, or the triggers and the code lock different things (they once did: 1414746700).
 */
describe('the tag rule lock', () => {
  it('is the same number in the triggers as in the code', () => {
    const file = path.join(getDirname(import.meta.url), '../../migrations/20261126040656_tag_rules.sql');
    const [up] = readFileSync(file, 'utf8').split('-- === DOWN ===') as [string];
    const numbers = [...up.matchAll(/pg_(?:try_)?advisory_xact_lock(?:_shared)?\((\d+),/g)].map((match) => Number(match[1]));
    // The three queue triggers (shared) and the delete trigger (whole).
    expect(numbers).toHaveLength(4);
    expect(new Set(numbers)).toEqual(new Set([TAG_RULES_LOCK_CLASS]));
    expect(TAG_RULES_LOCK_CLASS).toBe(0x5447524c);
  });
});
