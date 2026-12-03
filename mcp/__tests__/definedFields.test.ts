import { describe, expect, it } from 'vitest';
import { definedFields } from '../src/tools/helpers.js';

describe('definedFields', () => {
  it('gives each argument given under its API name, in the order the names list them', () => {
    const args = { notes: 'n', isActive: true, parentId: 7 };
    const fields = definedFields(args, { parentId: 'parent_id', isActive: 'is_active', notes: 'notes' });
    // The order is the names', not the arguments': bodies are compared as text.
    expect(JSON.stringify(fields)).toBe('{"parent_id":7,"is_active":true,"notes":"n"}');
  });

  it('leaves out an argument left out or undefined, and sends null, false, 0 and empty text', () => {
    const args: { a?: string | undefined; b?: string | null; c?: boolean; d?: number; e?: string; f?: string } = {
      a: undefined,
      b: null,
      c: false,
      d: 0,
      e: '',
    };
    expect(definedFields(args, { a: 'a', b: 'b', c: 'c', d: 'd', e: 'e', f: 'f' })).toEqual({ b: null, c: false, d: 0, e: '' });
    expect(Object.keys(definedFields(args, { f: 'f', e: 'e', a: 'a', b: 'b' }))).toEqual(['e', 'b']);
  });

  it('takes only the arguments named, and gives an object of its own', () => {
    const args = { uuid: 'u', name: 'n', meta: { confidence: 0.5 } };
    const fields = definedFields(args, { name: 'name', meta: 'meta' });
    expect(fields).toEqual({ name: 'n', meta: { confidence: 0.5 } });
    expect(fields.meta).toBe(args.meta);
    fields.name = 'changed';
    expect(args.name).toBe('n');
    expect(definedFields(args, {})).toEqual({});
  });

  it('keeps the place of a body’s own field when spread after it', () => {
    const body = { name: 'n', ...definedFields({ appliesTo: 'transactions', mode: undefined }, { appliesTo: 'applies_to', mode: 'mode' }), conditions: [] };
    expect(JSON.stringify(body)).toBe('{"name":"n","applies_to":"transactions","conditions":[]}');
  });

  it('refuses a name for an argument the tool doesn’t take, written out or kept in a map', () => {
    const args = { isActive: true, notes: 'n' };
    // @ts-expect-error: isActiv isn't one of the arguments.
    expect(definedFields(args, { isActiv: 'is_active' })).toEqual({});
    const MISSPELT = { notes: 'notes', isActiv: 'is_active' } as const;
    // @ts-expect-error: a map kept in a const is checked too, with a right name beside the wrong one.
    expect(definedFields(args, MISSPELT)).toEqual({ notes: 'n' });
    // @ts-expect-error: and spread into another.
    expect(definedFields(args, { isActive: 'is_active', ...MISSPELT })).toEqual({ is_active: true, notes: 'n' });
    // @ts-expect-error: an API name is text.
    expect(definedFields(args, { isActive: 1 })).toEqual({ 1: true });
    const FIELDS = { notes: 'notes' } as const;
    expect(definedFields(args, { isActive: 'is_active', ...FIELDS })).toEqual({ is_active: true, notes: 'n' });
  });
});
