import { describe, it, expect } from 'vitest';
import { callToolValidated, makeFetchStub } from './harness.js';

const FILING = '019a3b2c-1d2e-7f00-8a00-0000000000aa';
const FORM = '019a3b2c-1d2e-7f00-8a00-0000000000bb';

/**
 * delete_tax_filing once took one form off by its form_uuid. An argument its schema doesn't name is
 * dropped before the handler, so a client that still sends one would delete the whole year.
 */
describe('delete_tax_filing given a form', () => {
  it.each([FORM, 'the 1098', null])('deletes nothing for form_uuid %s, and names remove_tax_form', async (form) => {
    const stub = makeFetchStub();
    const result = await callToolValidated(stub.fetchImpl, 'delete_tax_filing', { uuid: FILING, form_uuid: form });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('remove_tax_form');
    expect(stub.calls).toHaveLength(0);
  });
});
