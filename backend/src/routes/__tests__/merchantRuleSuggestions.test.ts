import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import express, { Express } from 'express';
import { merchantRuleMatchesResponseSchema, merchantRuleSuggestionsResponseSchema } from '@nuggets/shared';
import { createMerchantsRoutes } from '../merchants.js';
import { RULE_SUGGESTION_LIMITS, TRIM_CODES } from '../../services/merchants/ruleSuggestions.js';
import { inTransaction } from '../../test/inTransaction.js';
import { resetUserRegex } from '../../utils/userRegex.js';
import globalPool from '../../db.js';
import { withTenant } from '../../db/withTenant.js';
import { ImportService } from '../../services/ImportService.js';
import type { MerchantMatcher } from '../../services/import/MerchantMatcher.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * Suggested merchant rules (GET /merchants/:uuid/rule-suggestions) and the count of a rule not
 * saved yet (GET /merchants/rule-matches): a count is what the rule, once saved, matches in the
 * rule preview; another merchant's transactions are counted apart, never as the merchant's to
 * take; another ledger's are never counted; and every list is bounded. Made-up payees.
 */
describe('merchant rule suggestions and counts', () => {
  let tenant: TestTenant;
  let other: TestTenant;
  let app: Express;
  let accountId: number;

  const q = (text: string, params: unknown[] = []) => tenant.pool.query(text, params);
  const merchant = async (name: string, pool = tenant.pool) =>
    (await pool.query(`INSERT INTO merchants (name) VALUES ($1) RETURNING id, uuid`, [name])).rows[0] as { id: number; uuid: string };
  /** An imported transaction `daysAgo` days before the household's today. */
  const imported = async (payee: string | null, opts: { merchantId?: number | null; daysAgo?: number; description?: string; isImport?: boolean } = {}) =>
    (
      await q(
        `INSERT INTO transactions (account_id, type, amount, transaction_date, description, import_payee, merchant_id, is_import)
         VALUES ($1, 'expense', -12.34, app_today() - $2::int, $3, $4, $5, $6) RETURNING id, uuid`,
        [accountId, opts.daysAgo ?? 5, opts.description ?? 'BANK DESCRIPTION', payee, opts.merchantId ?? null, opts.isImport ?? true]
      )
    ).rows[0] as { id: number; uuid: string };

  const suggestionsFor = async (uuid: string) =>
    merchantRuleSuggestionsResponseSchema.parse((await request(app).get(`/api/merchants/${uuid}/rule-suggestions`).expect(200)).body);
  const countOf = async (query: Record<string, string>) => {
    const res = await request(app).get('/api/merchants/rule-matches').query(query);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return merchantRuleMatchesResponseSchema.parse(res.body);
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Merchant rule suggestions');
    other = await createTestTenant('Merchant rule suggestions, other ledger');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/merchants', createMerchantsRoutes());
    accountId = (
      await q(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`)
    ).rows[0].id;

    // The other ledger has transactions the same rules would match, without a merchant.
    const otherAccount = (
      await other.pool.query(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`)
    ).rows[0].id;
    await other.pool.query(
      `INSERT INTO transactions (account_id, type, amount, transaction_date, description, import_payee, is_import)
       SELECT $1, 'expense', -1, app_today() - 3, 'x', 'SAMPLE HARDWARE #' || n, true FROM generate_series(1, 7) n`,
      [otherAccount]
    );
  });

  afterAll(async () => {
    await resetUserRegex();
    await Promise.all([tenant?.cleanup(), other?.cleanup()]);
  });

  beforeEach(async () => {
    await q('DELETE FROM transactions');
    await q('DELETE FROM merchant_matching_rules');
    await q('DELETE FROM merchants');
  });

  it('suggests the name’s words from unmatched imports, counted as the saved rule’s preview matches them', async () => {
    const hardware = await merchant('Sample Hardware');
    const outlet = await merchant('Sample Hardware Outlet');
    const a = await imported('SAMPLE HARDWARE ' + '#' + '4821 SPRINGFIELD IL');
    const b = await imported('THE SAMPLE HARDWARE 0456 DECATUR');
    const c = await imported(null, { description: 'SQ *SAMPLE HARDWARE 77' }); // no payee: the description
    await imported('CORNER MARKET 11/02'); // doesn't resemble the name
    const assigned = await imported('SAMPLE HARDWARE OUTLET 9', { merchantId: outlet.id });
    const mine = await imported('SAMPLE HARDWARE #1', { merchantId: hardware.id });

    const answer = await suggestionsFor(hardware.uuid);
    expect(answer.scanned).toBe(4);
    expect(answer.scanLimited).toBe(false);
    expect(answer.suggestions).toHaveLength(1);
    const [suggestion] = answer.suggestions;
    expect(suggestion).toMatchObject({
      method: 'contains',
      matching_text: 'SAMPLE HARDWARE',
      unmatchedCount: 3,
      thisMerchantCount: 1,
      otherMerchantCount: 1,
      otherMerchants: [{ uuid: outlet.uuid, name: 'Sample Hardware Outlet', count: 1 }],
    });
    expect(suggestion.examples.map((e) => e.id).sort()).toEqual([a.id, b.id, c.id].sort());
    expect(suggestion.examples.map((e) => e.bank_text)).toContain('SQ *SAMPLE HARDWARE 77');

    // The count route says the same, and lists the ids to apply: only those without a merchant.
    const counted = await countOf({ method: 'contains', text: 'SAMPLE HARDWARE', merchant_uuid: hardware.uuid });
    expect(counted.unmatchedCount).toBe(3);
    expect(counted.otherMerchantCount).toBe(1);
    expect([...counted.unmatchedIds].sort()).toEqual([a.id, b.id, c.id].sort());
    expect(counted.unmatchedIds).not.toContain(assigned.id);

    // Saved, the rule's preview matches exactly those without a merchant and the other merchant's.
    await request(app).post(`/api/merchants/${hardware.uuid}/rules`).send({ method: 'contains', matching_text: 'SAMPLE HARDWARE' }).expect(201);
    const preview = (await request(app).post(`/api/merchants/${hardware.uuid}/test-rules`).expect(200)).body.matchingTransactions as Array<{ id: number }>;
    expect(preview.map((t) => t.id).sort()).toEqual([a.id, b.id, c.id, assigned.id].sort());
    expect(preview.map((t) => t.id)).not.toContain(mine.id);

    // Once saved, it isn't suggested again.
    expect((await suggestionsFor(hardware.uuid)).suggestions).toEqual([]);
  });

  it('counts every method as the preview does, a LIKE metacharacter as itself', async () => {
    const m = await merchant('Percent Shop');
    const exact = await imported('100% PERCENT SHOP');
    await imported('1000 PERCENT SHOP'); // `%` must not be a wildcard
    await imported('xPERCENT SHOP');
    const methods = [
      { method: 'contains', text: '100% Percent' },
      { method: 'starts_with', text: 'xpercent' },
      { method: 'ends_with', text: 'shop' },
      { method: 'exact', text: '100% percent shop' },
    ];
    for (const { method, text } of methods) {
      const counted = await countOf({ method, text, merchant_uuid: m.uuid });
      const rule = (await request(app).post(`/api/merchants/${m.uuid}/rules`).send({ method, matching_text: text }).expect(201)).body;
      const preview = (await request(app).post(`/api/merchants/${m.uuid}/test-rules`).expect(200)).body.matchingTransactions as Array<{ id: number }>;
      expect([...counted.unmatchedIds].sort(), `${method} ${text}`).toEqual(preview.map((t) => t.id).sort());
      expect(counted.unmatchedCount).toBe(preview.length);
      await request(app).delete(`/api/merchants/rules/${rule.uuid}`).expect(204);
    }
    expect((await countOf({ method: 'contains', text: '100%' })).unmatchedIds).toEqual([exact.id]);
  });

  it('counts only this ledger’s imported transactions of the last twelve months, not split parts', async () => {
    const m = await merchant('Sample Hardware');
    const recent = await imported('SAMPLE HARDWARE #1', { daysAgo: 300 });
    await imported('SAMPLE HARDWARE #2', { daysAgo: 400 }); // older than twelve months
    await imported('SAMPLE HARDWARE #3', { isImport: false }); // entered by hand
    await inTransaction(tenant.pool, async (client) => {
      const parent = (
        await client.query<{ id: number }>(
          `INSERT INTO transactions (account_id, amount, transaction_date, type, import_payee, is_import, is_split_parent)
           VALUES ($1, -10, app_today() - 2, 'expense', 'SAMPLE HARDWARE #4', true, true) RETURNING id`,
          [accountId]
        )
      ).rows[0];
      await client.query(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, import_payee, is_import, parent_transaction_id)
         VALUES ($1, -6, app_today() - 2, 'expense', 'SAMPLE HARDWARE #4', true, $2), ($1, -4, app_today() - 2, 'expense', 'SAMPLE HARDWARE #4', true, $2)`,
        [accountId, parent.id]
      );
    });

    const counted = await countOf({ method: 'contains', text: 'sample hardware' });
    // The recent one and the split's parent; the other ledger's seven never.
    expect(counted.unmatchedCount).toBe(2);
    expect(counted.unmatchedIds).toContain(recent.id);
    expect(counted.since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const suggested = await suggestionsFor(m.uuid);
    expect(suggested.scanned).toBe(2);
    expect(suggested.suggestions[0]?.unmatchedCount).toBe(2);
  });

  it('without a merchant, counts every assigned transaction as another merchant’s', async () => {
    const someone = await merchant('Somebody Else');
    await imported('BLUE KETTLE 1', { merchantId: someone.id });
    await imported('BLUE KETTLE 2');
    const counted = await countOf({ method: 'contains', text: 'Blue Kettle' });
    expect(counted).toMatchObject({ unmatchedCount: 1, thisMerchantCount: 0, otherMerchantCount: 1 });
    expect(counted.otherMerchants).toEqual([{ uuid: someone.uuid, name: 'Somebody Else', count: 1 }]);
  });

  it('lists suggestions that would take no other merchant’s transactions first', async () => {
    const m = await merchant('Corner Kettle Cafe');
    const rival = await merchant('Corner Store');
    // "KETTLE CORNER CAFE" also matches nothing else; "CORNER" alone matches the rival's too.
    for (let i = 0; i < 3; i += 1) await imported(`CORNER ${i}0 SPRINGFIELD`);
    await imported('CORNER STORE 9', { merchantId: rival.id });
    await imported('KETTLE CORNER CAFE 12');
    await imported('KETTLE CORNER CAFE 13');
    const { suggestions } = await suggestionsFor(m.uuid);
    expect(suggestions.map((s) => [s.matching_text, s.otherMerchantCount])).toEqual([
      ['KETTLE CORNER CAFE', 0],
      ['CORNER', 1],
    ]);
  });

  it('bounds what it reads and answers', async () => {
    const m = await merchant('Sample Hardware');
    await q(
      `INSERT INTO transactions (account_id, type, amount, transaction_date, description, import_payee, is_import)
       SELECT $1, 'expense', -1, app_today() - 1, 'x', 'SAMPLE HARDWARE #' || n, true FROM generate_series(1, $2::int) n`,
      [accountId, RULE_SUGGESTION_LIMITS.scan + 5]
    );
    const suggested = await suggestionsFor(m.uuid);
    expect(suggested.scanned).toBe(RULE_SUGGESTION_LIMITS.scan);
    expect(suggested.scanLimited).toBe(true);
    // The count isn't limited to what was read: the database counts every match.
    expect(suggested.suggestions[0]?.unmatchedCount).toBe(RULE_SUGGESTION_LIMITS.scan + 5);
    expect(suggested.suggestions[0]?.examples).toHaveLength(RULE_SUGGESTION_LIMITS.examples);
    const counted = await countOf({ method: 'contains', text: 'SAMPLE HARDWARE' });
    expect(counted.unmatchedIds).toHaveLength(RULE_SUGGESTION_LIMITS.unmatchedIds);
  });

  it('refuses a rule the rule routes would refuse, and a merchant of none of the ledger’s', async () => {
    const missingText = await request(app).get('/api/merchants/rule-matches').query({ method: 'contains' });
    expect(missingText.status).toBe(400);
    const blank = await request(app).get('/api/merchants/rule-matches').query({ method: 'contains', text: '   ' });
    expect(blank.status).toBe(400);
    const badMethod = await request(app).get('/api/merchants/rule-matches').query({ method: 'like', text: 'x' });
    expect(badMethod.status).toBe(400);
    // Not regex: the import runs one in JavaScript, which the database can't count the same way.
    const regex = await request(app).get('/api/merchants/rule-matches').query({ method: 'regex', text: 'sample' });
    expect(regex.status).toBe(400);
    const long = await request(app).get('/api/merchants/rule-matches').query({ method: 'contains', text: 'x'.repeat(201) });
    expect(long.status).toBe(400);
    const twice = await request(app).get('/api/merchants/rule-matches?method=contains&text=a&text=b');
    expect(twice.status).toBe(400);

    const othersMerchant = await merchant('Other ledger merchant', other.pool);
    const notOurs = await request(app).get('/api/merchants/rule-matches').query({ method: 'contains', text: 'x', merchant_uuid: othersMerchant.uuid });
    expect(notOurs.status).toBe(404);
    await request(app).get(`/api/merchants/${othersMerchant.uuid}/rule-suggestions`).expect(404);
    await request(app).get('/api/merchants/not-a-uuid/rule-suggestions').expect(404);
  });

  it('counts the bank text as the import matched it: trimmed, the bank’s description rather than an edited one', async () => {
    const service = new ImportService(globalPool);
    const m = await merchant('Blue Kettle');
    const spaced = await imported(null, { description: '  BLUE KETTLE  ' });
    const edited = await imported(null, { description: 'Coffee with a friend' });
    await q(`UPDATE transactions SET import_description = 'BLUE KETTLE' WHERE id = $1`, [edited.id]);
    const counted = await countOf({ method: 'exact', text: 'BLUE KETTLE' });
    expect([...counted.unmatchedIds].sort()).toEqual([spaced.id, edited.id].sort());
    expect(counted.examples.map((e) => e.bank_text)).toEqual(['BLUE KETTLE', 'BLUE KETTLE']);
    // The import, given that bank text, gives the merchant the same rule's way.
    await request(app).post(`/api/merchants/${m.uuid}/rules`).send({ method: 'exact', matching_text: 'BLUE KETTLE' }).expect(201);
    const matched = await withTenant(tenant.tenantId, () =>
      (service as unknown as { merchants: MerchantMatcher }).merchants.find('  BLUE KETTLE  ', null, true)
    );
    expect(matched).toBe(m.id);
    expect((await countOf({ method: 'ends_with', text: 'kettle' })).unmatchedCount).toBe(2);
  });

  it('trims exactly what the import’s trim() does, any Unicode space included', async () => {
    const trimmed: number[] = [];
    for (let code = 0; code <= 0xffff; code += 1) if (String.fromCharCode(code).trim() === '') trimmed.push(code);
    expect([...TRIM_CODES].sort((a, b) => a - b)).toEqual(trimmed);
    const padded = await imported(null, { description: '\u3000\u2003BLUE KETTLE\u202f\u2028' });
    expect((await countOf({ method: 'exact', text: 'BLUE KETTLE' })).unmatchedIds).toEqual([padded.id]);
  });

  it('applies to only those still without a merchant when asked', async () => {
    const m = await merchant('Sample Hardware');
    const rival = await merchant('Rival Hardware');
    const free = await imported('SAMPLE HARDWARE 1');
    const taken = await imported('SAMPLE HARDWARE 2');
    const { unmatchedIds } = await countOf({ method: 'contains', text: 'SAMPLE HARDWARE', merchant_uuid: m.uuid });
    expect([...unmatchedIds].sort()).toEqual([free.id, taken.id].sort());
    // Given a merchant meanwhile.
    await q('UPDATE transactions SET merchant_id = $1 WHERE id = $2', [rival.id, taken.id]);

    const res = await request(app)
      .post(`/api/merchants/${m.uuid}/apply-rules`)
      .send({ transactionIds: unmatchedIds, onlyWithoutMerchant: true })
      .expect(200);
    expect(res.body).toMatchObject({ updatedCount: 1, skippedAssignedCount: 1 });
    expect(res.body.message).toContain('1 that had a merchant by then was left as it is');
    const merchants = (await q('SELECT id, merchant_id FROM transactions WHERE id = ANY($1) ORDER BY id', [[free.id, taken.id]])).rows;
    expect(merchants).toEqual(
      [{ id: free.id, merchant_id: m.id }, { id: taken.id, merchant_id: rival.id }].sort((x, y) => x.id - y.id)
    );

    // Without the flag, the apply is as before: it takes what it is given.
    const plain = await request(app).post(`/api/merchants/${m.uuid}/apply-rules`).send({ transactionIds: [taken.id] }).expect(200);
    expect(plain.body.updatedCount).toBe(1);
    expect(plain.body).not.toHaveProperty('skippedAssignedCount');
    await request(app).post(`/api/merchants/${m.uuid}/apply-rules`).send({ transactionIds: [free.id], onlyWithoutMerchant: 'yes' }).expect(400);
  });
});
