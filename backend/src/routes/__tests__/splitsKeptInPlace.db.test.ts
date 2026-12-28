import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { answerProblem, categoryWriteSchema, tagRuleWriteSchema, transactionWithSplitsResponseSchema, type CategoryWriteInput } from '@nuggets/shared';
import { createBillRoutes } from '../bills.js';
import { createPaychecksRoutes } from '../paychecks.js';
import { createTransactionsRoutes } from '../transactions.js';
import type { TenantRequest } from '../../middleware/tenant.js';
import { withTenant } from '../../db/withTenant.js';
import { CategoryService } from '../../services/categories/CategoryService.js';
import { TagRuleService } from '../../services/tagRules/TagRuleService.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A re-split deleted every split there was and inserted new ones, and an unsplit deletes them all,
 * so what hung off a split went without a word: the bill it paid was unpaid again, one a person had
 * taken it off counted it again, a paycheck lost its deposit, and its notes and own description
 * were gone. Now a re-split names the splits it keeps by uuid and changes them in place. Of one
 * that goes, the notes and paycheck link move to the transaction, as its attachments do
 * (attachmentOwners.db.test.ts); its bill loses the payment only once the request says the person
 * knows.
 */
/** What becomes of each when its split is deleted (deleteSplits). */
const HANGS_OFF_A_SPLIT: Record<string, string> = {
  annotations: 'moves to the transaction',
  conversation_message_links: 'moves to the transaction',
  agent_run_items: 'moves to the transaction',
  attachment_links: 'moves to the transaction',
  paycheck_deposits: 'moves to the transaction',
  bill_occurrence_transactions: 'goes, once the person knows which bill loses a payment',
  tax_payments: 'moves to the transaction, unless it is a payment already',
  taggings: 'goes',
  tag_exclusions: 'goes',
  tag_rule_queue: "goes: the rules' work list, emptied before COMMIT",
  transaction_categories: 'goes',
  transaction_tax_types: 'goes: it says what that split was for taxes',
  transaction_activities: 'goes: a split takes none, and only a row that became one could have it',
  investment_activity_details: 'goes, as its activity type does',
  store_order_charges: 'has none: an order charge links to the transaction, never to a split of it',
  transactions: "a split's parent, or a transfer's other side: a split has neither splits nor one",
};

describe('the splits of a transaction, kept and removed', () => {
  let app: Express;
  let tenant: TestTenant;
  let month: string;
  let day: string;
  let account: Row;
  let other: Row;
  let personId: number;
  let employerId: number;
  let made = 0;
  type Row = { id: number; uuid: string };
  type Split = Row & {
    amount: number;
    description: string;
    budget_item_id: number | null;
    tags: { id: number; name: string }[];
    category_uuid: string | null;
    category_source: string | null;
    category_rule_name: string | null;
  };

  const rowsOf = async <T = Row>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows as T[];
  const one = async <T = Row>(text: string, params: unknown[] = []) => (await rowsOf<T>(text, params))[0]!;
  const inTenant = <T>(fn: () => Promise<T>) => withTenant(tenant.tenantId, fn);

  beforeAll(async () => {
    tenant = await createTestTenant('Splits kept in place');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as TenantRequest).tenant = { id: tenant.tenantId, isAdmin: true };
      next();
    });
    app.use('/api/bills', createBillRoutes());
    app.use('/api/paychecks', createPaychecksRoutes());
    app.use('/api/transactions', createTransactionsRoutes());
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
    month = (await one<{ month: string }>(`SELECT to_char(app_today(), 'YYYY-MM') AS month`)).month;
    day = `${month}-10`;
    account = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
    other = await newItem('Other');
    personId = (await one(`INSERT INTO household_people (name, birth_date, relationship) VALUES ('Person', '1980-01-01', 'self') RETURNING id`)).id;
    employerId = (await one(`INSERT INTO employers (name) VALUES ('Employer') RETURNING id`)).id;
  });
  afterAll(async () => {
    await tenant?.cleanup();
  });

  const newItem = (name: string) => one(`INSERT INTO budget_items (name, expense_type, type) VALUES ($1, 'Expense', 'Monthly') RETURNING id, uuid`, [name]);
  /** A bill of $60 due on `day`. */
  const newBill = (name: string) =>
    one(
      `INSERT INTO budget_items (name, expense_type, type, isbill, recurring_payment, recurring_payment_amount, recurring_payment_frequency, recurring_next_payment_date)
       VALUES ($1, 'Expense', 'Monthly', true, true, 60, 1, $2) RETURNING id, uuid`,
      [name, day]
    );
  const newTransaction = (amount: number, description = 'COMBINED PAYMENT') =>
    one(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, $2, $3, $4, $5) RETURNING id, uuid`, [
      account.id, amount, day, amount < 0 ? 'expense' : 'income', description,
    ]);
  const newPaycheck = () =>
    one(`INSERT INTO paychecks (person_id, employer_id, pay_date, sequence, gross_pay, net_pay) VALUES ($1, $2, $3, $4, 0, 0) RETURNING id, uuid`, [personId, employerId, day, ++made]);
  const newTag = (name: string, parentId: number | null = null) => one(`INSERT INTO tags (name, parent_id) VALUES ($1, $2) RETURNING id, uuid`, [name, parentId]);

  const send = (parent: Row, splits: object[], unlinkBills?: boolean) =>
    request(app).post(`/api/transactions/${parent.uuid}/split`).send({ splits, ...(unlinkBills !== undefined && { unlink_bills: unlinkBills }) });
  const split = async (parent: Row, splits: object[], unlinkBills?: boolean): Promise<Split[]> => {
    const res = await send(parent, splits, unlinkBills);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(answerProblem(transactionWithSplitsResponseSchema, res.body)).toBeNull();
    return res.body.split_children as Split[];
  };
  const splitsOf = async (parent: Row) => (await request(app).get(`/api/transactions/${parent.uuid}`).expect(200)).body.split_children as Split[];
  const unsplit = (parent: Row) => request(app).delete(`/api/transactions/${parent.uuid}/unsplit`).expect(200);

  const occurrence = async (bill: Row) =>
    ((await request(app).get(`/api/bills?month=${month}`).expect(200)).body.occurrences as { uuid: string; status: string; paid: number; bill: { uuid: string } }[]).find(
      (each) => each.bill.uuid === bill.uuid
    )!;
  const payBill = async (bill: Row, payment: Row) =>
    request(app).post(`/api/bills/occurrences/${(await occurrence(bill)).uuid}/payments`).send({ transaction_uuid: payment.uuid }).expect(200);
  const unpayBill = async (bill: Row, payment: Row) => request(app).delete(`/api/bills/occurrences/${(await occurrence(bill)).uuid}/payments/${payment.uuid}`).expect(200);
  const deposit = (paycheck: Row, ...payments: Row[]) =>
    request(app).put(`/api/paychecks/${paycheck.uuid}/deposits`).send({ transaction_uuids: payments.map((each) => each.uuid) }).expect(200);
  const depositsOf = async (paycheck: Row) =>
    ((await request(app).get(`/api/paychecks/${paycheck.uuid}`).expect(200)).body.deposits as { transaction_uuid: string }[]).map((each) => each.transaction_uuid);
  const annotate = async (subject: Row, body: string, parentUuid?: string) =>
    (
      await one(
        `INSERT INTO annotations (subject_type, subject_id, kind, body, parent_id)
         VALUES ('transaction', $1, 'note', $2, (SELECT id FROM annotations WHERE uuid = $3::uuid)) RETURNING id, uuid`,
        [subject.id, body, parentUuid ?? null]
      )
    ).uuid;
  const notesOn = async (subject: Row) =>
    (await rowsOf<{ body: string }>(`SELECT body FROM annotations WHERE subject_type = 'transaction' AND subject_id = $1 ORDER BY id`, [subject.id])).map((each) => each.body);
  const notesField = async (row: Row) => (await one<{ notes: string | null }>('SELECT notes FROM transactions WHERE id = $1', [row.id])).notes;
  const taggingsOf = (row: Row) =>
    rowsOf<{ name: string; type: string }>(
      `SELECT t.name, g.type FROM taggings g JOIN tags t ON t.id = g.tag_id WHERE g.taggable_type = 'transaction' AND g.taggable_id = $1 ORDER BY t.name`,
      [row.id]
    );

  describe('a split the re-split names by its uuid', () => {
    it('stays, with its links, notes, description and tags, when only an amount changes', async () => {
      const linked = await newBill('Internet');
      const excluded = await newBill('Electric');
      const parent = await newTransaction(-120);
      const [first, second] = (await split(parent, [
        { amount: -60, budget_item_id: other.id, description: 'Internet part' },
        { amount: -60, budget_item_id: excluded.id },
      ])) as [Split, Split];
      await payBill(linked, first);
      // Filed under Electric, so it was matched to it; a person took it off.
      expect((await occurrence(excluded)).status).toBe('paid');
      await unpayBill(excluded, second);
      const paycheck = await newPaycheck();
      await deposit(paycheck, first);
      await annotate(first, 'Ask about the modem fee');
      await request(app).put(`/api/transactions/${first.uuid}`).send({ notes: 'Account 12' }).expect(200);
      const file = await one(
        `WITH a AS (INSERT INTO attachments (name, original_filename, safe_filename, file_extension, file_name) VALUES ('a.pdf', 'a.pdf', '', '', '') RETURNING id)
         INSERT INTO attachment_links (attachment_id, transaction_id) SELECT id, $1 FROM a RETURNING attachment_id AS id`,
        [first.id]
      );

      const again = await split(parent, [{ uuid: second.uuid.toUpperCase(), amount: -59 }, { uuid: first.uuid, amount: -61 }]);

      expect(again.map(({ id, uuid, amount, description, budget_item_id }) => ({ id, uuid, amount, description, budget_item_id }))).toEqual([
        { id: first.id, uuid: first.uuid, amount: -61, description: 'Internet part', budget_item_id: other.id },
        { id: second.id, uuid: second.uuid, amount: -59, description: 'COMBINED PAYMENT', budget_item_id: excluded.id },
      ]);
      expect(await occurrence(linked)).toMatchObject({ status: 'paid', paid: 61 });
      expect(await occurrence(excluded)).toMatchObject({ paid: 0 });
      expect(await depositsOf(paycheck)).toEqual([first.uuid]);
      expect(await notesOn(first)).toEqual(['Ask about the modem fee']);
      expect(await notesOn(parent)).toEqual([]);
      expect(await notesField(first)).toBe('Account 12');
      expect(await one('SELECT transaction_id AS id FROM attachment_links WHERE attachment_id = $1', [file.id])).toEqual({ id: first.id });
    });

    it('changes the fields the request has, null clearing one, and leaves the rest', async () => {
      const period = await one(
        `INSERT INTO budget_period (name, month, year, month_number, start_date, end_date) VALUES ('January 2020', 'January', 2020, 1, '2020-01-01', '2020-01-31') RETURNING id, uuid`
      );
      const [from, to] = [await newItem('From'), await newItem('To')];
      const line = async (item: Row) => (await one('INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id', [period.id, item.id])).id;
      const [fromLine, toLine] = [await line(from), await line(to)];
      const spent = async (id: number) => Number((await one<{ s: string }>('SELECT calculate_actual_for_period_item($1) AS s', [id])).s);
      const parent = await newTransaction(-100);
      const [first, second] = (await split(parent, [
        { amount: -70, budget_item_id: from.id, budget_period_id: period.id, description: 'Kept words' },
        { amount: -30, budget_item_id: from.id, budget_period_id: period.id },
      ])) as [Split, Split];
      expect(await spent(fromLine)).toBe(-100);

      // Filed under another item by uuid: its period stays, and its line is worked out again.
      await split(parent, [{ uuid: first.uuid, amount: -70, budget_item_uuid: to.uuid }, { uuid: second.uuid, amount: -30, description: 'New words' }]);
      expect([await spent(fromLine), await spent(toLine)]).toEqual([-30, -70]);
      expect((await splitsOf(parent)).map((each) => each.description)).toEqual(['Kept words', 'New words']);

      await split(parent, [{ uuid: first.uuid, amount: -70, budget_item_uuid: null }, { uuid: second.uuid, amount: -30, budget_item_id: null, budget_period_id: null }]);
      expect([await spent(fromLine), await spent(toLine)]).toEqual([0, 0]);
      expect(await rowsOf('SELECT budget_item_id, budget_period_id, budget_period_item_id FROM transactions WHERE parent_transaction_id = $1 ORDER BY id', [parent.id])).toEqual([
        { budget_item_id: null, budget_period_id: period.id, budget_period_item_id: null },
        { budget_item_id: null, budget_period_id: null, budget_period_item_id: null },
      ]);
    });

    it("takes the transaction's date, merchant and review status, as a new split does", async () => {
      const merchant = await one(`INSERT INTO merchants (name) VALUES ('Corner Market') RETURNING id, uuid`);
      const parent = await newTransaction(-50);
      const [first] = (await split(parent, [{ amount: -20 }, { amount: -30 }])) as [Split, Split];
      await request(app).put(`/api/transactions/${parent.uuid}`).send({ transaction_date: `${month}-12`, merchant_id: merchant.id, review_status: 'reviewed' }).expect(200);
      await split(parent, [{ uuid: first.uuid, amount: -10 }, { amount: -40 }]);
      const own = { date: `${month}-12`, merchant_id: merchant.id, review_status: 'reviewed' };
      expect(await rowsOf('SELECT transaction_date::text AS date, merchant_id, review_status FROM transactions WHERE parent_transaction_id = $1', [parent.id])).toEqual([own, own]);
    });

    it('has the tags listed, by hand, a rule’s staying the rule’s; one left out of the list stays off', async () => {
      const ruled = await newTag('Ruled');
      const [trip, kids] = [await newTag('Trip'), await newTag('Kids')];
      await inTenant(() =>
        new TagRuleService().create(
          tagRuleWriteSchema.parse({ name: 'Tagged', tag_uuid: ruled.uuid, conditions: { field: 'group', conditions: [{ field: 'description', method: 'contains', text: 'tagged split' }] } }),
          tenant.userId
        )
      );
      const parent = await newTransaction(-10, 'TAGGED SPLIT');
      const [first, second] = (await split(parent, [{ amount: -4, tag_ids: [trip.id] }, { amount: -6, tag_uuids: [trip.uuid] }])) as [Split, Split];
      const both = [{ name: 'Ruled', type: 'auto' }, { name: 'Trip', type: 'manual' }];
      expect([await taggingsOf(first), await taggingsOf(second)]).toEqual([both, both]);

      // All of the first's listed, and one more; none of the second's.
      await split(parent, [{ uuid: first.uuid, amount: -4, tag_ids: [ruled.id, trip.id, kids.id] }, { uuid: second.uuid, amount: -6, tag_uuids: [] }]);
      expect(await taggingsOf(first)).toEqual([{ name: 'Kids', type: 'manual' }, ...both]);
      expect(await taggingsOf(second)).toEqual([]);

      // Not listed at all, they stay as they are: the rule doesn't put back what a person took off.
      await split(parent, [{ uuid: first.uuid, amount: -5 }, { uuid: second.uuid, amount: -5, description: 'TAGGED SPLIT again' }]);
      expect(await taggingsOf(first)).toEqual([{ name: 'Kids', type: 'manual' }, ...both]);
      expect(await taggingsOf(second)).toEqual([]);
    });

    it('has one tag of each report: another of it replaces the one there, and two are refused', async () => {
      const root = await newTag('Report');
      await tenant.pool.query('UPDATE tags SET is_report_root = true WHERE id = $1', [root.id]);
      const [needs, wants] = [await newTag('Needs', root.id), await newTag('Wants', root.id)];
      const parent = await newTransaction(-10);
      const [first, second] = (await split(parent, [{ amount: -4, tag_ids: [needs.id] }, { amount: -6 }])) as [Split, Split];
      const refused = await send(parent, [{ uuid: first.uuid, amount: -4, tag_ids: [needs.id, wants.id] }, { uuid: second.uuid, amount: -6 }]);
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe('NAMESPACE_CONFLICT');
      await split(parent, [{ uuid: first.uuid, amount: -4, tag_ids: [wants.id] }, { uuid: second.uuid, amount: -6 }]);
      expect(await taggingsOf(first)).toEqual([{ name: 'Wants', type: 'manual' }]);
      // Replaced, not taken off: a rule may still give it.
      expect(await rowsOf(`SELECT 1 FROM tag_exclusions WHERE taggable_type = 'transaction' AND taggable_id = $1`, [first.id])).toEqual([]);
    });

    it("keeps its category by hand when none is sent, takes another, and with null goes back to the rules'", async () => {
      const categories = new CategoryService();
      const category = (name: string) => inTenant(() => categories.create(categoryWriteSchema.parse({ icon: 'Tag', name, designation: 'expense' }) as CategoryWriteInput));
      const [chosen, changed, ruled] = [await category('Chosen'), await category('Changed'), await category('Ruled')];
      await inTenant(() =>
        new TagRuleService().create(
          tagRuleWriteSchema.parse({ name: 'Categorised', category_uuid: ruled.uuid, conditions: { field: 'group', conditions: [{ field: 'description', method: 'contains', text: 'categorised split' }] } }),
          tenant.userId
        )
      );
      const parent = await newTransaction(-10, 'CATEGORISED SPLIT');
      const [first, second] = (await split(parent, [{ amount: -4, category_uuid: chosen.uuid }, { amount: -6 }])) as [Split, Split];
      const now = async () => (await splitsOf(parent)).map((each) => [each.category_uuid, each.category_source]);
      expect(await now()).toEqual([[chosen.uuid, 'manual'], [ruled.uuid, 'rule']]);
      await split(parent, [{ uuid: first.uuid, amount: -5 }, { uuid: second.uuid, amount: -5 }]);
      expect(await now()).toEqual([[chosen.uuid, 'manual'], [ruled.uuid, 'rule']]);
      await split(parent, [{ uuid: first.uuid, amount: -5, category_uuid: null }, { uuid: second.uuid, amount: -5, category_uuid: changed.uuid }]);
      expect(await now()).toEqual([[ruled.uuid, 'rule'], [changed.uuid, 'manual']]);
    });
  });

  describe('a split that goes', () => {
    it('leaves its notes and paycheck link to the transaction, and takes the rest with it', async () => {
      const parent = await newTransaction(-120);
      await request(app).put(`/api/transactions/${parent.uuid}`).send({ notes: 'Of the whole' }).expect(200);
      const [first, second, third] = (await split(parent, [{ amount: -60 }, { amount: -40 }, { amount: -20 }])) as [Split, Split, Split];
      const question = await annotate(first, 'Why so much?');
      await annotate(first, 'A leak', question);
      await annotate(second, 'Stays here');
      await request(app).put(`/api/transactions/${first.uuid}`).send({ notes: 'Meter 4' }).expect(200);
      await request(app).put(`/api/transactions/${third.uuid}`).send({ notes: 'Meter 5' }).expect(200);
      const paycheck = await newPaycheck();
      await deposit(paycheck, first);

      const [kept, added] = await split(parent, [{ uuid: second.uuid, amount: -50 }, { amount: -70 }]);

      expect(kept!.uuid).toBe(second.uuid);
      expect(await notesOn(parent)).toEqual(['Why so much?', 'A leak']);
      expect(await notesOn(second)).toEqual(['Stays here']);
      expect(await notesField(parent)).toBe('Of the whole\nMeter 4\nMeter 5');
      expect(await notesField(added!)).toBeNull();
      expect(await depositsOf(paycheck)).toEqual([parent.uuid]);
    });

    it('is refused while it pays a bill, named, until the request says the person knows; then the bill loses the payment', async () => {
      const [paid, excluded] = [await newBill('Water'), await newBill('Gas')];
      const parent = await newTransaction(-180);
      const splits = (await split(parent, [{ amount: -60 }, { amount: -60, budget_item_id: excluded.id }, { amount: -60 }])) as [Split, Split, Split];
      await payBill(paid, splits[0]);
      expect((await occurrence(excluded)).status).toBe('paid');
      await unpayBill(excluded, splits[1]);
      await annotate(splits[0], 'Meter 4');

      const without = [{ uuid: splits[2].uuid, amount: -100 }, { amount: -80 }];
      const unsplitting = (query = '') => request(app).delete(`/api/transactions/${parent.uuid}/unsplit${query}`);
      for (const refused of [await send(parent, without), await send(parent, without, false), await unsplitting(), await unsplitting('?unlink_bills=false')]) {
        expect(refused.status).toBe(409);
        // Not the one a person took off its bill.
        expect(refused.body).toMatchObject({ code: 'SPLIT_PAYS_BILL', bills: [{ name: 'Water', due_date: day }] });
        expect(refused.body.message).toContain('Water');
      }
      expect((await splitsOf(parent)).map((each) => [each.uuid, each.amount])).toEqual(splits.map((each) => [each.uuid, -60]));
      expect(await notesOn(splits[0])).toEqual(['Meter 4']);
      expect((await occurrence(paid)).status).toBe('paid');

      // The one that pays it staying, nothing is asked.
      await split(parent, [{ uuid: splits[0].uuid, amount: -60 }, { uuid: splits[2].uuid, amount: -120 }]);
      expect((await occurrence(paid)).status).toBe('paid');

      await split(parent, without, true);
      expect(await occurrence(paid)).toMatchObject({ paid: 0 });
      expect(await rowsOf('SELECT 1 FROM bill_occurrence_transactions l JOIN transactions t ON t.id = l.transaction_id WHERE $1 IN (t.id, t.parent_transaction_id)', [parent.id])).toEqual([]);

      const again = await newTransaction(-60);
      const [whole] = await split(again, [{ amount: -60 }, { amount: 0 }]);
      await payBill(paid, whole!);
      expect((await unsplitting('?unlink_bills=maybe')).status).toBe(400);
      await request(app).delete(`/api/transactions/${again.uuid}/unsplit?unlink_bills=true`).expect(200);
      expect(await occurrence(paid)).toMatchObject({ paid: 0 });
    });

    it('names a due date two of its splits paid once', async () => {
      const bill = await newBill('Phone');
      const parent = await newTransaction(-60);
      for (const part of await split(parent, [{ amount: -20 }, { amount: -40 }])) await payBill(bill, part);
      const refused = await request(app).delete(`/api/transactions/${parent.uuid}/unsplit`);
      expect(refused.body).toMatchObject({ code: 'SPLIT_PAYS_BILL', bills: [{ name: 'Phone', due_date: day }] });
      expect(refused.body.bills).toHaveLength(1);
    });

    // A link put back on one taken off its bill changes the link's row alone, which no lock on the split held off.
    it('loses no payment linked while it is being removed: the link waits, then finds the split gone', async () => {
      const bill = await newBill('Insurance');
      const parent = await newTransaction(-60);
      const [first] = (await split(parent, [{ amount: -50, budget_item_id: bill.id }, { amount: -10 }])) as [Split];
      expect((await occurrence(bill)).paid).toBe(50);
      await unpayBill(bill, first);
      const note = await annotate(first, 'Held');
      const { uuid } = await occurrence(bill);

      // Holds the unsplit between its look at the bills and its delete.
      const holder = await tenant.pool.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM annotations WHERE uuid = $1 FOR UPDATE', [note]);
        const { pid } = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!;
        const waiting = async () =>
          (await one<{ n: number }>(
            `WITH RECURSIVE held AS (
               SELECT pid FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))
               UNION SELECT a.pid FROM pg_stat_activity a JOIN held h ON h.pid = ANY (pg_blocking_pids(a.pid)))
             SELECT count(*)::int AS n FROM held`,
            [pid]
          )).n;
        const removing = unsplit(parent).then((res) => res);
        await vi.waitFor(async () => expect(await waiting()).toBe(1), { timeout: 10_000 });
        let answered = false;
        const linking = request(app).post(`/api/bills/occurrences/${uuid}/payments`).send({ transaction_uuid: first.uuid }).then((res) => {
          answered = true;
          return res;
        });
        await vi.waitFor(async () => expect(answered || (await waiting()) === 2).toBe(true), { timeout: 10_000 });
        await holder.query('COMMIT');
        await removing;
        expect((await linking).status).toBe(404);
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
      expect(await occurrence(bill)).toMatchObject({ paid: 0 });
    });

    it('does the same on an unsplit, once for a paycheck two of them were linked to', async () => {
      const parent = await newTransaction(3000, 'PAYROLL');
      const [first, second] = (await split(parent, [{ amount: 2800 }, { amount: 200 }])) as [Split, Split];
      const [whole, part] = [await newPaycheck(), await newPaycheck()];
      await deposit(whole, first, second);
      await deposit(part, second);
      await annotate(second, 'Expenses paid back');
      await unsplit(parent);
      expect(await depositsOf(whole)).toEqual([parent.uuid]);
      expect(await depositsOf(part)).toEqual([parent.uuid]);
      expect(await notesOn(parent)).toEqual(['Expenses paid back']);
      expect(await notesField(parent)).toBeNull();
    });

    it("doesn't count a paycheck's deposit twice, when a split that stays, or the transaction, is linked to it", async () => {
      const parent = await newTransaction(3000, 'PAYROLL');
      const [first, second] = (await split(parent, [{ amount: 2800 }, { amount: 200 }])) as [Split, Split];
      const [onBoth, onParent] = [await newPaycheck(), await newPaycheck()];
      await deposit(onBoth, first, second);
      await deposit(onParent, first, parent);
      await split(parent, [{ uuid: second.uuid, amount: 100 }, { amount: 2900 }]);
      expect(await depositsOf(onBoth)).toEqual([second.uuid]);
      expect(await depositsOf(onParent)).toEqual([parent.uuid]);
    });
  });

  // A table that starts to point at a transaction gets a decision in deleteSplits, and a line here.
  it('knows every table whose rows go with a deleted transaction', async () => {
    const tables = await rowsOf<{ name: string }>(
      `SELECT DISTINCT conrelid::regclass::text AS name FROM pg_constraint
        WHERE contype = 'f' AND confrelid = 'transactions'::regclass
       UNION
       SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('taggable_id', 'subject_id')
        ORDER BY 1`
    );
    expect(Object.fromEntries(tables.map(({ name }) => [name, HANGS_OFF_A_SPLIT[name] ?? 'not decided in deleteSplits']))).toEqual(HANGS_OFF_A_SPLIT);
  });

  describe('refuses, changing nothing,', () => {
    const unchanged = async (parent: Row, splits: object[], status: number, code: string) => {
      const before = await splitsOf(parent);
      const res = await send(parent, splits);
      expect(res.status, JSON.stringify(res.body)).toBe(status);
      expect(res.body.code).toBe(code);
      expect(await splitsOf(parent)).toEqual(before);
    };

    it('a uuid of no split the transaction has: one gone since, or another transaction’s', async () => {
      const parent = await newTransaction(-10);
      const [first, second] = (await split(parent, [{ amount: -4 }, { amount: -6 }])) as [Split, Split];
      const [theirs] = await split(await newTransaction(-10), [{ amount: -4 }, { amount: -6 }]);
      await unchanged(parent, [{ uuid: first.uuid, amount: -4 }, { uuid: theirs!.uuid, amount: -6 }], 409, 'SPLITS_CHANGED');
      await unchanged(parent, [{ uuid: first.uuid, amount: -4 }, { uuid: parent.uuid, amount: -6 }], 409, 'SPLITS_CHANGED');
      await unsplit(parent);
      await unchanged(parent, [{ uuid: first.uuid, amount: -4 }, { uuid: second.uuid, amount: -6 }], 409, 'SPLITS_CHANGED');
    });

    it('one split listed twice, and text that is no uuid', async () => {
      const parent = await newTransaction(-10);
      const [first] = (await split(parent, [{ amount: -4 }, { amount: -6 }])) as [Split, Split];
      await unchanged(parent, [{ uuid: first.uuid, amount: -4 }, { uuid: first.uuid.toUpperCase(), amount: -6 }], 400, 'VALIDATION_ERROR');
      await unchanged(parent, [{ uuid: 'first', amount: -4 }, { amount: -6 }], 400, 'VALIDATION_ERROR');
    });
  });
});
