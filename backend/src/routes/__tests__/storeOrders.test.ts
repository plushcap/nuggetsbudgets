import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  answerProblem,
  chargeCandidatesSchema,
  missingOrderListSchema,
  paymentCardListSchema,
  storeListSchema,
  storeOrderImportAnswerSchema,
  storeOrderListSchema,
  storeOrderSchema,
  storeSchema,
  transactionOrderSchema,
} from '@nuggets/shared';
import type { z } from 'zod';
import { createStoreOrderRoutes, createStoreRoutes } from '../storeOrders.js';
import { rejectMalformedIds as ids } from '../../middleware/routeParams.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import type { TenantRequest } from '../../middleware/tenant.js';
import { withTenant } from '../../db/withTenant.js';
import { linkChargesByRule } from '../../services/storeOrders/matching.js';
import { MerchantService } from '../../services/merchants/MerchantService.js';
import { BudgetItemArchiveService } from '../../services/budgetItems/BudgetItemArchiveService.js';
import { listTransactions } from '../../services/transactions/list.js';

/**
 * Store orders through their routes (services/storeOrders): an import saved once however often it
 * is sent; the rule that links a charge to its transaction only when there is no doubt; what a
 * person links, unlinks and marks; the lists; and a transaction split by the items it paid for.
 * Made-up orders and figures.
 */

type Ref = { id: number; uuid: string };

function parsed<T extends z.ZodType>(schema: T, res: request.Response): z.infer<T> {
  expect(answerProblem(schema, res.body), JSON.stringify(res.body).slice(0, 500)).toBeNull();
  return schema.parse(res.body);
}
const refusal = (res: request.Response) => [res.status, res.body.code];

describe('store order routes', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let card: Ref;
  let checking: Ref;
  let shop: Ref;
  let store: z.infer<typeof storeSchema>;
  let period: Ref;
  let groceries: Ref;
  let household: Ref;
  let alex: Ref;
  let theirs: Record<'store' | 'order' | 'charge' | 'transaction' | 'budget' | 'merchant' | 'account', Ref>;
  let made = 0;
  const one = async (on: TestTenant, text: string, params: unknown[] = []) => (await on.pool.query(text, params)).rows[0] as Ref;
  const number = () => `NO-${(made += 1)}`;
  const newBudgetItem = async (name: string) => {
    const item = await one(tenant, `INSERT INTO budget_items (name, expense_type, type) VALUES ($1, 'Expense', 'Monthly') RETURNING id, uuid`, [name]);
    await tenant.pool.query('INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2)', [period.id, item.id]);
    return item;
  };
  const transaction = (amount: number, date: string, over: { account?: Ref; merchant?: Ref | null; external?: string } = {}) =>
    one(tenant, `INSERT INTO transactions (account_id, merchant_id, amount, transaction_date, description, type, budget_period_id, external_transaction_id) VALUES ($1, $2, $3, $4, 'SHOP PAYMENT', 'expense', $5, $6) RETURNING id, uuid`, [
      (over.account ?? card).id,
      over.merchant === null ? null : (over.merchant ?? shop).id,
      amount,
      date,
      period.id,
      over.external ?? null,
    ]);
  const post = (orders: object[], store_uuid = store.uuid) => request(app).post('/api/store-orders/import').send({ store_uuid, orders });
  const save = async (...orders: object[]) => parsed(storeOrderImportAnswerSchema, await post(orders));
  const read = async (uuid: string) => parsed(storeOrderSchema, await request(app).get(`/api/store-orders/${uuid}`));
  const list = async (query = '') => parsed(storeOrderListSchema, await request(app).get(`/api/store-orders${query}`));
  const charge = (amount: number, charge_date: string, over: object = {}) => ({ amount, charge_date, payment_method: 'Visa ****4321', ...over });
  /** One order of one charge; answers the order as read. */
  const saveOne = async (order: object) => {
    const answer = await save({ order_number: number(), ...order });
    return read(answer.orders[0]!.uuid);
  };
  const patchCharge = (uuid: string, body: object) => request(app).patch(`/api/store-orders/charges/${uuid}`).send(body);

  beforeAll(async () => {
    tenant = await createTestTenant('store orders');
    other = await createTestTenant('store orders other');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as TenantRequest).tenant = { id: tenant.tenantId, isAdmin: false };
      next();
    });
    app.use('/api/stores', ids(createStoreRoutes()));
    app.use('/api/store-orders', ids(createStoreOrderRoutes()));
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));

    const account = (on: TestTenant, name: string, accountNumber: string | null) =>
      one(on, `INSERT INTO accounts (name, account_type, account_group, type, account_number) VALUES ($1, 'credit_card', 'credit_cards', 'Liability', $2) RETURNING id, uuid`, [name, accountNumber]);
    card = await account(tenant, 'Made-up card', '0000 0000 0000 4321');
    checking = await account(tenant, 'Other card', null);
    shop = await one(tenant, `INSERT INTO merchants (name) VALUES ('Made-up Shop') RETURNING id, uuid`);
    alex = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Alex Example', '1985-04-01', 'self') RETURNING id, uuid`);
    await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Sam Example', '1985-04-01', 'spouse') RETURNING id, uuid`);
    await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Sam Other', '2010-04-01', 'child') RETURNING id, uuid`);
    period = await one(tenant, `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date) VALUES ('March 2026', 'March', 3, 2026, '2026-03-01', '2026-03-31') RETURNING id, uuid`);
    groceries = await newBudgetItem('Groceries');
    household = await newBudgetItem('Household');
    store = parsed(storeSchema, await request(app).post('/api/stores').send({ name: 'Made-up Shop', order_link: 'https://shop.example/orders/{order_number}', merchant_uuids: [shop.uuid] }).expect(201));

    const theirAccount = await account(other, 'Theirs', null);
    const theirStore = await one(other, `INSERT INTO stores (name) VALUES ('Theirs') RETURNING id, uuid`);
    const theirOrder = await one(other, `INSERT INTO store_orders (store_id, order_number) VALUES ($1, 'THEIRS-1') RETURNING id, uuid`, [theirStore.id]);
    theirs = {
      account: theirAccount,
      store: theirStore,
      order: theirOrder,
      charge: await one(other, `INSERT INTO store_order_charges (order_id, charge_date, amount) VALUES ($1, '2026-03-01', -5) RETURNING id, uuid`, [theirOrder.id]),
      transaction: await one(other, `INSERT INTO transactions (account_id, amount, transaction_date, description, type) VALUES ($1, -5, '2026-03-01', 'Theirs', 'expense') RETURNING id, uuid`, [theirAccount.id]),
      budget: await one(other, `INSERT INTO budget_items (name, expense_type, type) VALUES ('Theirs', 'Expense', 'Monthly') RETURNING id, uuid`),
      merchant: await one(other, `INSERT INTO merchants (name) VALUES ('Theirs') RETURNING id, uuid`),
    };
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  describe('stores', () => {
    it('are named once, keep their merchants to themselves, and go only when empty', async () => {
      const mine = await one(tenant, `INSERT INTO merchants (name, created_by_import) VALUES ('Shop Nextdoor', true) RETURNING id, uuid`);
      expect(refusal(await request(app).post('/api/stores').send({ name: 'made-up shop' }))).toEqual([409, 'STORE_NAME_TAKEN']);
      const second = parsed(storeSchema, await request(app).post('/api/stores').send({ name: 'Second', merchant_uuids: [mine.uuid] }).expect(201));
      expect(second).toMatchObject({ order_link: null, order_count: 0, merchants: [{ uuid: mine.uuid, name: 'Shop Nextdoor' }] });
      // A merchant is one store's: the last to name it has it.
      const third = parsed(storeSchema, await request(app).post('/api/stores').send({ name: 'Third', merchant_uuids: [mine.uuid] }).expect(201));
      const { stores } = parsed(storeListSchema, await request(app).get('/api/stores'));
      expect(stores.find((s) => s.uuid === second.uuid)?.merchants).toEqual([]);
      expect(parsed(storeSchema, await request(app).put(`/api/stores/${third.uuid}`).send({ name: 'Third shop' }))).toMatchObject({ name: 'Third shop', merchants: [{ uuid: mine.uuid }] });
      expect(refusal(await request(app).put(`/api/stores/${third.uuid}`).send({ name: 'Second' }))).toEqual([409, 'STORE_NAME_TAKEN']);
      // Not removed as unused while a store has it.
      expect((await withTenant(tenant.tenantId, () => new MerchantService().removeUnused())).map((m) => m.uuid)).not.toContain(mine.uuid);
      await save({ order_number: number() });
      expect(refusal(await request(app).delete(`/api/stores/${store.uuid}`))).toEqual([409, 'STORE_HAS_ORDERS']);
      for (const { uuid } of [second, third]) await request(app).delete(`/api/stores/${uuid}`).expect(200);
      expect(refusal(await request(app).delete(`/api/stores/${third.uuid}`))).toEqual([404, 'STORE_NOT_FOUND']);
    });

    it('take a web address with the number’s place as their link', async () => {
      for (const order_link of ['https://shop.example/orders', 'javascript:alert(1)//{order_number}', 'shop.example/{order_number}'])
        expect((await request(app).post('/api/stores').send({ name: 'Linked', order_link })).status, order_link).toBe(400);
      expect((await saveOne({ order_number: 'A/1 ?' })).link).toBe('https://shop.example/orders/A%2F1%20%3F');
    });
  });

  describe('an import', () => {
    it('saves an order once: sent again it updates what is sent and keeps the rest', async () => {
      const order_number = number();
      const first = await save({
        order_number,
        order_date: '2026-03-02',
        person: 'alex',
        status_text: 'Arriving tomorrow',
        total: 21.5,
        ship_to: 'Alex Example',
        items: [{ name: 'Coffee beans', quantity: 2, unit_price: '7.25' }, { name: 'Sponge', line_total: 5 }],
        charges: [charge(-21.5, '2026-03-02', { pending: true })],
      });
      expect(first).toMatchObject({ created: 1, updated: 0 });
      const { uuid } = first.orders[0]!;
      const before = await read(uuid);
      expect(before).toMatchObject({
        store: { uuid: store.uuid },
        status: 'placed',
        person: { uuid: alex.uuid },
        total: 21.5,
        items: [{ name: 'Coffee beans', quantity: 2, unit_price: 7.25, line_total: null }, { name: 'Sponge', quantity: 1, line_total: 5 }],
        charges: [{ amount: -21.5, pending: true, card_ending: '4321', transaction: null }],
      });
      await request(app).put(`/api/store-orders/${uuid}/item-budgets`).send({ items: [{ item_uuid: before.items[1]!.uuid, budget_item_uuid: household.uuid }] }).expect(200);

      const again = await save({ order_number, status_text: 'Delivered March 4', items: [{ name: 'sponge', line_total: 6 }, { name: 'Tea' }], charges: [charge(-21.5, '2026-03-04')] });
      expect(again).toMatchObject({ created: 0, updated: 1, orders: [{ uuid, result: 'updated' }] });
      const after = await read(uuid);
      expect(after).toMatchObject({ order_date: '2026-03-02', person: { uuid: alex.uuid }, status: 'delivered', total: 21.5, ship_to: 'Alex Example' });
      // The product that stays keeps its row and its budget item; the others are what was sent.
      expect(after.items.map((item) => [item.name, item.budget_item?.uuid])).toEqual([['sponge', household.uuid], ['Tea', undefined]]);
      expect(after.items[0]!.uuid).toBe(before.items[1]!.uuid);
      // The pending charge posted: the same one, on its new day.
      expect(after.charges.map((c) => [c.uuid, c.charge_date, c.pending])).toEqual([[before.charges[0]!.uuid, '2026-03-04', false]]);

      // An empty list says nothing was read; null clears a field.
      await save({ order_number, items: [], charges: [], ship_to: null, person: null });
      expect(await read(uuid)).toMatchObject({ items: [{ name: 'sponge' }, { name: 'Tea' }], charges: [{ amount: -21.5 }], ship_to: null, person: null, status: 'delivered' });
    });

    it('keeps two charges alike, sent together or again, and adds a new one', async () => {
      const order_number = number();
      const twice = [charge(-9.99, '2026-03-05'), charge(-9.99, '2026-03-05')];
      await save({ order_number, charges: twice });
      const { orders } = await save({ order_number, charges: [...twice, charge(4, '2026-03-09')] });
      expect(orders[0]!.charges.map((c) => c.amount)).toEqual([-9.99, -9.99, 4]);
    });

    it('changes nothing when an older copy is sent again: a pending charge that has posted since, however late', async () => {
      const older = { order_number: number(), charges: [charge(-3.21, '2026-02-01', { payment_method: 'Visa', card_ending: '4321', pending: true })] };
      await save(older);
      await save({ ...older, charges: [charge(-3.21, '2026-02-03', { payment_method: 'Visa', pending: true })] });
      const paid = await transaction(-3.21, '2026-02-12');
      const posted = { ...older, charges: [charge(-3.21, '2026-02-12', { payment_method: 'Visa' })] };
      const [order] = (await save(posted)).orders;
      expect(order!.charges).toMatchObject([{ charge_date: '2026-02-12', pending: false, card_ending: '4321', transaction: { uuid: paid.uuid } }]);
      await patchCharge(order!.charges[0]!.uuid, { transaction_uuid: null }).expect(200);
      const unlinked = (await read(order!.uuid)).charges;
      for (const again of [older, posted, { ...older, charges: [charge(-3.21, '2026-02-12', { pending: true })] }]) expect((await save(again)).orders[0]!.charges).toEqual(unlinked);
      // Another at the same price, pending on a day that one wasn't, is its own.
      expect((await save({ ...older, charges: [charge(-3.21, '2026-02-10', { pending: true })] })).orders[0]!.charges).toHaveLength(2);

      // Posted on an earlier day than it was pending on.
      const early = { order_number: number(), charges: [charge(-3.22, '2026-02-03', { pending: true })] };
      await save(early);
      await save({ ...early, charges: [charge(-3.22, '2026-02-01')] });
      expect((await save(early)).orders[0]!.charges).toMatchObject([{ charge_date: '2026-02-01', pending: false }]);
    });

    it('changes nothing when any earlier request of charges alike is sent again, and keeps each at its transaction', async () => {
      const days = (sent: string) => sent.split(' ').map((one) => charge(-10.11, `2026-02-${one.slice(1)}`, { pending: one[0] === 'P' }));
      for (const requests of [['P10 P11', 'P13 X13', 'P11 P10'], ['P11 X09', 'X09 X09', 'P11 X09']]) {
        const order_number = number();
        for (const sent of requests) await save({ order_number, charges: days(sent) });
        expect((await save({ order_number, charges: days(requests[0]!) })).orders[0]!.charges, requests.join(', ')).toHaveLength(2);
      }
      const order = await saveOne({ charges: [charge(-10.13, '2026-02-01', { pending: true }), charge(-10.13, '2026-02-03', { pending: true })] });
      const paid = [await transaction(-10.13, '2026-02-01'), await transaction(-10.13, '2026-02-03')];
      for (const [i, one] of order.charges.entries()) await patchCharge(one.uuid, { transaction_uuid: paid[i]!.uuid }).expect(200);
      const after = (await save({ order_number: order.order_number, charges: [charge(-10.13, '2026-02-05'), charge(-10.13, '2026-02-02')] })).orders[0]!.charges;
      expect(after.map((c) => [c.charge_date, c.transaction?.uuid])).toEqual([['2026-02-02', paid[0]!.uuid], ['2026-02-05', paid[1]!.uuid]]);
    });

    it('tells a posted charge and a pending one of a day apart, in any order, and follows a corrected payment method', async () => {
      const [posted, pending] = [charge(-9.99, '2026-02-02', { payment_method: 'Visa 4321' }), charge(-9.99, '2026-02-02', { payment_method: 'Visa 1212', pending: true })];
      const order = { order_number: number(), charges: [posted, pending] };
      const first = (await save(order)).orders[0]!.charges;
      expect((await save({ ...order, charges: [pending, posted] })).orders[0]!.charges).toEqual(first);
      const gift = (await save({ ...order, charges: [{ ...posted, payment_method: 'Gift card' }] })).orders[0]!.charges;
      expect(gift.map((c) => [c.payment_method, c.card_ending])).toEqual([['Gift card', null], ['Visa 1212', '1212']]);
    });

    it('keeps each of two products of one name at its budget item, prices not sent, and what a person said of a charge', async () => {
      const socks = [{ name: 'Sock', unit_price: 5, line_total: 5 }, { name: 'Sock', unit_price: 10, line_total: 10 }];
      const order = await saveOne({ items: socks, charges: [charge(-15.15, '2026-03-02')] });
      const budgets = [groceries.uuid, household.uuid];
      await request(app).put(`/api/store-orders/${order.uuid}/item-budgets`).send({ items: order.items.map((item, i) => ({ item_uuid: item.uuid, budget_item_uuid: budgets[i] })) }).expect(200);
      await patchCharge(order.charges[0]!.uuid, { paid_elsewhere: true }).expect(200);
      await save({ order_number: order.order_number, items: [{ name: 'Sock', line_total: 10 }, { name: 'Sock', line_total: 5 }], charges: [charge(-15.15, '2026-03-02', { paid_elsewhere: false })] });
      const after = await read(order.uuid);
      expect(after.items.map((i) => [i.line_total, i.budget_item?.uuid])).toEqual([[10, household.uuid], [5, groceries.uuid]]);
      expect(after.charges[0]!.paid_elsewhere).toBe(true);
      await save({ order_number: order.order_number, items: [{ name: 'sock' }, { name: 'sock' }] });
      expect((await read(order.uuid)).items.map((i) => i.line_total)).toEqual([10, 5]);
      // A price sent is what it costs now: none of the old ones stays beside it.
      await save({ order_number: order.order_number, items: [{ name: 'Sock', quantity: 3, unit_price: 2 }] });
      expect((await read(order.uuid)).items).toMatchObject([{ quantity: 3, unit_price: 2, line_total: null }]);
    });

    it('refuses a person it can’t tell, another’s store, and an order sent twice', async () => {
      const order_number = number();
      for (const person of ['Nobody', 'Sam']) expect(refusal(await post([{ order_number, person }])), person).toEqual([400, 'UNKNOWN_PERSON']);
      expect((await saveOne({ order_number, person: 'Sam Other' })).person?.name).toBe('Sam Other');
      expect(refusal(await post([{ order_number }], theirs.store.uuid))).toEqual([404, 'STORE_NOT_FOUND']);
      expect((await post([{ order_number }, { order_number }])).status).toBe(400);
      expect((await post([{ order_number, charges: [charge(0, '2026-03-01')] }])).status).toBe(400);
      expect((await post([{ order_number, charges: [charge(1.005, '2026-03-01')] }])).status).toBe(400);
    });
  });

  describe('the matching rule', () => {
    it('links the one transaction of the amount, on the card, near the day, at the store', async () => {
      const paid = await transaction(-31.01, '2026-03-12');
      await transaction(-31.01, '2026-03-20'); // too far
      await transaction(-31.01, '2026-03-12', { account: checking }); // another card
      await transaction(-31.01, '2026-03-12', { merchant: null }); // no merchant of the store
      const order = await saveOne({ charges: [charge(-31.01, '2026-03-10')] });
      expect(order.charges[0]).toMatchObject({ link_method: 'rule', transaction: { uuid: paid.uuid, amount: -31.01, account_name: 'Made-up card', merchant_name: 'Made-up Shop' } });
    });

    it('leaves two that fit, either way, to a person', async () => {
      await transaction(-32, '2026-03-12');
      await transaction(-32, '2026-03-13');
      expect((await saveOne({ charges: [charge(-32, '2026-03-12')] })).charges[0]!.transaction).toBeNull();
      const single = await transaction(-33, '2026-03-12');
      const { linked, orders } = await save({ order_number: number(), charges: [charge(-33, '2026-03-12')] }, { order_number: number(), charges: [charge(-33, '2026-03-13')] });
      expect(linked).toBe(0);
      // A person picks one; the other has nothing left that fits.
      const picked = parsed(storeOrderSchema, await patchCharge(orders[0]!.charges[0]!.uuid, { transaction_uuid: single.uuid }).expect(200));
      expect(picked.charges[0]).toMatchObject({ link_method: 'person', transaction: { uuid: single.uuid } });
      expect(refusal(await patchCharge(orders[1]!.charges[0]!.uuid, { transaction_uuid: single.uuid }))).toEqual([409, 'TRANSACTION_HAS_ORDER']);
    });

    it('takes any account for a charge the store shows no card for, still only where one fits', async () => {
      const paid = await transaction(-44, '2026-03-12', { account: checking });
      const bare = (amount: number) => ({ charges: [charge(amount, '2026-03-12', { payment_method: null })] });
      expect((await saveOne(bare(-44))).charges[0]).toMatchObject({ link_method: 'rule', transaction: { uuid: paid.uuid } });
      await transaction(-45, '2026-03-12', { account: checking });
      await transaction(-45, '2026-03-12');
      expect((await saveOne(bare(-45))).charges[0]!.transaction).toBeNull();
    });

    it('leaves a transaction to a person while an order on a card nobody has said may be its', async () => {
      const paid = await transaction(-47, '2026-03-12', { account: checking });
      const { orders } = await save(
        { order_number: number(), charges: [charge(-47, '2026-03-12', { payment_method: 'Visa 7001' })] },
        { order_number: number(), charges: [charge(-47, '2026-03-13', { payment_method: null })] },
      );
      expect(orders.map((o) => o.charges[0]!.transaction)).toEqual([null, null]);
      // The bare one paid elsewhere: the other fits alone, but its card is still not known.
      await patchCharge(orders[1]!.charges[0]!.uuid, { paid_elsewhere: true }).expect(200);
      await withTenant(tenant.tenantId, () => linkChargesByRule());
      expect((await read(orders[0]!.uuid)).charges[0]!.transaction).toBeNull();
      await request(app).put('/api/store-orders/cards').send({ ending: '7001', kept: 'account', account_uuid: checking.uuid }).expect(200);
      expect((await read(orders[0]!.uuid)).charges[0]!.transaction?.uuid).toBe(paid.uuid);
    });

    it('takes an ending two accounts’ numbers share as nobody’s until a person says', async () => {
      const [a, b] = await Promise.all(['Twin A', 'Twin B'].map((name) => one(tenant, `INSERT INTO accounts (name, account_type, account_group, type, account_number) VALUES ($1, 'credit_card', 'credit_cards', 'Liability', 'XX7002') RETURNING id, uuid`, [name])));
      const onA = await transaction(-48, '2026-03-12', { account: a! });
      const order = await saveOne({ charges: [charge(-48, '2026-03-12', { payment_method: 'Visa 7002' })] });
      expect(order.charges[0]!.transaction).toBeNull();
      const { cards } = parsed(paymentCardListSchema, await request(app).put('/api/store-orders/cards').send({ ending: '7002', kept: 'account', account_uuid: b!.uuid }).expect(200));
      expect(cards.find((c) => c.ending === '7002')).toMatchObject({ kept: 'account', account: { uuid: b!.uuid } });
      expect((await read(order.uuid)).charges[0]!.transaction).toBeNull();
      await request(app).put('/api/store-orders/cards').send({ ending: '7002', kept: 'account', account_uuid: a!.uuid }).expect(200);
      expect((await read(order.uuid)).charges[0]!.transaction?.uuid).toBe(onA.uuid);
    });

    it('takes a number as its own store’s only', async () => {
      const elsewhere = await one(tenant, `INSERT INTO merchants (name) VALUES ('Corner Shop') RETURNING id, uuid`);
      const second = parsed(storeSchema, await request(app).post('/api/stores').send({ name: 'Corner Shop', merchant_uuids: [elsewhere.uuid] }).expect(201));
      const order_number = number();
      // The second store's transaction carries a number the first store has too.
      const theirsToo = await transaction(-46, '2026-03-12', { merchant: elsewhere, external: order_number });
      expect((await saveOne({ order_number, charges: [charge(-46, '2026-03-12')] })).charges[0]!.transaction).toBeNull();
      const { orders } = parsed(storeOrderImportAnswerSchema, await post([{ order_number: number(), charges: [charge(-46, '2026-03-12')] }], second.uuid));
      expect(orders[0]!.charges[0]!.transaction?.uuid).toBe(theirsToo.uuid);
    });

    it('trusts the order’s number on a transaction, and never gives that one to another order', async () => {
      const order_number = number();
      const far = await transaction(-34, '2026-01-02', { account: checking, merchant: null, external: order_number });
      expect((await saveOne({ order_number, charges: [charge(-34, '2026-03-12', { payment_method: null })] })).charges[0]!.transaction?.uuid).toBe(far.uuid);
      const numbered = number();
      await save({ order_number: numbered });
      await transaction(-35, '2026-03-12', { external: numbered });
      expect((await saveOne({ charges: [charge(-35, '2026-03-12')] })).charges[0]!.transaction).toBeNull();
    });

    it('runs when a transaction came later, a card is said, or a store gets its merchant', async () => {
      const waiting = await saveOne({ charges: [charge(-36, '2026-03-12')] });
      const late = await transaction(-36, '2026-03-14');
      await withTenant(tenant.tenantId, () => linkChargesByRule());
      expect((await read(waiting.uuid)).charges[0]!.transaction?.uuid).toBe(late.uuid);

      const onOther = await transaction(-37, '2026-03-12', { account: checking });
      const unknown = await saveOne({ charges: [charge(-37, '2026-03-12', { payment_method: 'Visa 8765' })] });
      expect(unknown.charges[0]!.transaction).toBeNull();
      const cards = parsed(paymentCardListSchema, await request(app).get('/api/store-orders/cards'));
      expect(cards.cards.find((c) => c.ending === '8765')).toMatchObject({ kept: 'unknown', account: null, charge_count: 1 });
      expect(cards.cards.find((c) => c.ending === '4321')).toMatchObject({ kept: 'account', account: { uuid: card.uuid }, from_account_number: true });
      await request(app).put('/api/store-orders/cards').send({ ending: '8765', kept: 'account', account_uuid: checking.uuid }).expect(200);
      expect((await read(unknown.uuid)).charges[0]!.transaction?.uuid).toBe(onOther.uuid);

      const later = await one(tenant, `INSERT INTO merchants (name) VALUES ('Shop Marketplace') RETURNING id, uuid`);
      const there = await transaction(-38, '2026-03-12', { merchant: later });
      const order = await saveOne({ charges: [charge(-38, '2026-03-12')] });
      expect(order.charges[0]!.transaction).toBeNull();
      await request(app).put(`/api/stores/${store.uuid}`).send({ merchant_uuids: [shop.uuid, later.uuid] }).expect(200);
      expect((await read(order.uuid)).charges[0]!.transaction?.uuid).toBe(there.uuid);
    });

    it('leaves alone a charge a person unlinked, and one paid with something not kept here', async () => {
      await transaction(-39, '2026-03-12');
      const order = await saveOne({ charges: [charge(-39, '2026-03-12')] });
      const { uuid } = order.charges[0]!;
      expect(order.charges[0]!.link_method).toBe('rule');
      const unlinked = parsed(storeOrderSchema, await patchCharge(uuid, { transaction_uuid: null }).expect(200));
      expect(unlinked.charges[0]).toMatchObject({ transaction: null, link_method: null, paid_elsewhere: false });
      await save({ order_number: order.order_number, charges: [charge(-39, '2026-03-12')] });
      expect((await read(order.uuid)).charges[0]!.transaction).toBeNull();
      // Marked paid elsewhere and back, it is still the person's to link.
      await patchCharge(uuid, { paid_elsewhere: true }).expect(200);
      await patchCharge(uuid, { paid_elsewhere: false }).expect(200);
      await withTenant(tenant.tenantId, () => linkChargesByRule());
      expect((await read(order.uuid)).charges[0]!.transaction).toBeNull();

      await request(app).put('/api/store-orders/cards').send({ ending: '1111', kept: 'elsewhere' }).expect(200);
      await transaction(-40, '2026-03-12');
      const gift = await saveOne({ charges: [charge(-40, '2026-03-12', { paid_elsewhere: true }), charge(-41, '2026-03-12', { payment_method: 'Card 1111' })] });
      expect(gift.charges.map((c) => [c.paid_elsewhere, c.transaction])).toEqual([[true, null], [true, null]]);
      expect((await list('?view=needs_transaction&limit=100')).orders.map((o) => o.uuid)).not.toContain(gift.uuid);
      // Taken back, the rule may find it.
      await patchCharge(gift.charges[0]!.uuid, { paid_elsewhere: false }).expect(200);
      await withTenant(tenant.tenantId, () => linkChargesByRule());
      expect((await read(gift.uuid)).charges[0]!.link_method).toBe('rule');
    });
  });

  describe('a charge', () => {
    it('is offered transactions of its amount, the likeliest first', async () => {
      const far = await transaction(-51, '2026-03-28', { account: checking, merchant: null });
      const near = await transaction(-51, '2026-03-11');
      const alsoNear = await transaction(-51, '2026-03-13');
      await transaction(-51, '2026-01-01');
      await transaction(-51.01, '2026-03-11');
      const order = await saveOne({ charges: [charge(-51, '2026-03-11')] });
      const { candidates } = parsed(chargeCandidatesSchema, await request(app).get(`/api/store-orders/charges/${order.charges[0]!.uuid}/candidates`));
      expect(candidates.map((c) => [c.uuid, c.days_apart, c.same_card, c.store_merchant])).toEqual([[near.uuid, 0, true, true], [alsoNear.uuid, 2, true, true], [far.uuid, 17, false, false]]);
    });

    it('is refused a split’s row and another’s transaction, and deletes without its transaction', async () => {
      const order = await saveOne({ charges: [charge(-52, '2026-03-11'), charge(-1, '2026-03-11')] });
      const [first, second] = order.charges.map((c) => c.uuid);
      const paid = await transaction(-60, '2026-03-11'); // a person may link another amount
      await patchCharge(first!, { transaction_uuid: paid.uuid }).expect(200);
      expect(refusal(await patchCharge(first!, { transaction_uuid: theirs.transaction.uuid }))).toEqual([400, 'INVALID_REFERENCE']);
      expect((await patchCharge(first!, {})).status).toBe(400);
      expect((await patchCharge(first!, { transaction_uuid: paid.uuid, paid_elsewhere: true })).status).toBe(400);
      await request(app).delete(`/api/store-orders/charges/${second}`).expect(200);
      expect((await read(order.uuid)).charges).toHaveLength(1);
      expect(parsed(transactionOrderSchema, await request(app).get(`/api/store-orders/transaction/${paid.uuid}`))).toMatchObject({ order: { uuid: order.uuid }, charge_uuid: first });
      await request(app).delete(`/api/store-orders/${order.uuid}`).expect(200);
      expect((await tenant.pool.query('SELECT 1 FROM transactions WHERE id = $1', [paid.id])).rowCount).toBe(1);
      expect(parsed(transactionOrderSchema, await request(app).get(`/api/store-orders/transaction/${paid.uuid}`))).toEqual({ order: null, charge_uuid: null });
    });
  });

  describe('the lists', () => {
    it('find an order by store, person, status, day, number, product and what it lacks', async () => {
      const order = await saveOne({ order_date: '2026-02-10', person: 'Alex', status: 'refunded', items: [{ name: 'Left-handed 100% spanner' }] });
      const found = async (query: string) => (await list(`?limit=100&${query}`)).orders.some((o) => o.uuid === order.uuid);
      for (const query of [`store=${store.uuid}`, `person=${alex.uuid}`, 'status=refunded', 'date_from=2026-02-10&date_to=2026-02-10', `search=${order.order_number}`, 'search=HANDED%20100%25']) expect(await found(query), query).toBe(true);
      for (const query of [`store=${theirs.store.uuid}`, 'status=placed', 'date_from=2026-02-11', 'search=100_', 'view=no_items', 'view=needs_transaction']) expect(await found(query), query).toBe(false);
      const page = await list('?limit=1&page=2');
      expect(page.orders).toHaveLength(1);
      expect(page.total).toBeGreaterThan(1);
    });

    it('find a transaction by the number and products of its order', async () => {
      const paid = await transaction(-61, '2026-03-12');
      const order = await saveOne({ items: [{ name: 'Glow-in-the-dark kite' }], charges: [charge(-61, '2026-03-12')] });
      for (const search of ['dark KITE', order.order_number]) {
        const { rows } = await withTenant(tenant.tenantId, () => listTransactions({ search }, 100));
        expect(rows.map((t) => t.uuid), search).toContain(paid.uuid);
      }
    });

    it('name the store’s transactions without an order, from its first order on', async () => {
      const early = await transaction(-62, '2020-01-01');
      const missing = await transaction(-62, '2026-03-12');
      const elsewhere = await transaction(-62, '2026-03-12', { merchant: null });
      const uuids = parsed(missingOrderListSchema, await request(app).get(`/api/store-orders/missing?limit=100&store=${store.uuid}`)).transactions.map((t) => t.uuid);
      expect(uuids).toContain(missing.uuid);
      expect(uuids).not.toContain(early.uuid);
      expect(uuids).not.toContain(elsewhere.uuid);

      // A store with no order yet: its last weeks, where to start.
      const start = await one(tenant, `INSERT INTO merchants (name) VALUES ('Start Shop') RETURNING id, uuid`);
      const fresh = parsed(storeSchema, await request(app).post('/api/stores').send({ name: 'Start Shop', merchant_uuids: [start.uuid] }).expect(201));
      const day = (await tenant.pool.query(`SELECT (app_today() - 10)::text AS day`)).rows[0].day as string;
      const recent = await transaction(-63, day, { merchant: start });
      await transaction(-63, '2020-01-01', { merchant: start });
      expect(parsed(missingOrderListSchema, await request(app).get(`/api/store-orders/missing?store=${fresh.uuid}`)).transactions.map((t) => t.uuid)).toEqual([recent.uuid]);
    });
  });

  describe('a split by items', () => {
    const splitsOf = async (uuid: string) =>
      (
        await tenant.pool.query(
          `SELECT s.amount::float AS amount, s.description, b.uuid AS budget, s.budget_period_id AS period FROM transactions s JOIN transactions p ON p.id = s.parent_transaction_id LEFT JOIN budget_items b ON b.id = s.budget_item_id WHERE p.uuid = $1 ORDER BY s.id`,
          [uuid],
        )
      ).rows as { amount: number; description: string; budget: string; period: number }[];
    const split = (charge: string, body: object) => request(app).post(`/api/store-orders/charges/${charge}/split`).send(body);

    it('shares the charge by price, one split a budget item, and offers the same next time', async () => {
      const paid = await transaction(-33.33, '2026-03-15');
      const order = await saveOne({ items: [{ name: 'Rice', line_total: 10 }, { name: 'Mop', line_total: 15 }, { name: 'Beans', quantity: 2, unit_price: 2.5 }], charges: [charge(-33.33, '2026-03-15')] });
      const [rice, mop, beans] = order.items.map((i) => i.uuid);
      const items = [{ item_uuid: rice, budget_item_uuid: groceries.uuid }, { item_uuid: mop, budget_item_uuid: household.uuid }, { item_uuid: beans, budget_item_uuid: groceries.uuid }];
      const charged = order.charges[0]!.uuid;
      const done = parsed(storeOrderSchema, await split(charged, { items }).expect(200));
      expect(done.charges[0]!.transaction?.is_split_parent).toBe(true);
      expect(await splitsOf(paid.uuid)).toEqual([
        { amount: -16.67, description: 'Rice, Beans', budget: groceries.uuid, period: period.id },
        { amount: -16.66, description: 'Mop', budget: household.uuid, period: period.id },
      ]);
      // A split's order is its transaction's.
      const child = (await tenant.pool.query('SELECT uuid FROM transactions WHERE parent_transaction_id = $1 LIMIT 1', [paid.id])).rows[0].uuid as string;
      expect(parsed(transactionOrderSchema, await request(app).get(`/api/store-orders/transaction/${child}`)).order?.uuid).toBe(order.uuid);
      expect(refusal(await patchCharge(charged, { transaction_uuid: child }))).toEqual([400, 'TRANSACTION_IS_A_SPLIT']);

      expect(refusal(await split(charged, { items }))).toEqual([409, 'TRANSACTION_ALREADY_SPLIT']);
      expect(refusal(await split(charged, { items: items.map((i) => ({ ...i, budget_item_uuid: groceries.uuid })), replace: true }))).toEqual([409, 'TRANSACTION_ALREADY_SPLIT']);
      await split(charged, { items: items.slice(0, 2), replace: true }).expect(200);
      expect((await splitsOf(paid.uuid)).map((s) => s.amount)).toEqual([-13.33, -20]);

      const next = await saveOne({ items: [{ name: 'mop' }, { name: 'New thing' }] });
      expect(next.items.map((i) => i.suggested_budget_item?.uuid)).toEqual([household.uuid, undefined]);
    });

    it('files the whole transaction when every item goes one place, and learns from one filed by hand', async () => {
      const paid = await transaction(-12, '2026-03-15');
      const order = await saveOne({ items: [{ name: 'Unpriced soap' }], charges: [charge(-12, '2026-03-15')] });
      const done = parsed(storeOrderSchema, await split(order.charges[0]!.uuid, { items: [{ item_uuid: order.items[0]!.uuid, budget_item_uuid: household.uuid }] }).expect(200));
      expect(done.charges[0]!.transaction).toMatchObject({ uuid: paid.uuid, is_split_parent: false, budget_item: { uuid: household.uuid } });

      const byHand = await transaction(-13, '2026-03-15');
      await tenant.pool.query('UPDATE transactions SET budget_item_id = $1 WHERE id = $2', [groceries.id, byHand.id]);
      await saveOne({ items: [{ name: 'Lone lemon' }], charges: [charge(-13, '2026-03-15')] });
      expect((await saveOne({ items: [{ name: 'lone LEMON' }] })).items[0]!.suggested_budget_item?.uuid).toBe(groceries.uuid);
    });

    it('is refused without a transaction, with a price missing, a share of nothing, or a row not its own', async () => {
      const none = await saveOne({ items: [{ name: 'A', line_total: 1 }], charges: [charge(-14.01, '2026-03-15')] });
      expect(refusal(await split(none.charges[0]!.uuid, { items: [{ item_uuid: none.items[0]!.uuid, budget_item_uuid: household.uuid }] }))).toEqual([409, 'CHARGE_NOT_LINKED']);
      const paid = await transaction(-14, '2026-03-15');
      const order = await saveOne({ items: [{ name: 'Priced', line_total: 14 }, { name: 'Unpriced' }, { name: 'Free', line_total: 0 }], charges: [charge(-14, '2026-03-15')] });
      const [priced, unpriced, free] = order.items.map((i) => i.uuid);
      const both = (second: string | undefined, budget = household.uuid) => ({ items: [{ item_uuid: priced, budget_item_uuid: groceries.uuid }, { item_uuid: second, budget_item_uuid: budget }] });
      const uuid = order.charges[0]!.uuid;
      await tenant.pool.query('UPDATE transactions SET budget_period_id = NULL WHERE id = $1', [paid.id]);
      expect(refusal(await split(uuid, { items: [{ item_uuid: priced, budget_item_uuid: groceries.uuid }] }))).toEqual([409, 'TRANSACTION_WITHOUT_PERIOD']);
      await tenant.pool.query('UPDATE transactions SET budget_period_id = $1 WHERE id = $2', [period.id, paid.id]);
      for (const second of [unpriced, free]) expect(refusal(await split(uuid, both(second)))).toEqual([400, 'ORDER_CANNOT_SPLIT']);
      expect(refusal(await split(uuid, both(none.items[0]!.uuid)))).toEqual([400, 'INVALID_REFERENCE']);
      expect(refusal(await split(uuid, both(free, theirs.budget.uuid)))).toEqual([400, 'INVALID_REFERENCE']);
      // Nothing of a refused one is saved.
      expect((await read(order.uuid)).items.every((i) => i.budget_item === null)).toBe(true);
      expect(await splitsOf(paid.uuid)).toEqual([]);
    });

    it('is refused in a closed month', async () => {
      const closed = await one(tenant, `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date) VALUES ('January 2026', 'January', 1, 2026, '2026-01-01', '2026-01-31') RETURNING id, uuid`);
      const paid = await transaction(-15, '2026-01-15');
      await tenant.pool.query('UPDATE transactions SET budget_period_id = $1 WHERE id = $2', [closed.id, paid.id]);
      await tenant.pool.query('UPDATE budget_period SET closed_at = now() WHERE id = $1', [closed.id]);
      const order = await saveOne({ items: [{ name: 'X', line_total: 1 }, { name: 'Y', line_total: 1 }], charges: [charge(-15, '2026-01-15')] });
      // A link moves no figure, so it is made all the same.
      expect(order.charges[0]!.transaction?.uuid).toBe(paid.uuid);
      const items = order.items.map((i, n) => ({ item_uuid: i.uuid, budget_item_uuid: n ? groceries.uuid : household.uuid }));
      expect(refusal(await split(order.charges[0]!.uuid, { items }))).toEqual([409, 'BUDGET_PERIOD_CLOSED']);
    });
  });

  it('follows a merchant or a budget item merged into another', async () => {
    const [from, into] = [await one(tenant, `INSERT INTO merchants (name) VALUES ('Old Shop') RETURNING id, uuid`), await one(tenant, `INSERT INTO merchants (name) VALUES ('New Shop') RETURNING id, uuid`)];
    await tenant.pool.query('UPDATE merchants SET store_id = (SELECT id FROM stores WHERE uuid = $1) WHERE id = $2', [store.uuid, from.id]);
    await withTenant(tenant.tenantId, () => new MerchantService().merge(from.uuid, into.uuid));
    expect((await one(tenant, 'SELECT store_id AS id, uuid FROM merchants WHERE id = $1', [into.id])).id).not.toBeNull();

    const [old, kept] = [await newBudgetItem('Old'), await newBudgetItem('Kept')];
    const order = await saveOne({ items: [{ name: 'Merged thing' }] });
    await request(app).put(`/api/store-orders/${order.uuid}/item-budgets`).send({ items: [{ item_uuid: order.items[0]!.uuid, budget_item_uuid: old.uuid }] }).expect(200);
    await withTenant(tenant.tenantId, () => new BudgetItemArchiveService().merge(old.uuid, kept.uuid, false, tenant.userId));
    expect((await read(order.uuid)).items[0]!.budget_item?.uuid).toBe(kept.uuid);
  });

  it('reaches nothing of another tenant’s', async () => {
    const nothing = { items: [{ item_uuid: theirs.charge.uuid, budget_item_uuid: groceries.uuid }] };
    const tries: [string, request.Test][] = [
      ['STORE_NOT_FOUND', request(app).put(`/api/stores/${theirs.store.uuid}`).send({ name: 'Mine now' })],
      ['STORE_NOT_FOUND', request(app).delete(`/api/stores/${theirs.store.uuid}`)],
      ['STORE_ORDER_NOT_FOUND', request(app).get(`/api/store-orders/${theirs.order.uuid}`)],
      ['STORE_ORDER_NOT_FOUND', request(app).delete(`/api/store-orders/${theirs.order.uuid}`)],
      ['STORE_ORDER_NOT_FOUND', request(app).put(`/api/store-orders/${theirs.order.uuid}/item-budgets`).send(nothing)],
      ['STORE_ORDER_CHARGE_NOT_FOUND', patchCharge(theirs.charge.uuid, { transaction_uuid: null })],
      ['STORE_ORDER_CHARGE_NOT_FOUND', request(app).delete(`/api/store-orders/charges/${theirs.charge.uuid}`)],
      ['STORE_ORDER_CHARGE_NOT_FOUND', request(app).get(`/api/store-orders/charges/${theirs.charge.uuid}/candidates`)],
      ['STORE_ORDER_CHARGE_NOT_FOUND', request(app).post(`/api/store-orders/charges/${theirs.charge.uuid}/split`).send(nothing)],
    ];
    for (const [code, attempt] of tries) expect(refusal(await attempt)).toEqual([404, code]);
    expect((await request(app).get(`/api/store-orders/transaction/${theirs.transaction.uuid}`)).status).toBe(404);
    expect(refusal(await request(app).put(`/api/stores/${store.uuid}`).send({ merchant_uuids: [theirs.merchant.uuid] }))).toEqual([400, 'INVALID_REFERENCE']);
    expect(refusal(await request(app).put('/api/store-orders/cards').send({ ending: '2222', kept: 'account', account_uuid: theirs.account.uuid }))).toEqual([400, 'INVALID_REFERENCE']);
    expect((await list('?limit=100')).orders.map((o) => o.uuid)).not.toContain(theirs.order.uuid);
  });
});
