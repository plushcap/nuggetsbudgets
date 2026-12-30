import { describe, it, expect, afterEach, vi } from 'vitest';
import { apiError, mockApi } from '../../../test/apiServer';
import { transaction } from '../../../test/fixtures';
import { applyTagsToTransactions, getTransaction } from '../transactions';

const PARENT_UUID = '0190a000-0000-7000-8000-0000000000a1';
const TAG = { id: 1, uuid: '0190a000-0000-7000-8000-0000000000f1', name: 'Trip', color: '#2563eb', icon: null };

/** GET /transactions/:uuid for a split parent: the whole row, and `split` as its one split. */
const splitParent = (split: Record<string, unknown>) => ({
  ...transaction({ id: 7, uuid: PARENT_UUID, amount: '-40.00', is_split_parent: true }),
  tenant_id: 1, account_id: 3, assigned_to: null, notes: null, external_transaction_id: null, external_link: null,
  institution_transaction_status: null, transfer_transaction_id: null, transfer_source_account_id: null,
  budget_matching_confidence: null, budget_matching_method: null, budget_matching_rule_id: null, budget_period_cleared_from: null,
  budget_period_cleared_start: null,
  synced_amount: null, synced_transactiondate: null, synced_category: null, synced_name: null, synced_location: null,
  synced_description: null, is_import: false, import_provider: null, import_transaction_id: null, import_payee: null,
  import_posted_date: null, import_transacted_at: null, import_amount: null, import_description: null,
  import_pending: false, import_imported_at: null, tags: [],
  split_children: [{
    id: 11, uuid: '0190a000-0000-7000-8000-0000000000b1', amount: '-40.00', description: null,
    budget_item_id: null, budget_period_id: null, budget_period_item_id: null, budget_item_name: null,
    budget_item_uuid: null, status: 'cleared', review_status: 'needs review', transaction_date: '2026-10-15', type: 'expense',
    category_uuid: null, category_name: null, category_source: null, category_rule_name: null, ...split,
  }],
});

// The splits' tags are what the split editor starts from, so the answer must have them.
describe('getTransaction', () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads each split's tags", async () => {
    mockApi({ [`GET /transactions/${PARENT_UUID}`]: splitParent({ tags: [TAG] }) });
    const read = await getTransaction(PARENT_UUID);
    expect(read.split_children[0]?.tags).toEqual([TAG]);
    expect(read.split_children[0]?.amount).toBe(-40);
    expect(read.split_children[0]?.review_status).toBe('needs review');
  });

  it('refuses an answer whose split comes without its tags', async () => {
    mockApi({ [`GET /transactions/${PARENT_UUID}`]: splitParent({}) });
    await expect(getTransaction(PARENT_UUID)).rejects.toThrow(/split_children\.0\.tags/);
  });

  it("reads each split's category, and refuses an answer whose split comes without it", async () => {
    const food = { category_uuid: '0190a000-0000-7000-8000-0000000000c1', category_name: 'Expense › Food', category_source: 'manual', category_rule_name: null };
    mockApi({ [`GET /transactions/${PARENT_UUID}`]: splitParent({ tags: [TAG], ...food }) });
    expect((await getTransaction(PARENT_UUID)).split_children[0]).toMatchObject(food);
    vi.unstubAllGlobals();
    mockApi({ [`GET /transactions/${PARENT_UUID}`]: splitParent({ tags: [TAG], category_uuid: undefined }) });
    await expect(getTransaction(PARENT_UUID)).rejects.toThrow(/split_children\.0\.category_uuid/);
  });
});

describe('applyTagsToTransactions', () => {
  afterEach(() => vi.unstubAllGlobals());
  const OTHER_UUID = '0190a000-0000-7000-8000-0000000000a2';
  const OTHER_TAG_UUID = '0190a000-0000-7000-8000-0000000000f2';

  it('sends every transaction and tag in one request, and answers how many were added', async () => {
    const api = mockApi({ 'POST /transactions/bulk/tags': { added: 3 } });
    await expect(applyTagsToTransactions([PARENT_UUID, OTHER_UUID], [TAG.uuid, OTHER_TAG_UUID])).resolves.toEqual({ added: 3 });
    expect(api.unhandled).toEqual([]);
    expect(api.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['POST /transactions/bulk/tags']);
    expect(api.requests[0]?.body).toEqual({ transactionUuids: [PARENT_UUID, OTHER_UUID], tagUuids: [TAG.uuid, OTHER_TAG_UUID] });
  });

  it("rejects with the server's code when a uuid isn't the ledger's", async () => {
    mockApi({ 'POST /transactions/bulk/tags': apiError(400, "tagUuids names a tag that isn't in this tenant", 'INVALID_REFERENCE') });
    await expect(applyTagsToTransactions([PARENT_UUID], [TAG.uuid])).rejects.toMatchObject({ status: 400, code: 'INVALID_REFERENCE' });
  });
});
