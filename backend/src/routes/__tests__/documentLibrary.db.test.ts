import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { promises as fsp } from 'fs';
import type { DocumentFolder, DocumentResponse } from '@nuggets/shared';
import { createDocumentLibraryRoutes } from '../documentLibrary.js';
import { createPaychecksRoutes } from '../paychecks.js';
import { createAttachmentRoutes } from '../attachments.js';
import { createAccountsRoutes } from '../accounts.js';
import type { TenantRequest } from '../../middleware/tenant.js';
import { UPLOAD_DIR } from '../../services/attachments/AttachmentService.js';
import { moveDocumentLinks } from '../../services/attachments/links.js';
import { withTenant } from '../../db/withTenant.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

let made = 0;
/** A one-page PDF whose page says `text` (made up), with a correct cross-reference table; no two have the same bytes. */
function pdfSaying(text: string): Buffer {
  made += 1;
  const stream = `BT /F1 12 Tf 72 712 Td (${text}) Tj 0 -20 Td (No. ${made}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/**
 * The documents library (/api/documents): the default folders a ledger starts with, folders made,
 * renamed, moved and deleted, documents uploaded in bulk into a folder, listed, filed, linked to
 * records and off them, read, and deleted; and a record's upload going into its kind's folder.
 */
describe('the documents library', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let paycheck: { id: number; uuid: string };
  const added: string[] = [];

  const folders = async () => (await request(app).get('/api/documents/folders').expect(200)).body as { folders: DocumentFolder[]; unfiled: number; total: number };
  const folderKeyed = async (key: string) => {
    const folder = (await folders()).folders.find((f) => f.default_key === key);
    if (!folder) throw new Error(`No ${key} folder`);
    return folder;
  };
  const upload = async (names: string[], query = '') => {
    let req = request(app).post(`/api/documents/upload${query}`);
    for (const name of names) req = req.attach('attachments', pdfSaying(`Made-up paystub ${name}`), name);
    const res = await req;
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const documents = res.body.documents as DocumentResponse[];
    const rows = await tenant.pool.query<{ safe_filename: string }>('SELECT safe_filename FROM attachments WHERE uuid = ANY($1::uuid[])', [documents.map((d) => d.uuid)]);
    added.push(...rows.rows.map((row) => row.safe_filename));
    return documents;
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Documents library');
    other = await createTestTenant('Documents library, another ledger');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as TenantRequest).tenant = { id: tenant.tenantId, isAdmin: false };
      // As authenticateToken marks a request with an MCP token.
      if (req.headers['x-test-token']) (req as TenantRequest).patId = 1;
      next();
    });
    app.use('/api/documents', createDocumentLibraryRoutes());
    app.use('/api/paychecks', createPaychecksRoutes());
    app.use('/api/accounts', createAccountsRoutes());
    app.use('/api/attachments', createAttachmentRoutes());
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
    await fsp.mkdir(UPLOAD_DIR, { recursive: true });
    const person = (await tenant.pool.query<{ id: number }>(`INSERT INTO household_people (name, birth_date, relationship) VALUES ('Robin', '1984-02-02', 'self') RETURNING id`)).rows[0]!;
    const employer = (await tenant.pool.query<{ id: number }>(`INSERT INTO employers (name) VALUES ('Made-up Co') RETURNING id`)).rows[0]!;
    paycheck = (
      await tenant.pool.query<{ id: number; uuid: string }>(
        `INSERT INTO paychecks (person_id, employer_id, pay_date, gross_pay, net_pay) VALUES ($1, $2, '2016-01-15', 0, 0) RETURNING id, uuid`,
        [person.id, employer.id]
      )
    ).rows[0]!;
  });

  afterAll(async () => {
    await Promise.all(added.map((name) => fsp.unlink(path.join(UPLOAD_DIR, name)).catch(() => undefined)));
    await tenant?.cleanup();
    await other?.cleanup();
  });

  it('starts a ledger with the default folders, none of them under Taxes', async () => {
    const list = await folders();
    const byKey = new Map(list.folders.map((f) => [f.default_key, f]));
    expect([...byKey.keys()].sort()).toEqual(['accounts', 'bank_statements', 'bills', 'insurance', 'loans', 'paychecks', 'receipts', 'rsus', 'taxes'].sort());
    expect(list.folders.every((f) => f.parent_uuid === null)).toBe(true);
  });

  it('makes, renames, moves and deletes folders, never into themselves or deeper than five', async () => {
    const made = await request(app).post('/api/documents/folders').send({ name: 'Old paystubs' }).expect(201);
    const inner = await request(app).post('/api/documents/folders').send({ name: '2016', parent_uuid: made.body.uuid }).expect(201);
    expect((await request(app).post('/api/documents/folders').send({ name: '2016', parent_uuid: made.body.uuid })).body.code).toBe('FOLDER_NAME_TAKEN');
    const cycle = await request(app).patch(`/api/documents/folders/${made.body.uuid}`).send({ parent_uuid: inner.body.uuid });
    expect([cycle.status, cycle.body.code]).toEqual([400, 'FOLDER_CYCLE']);

    let parent = inner.body.uuid as string;
    for (const name of ['a', 'b', 'c']) parent = (await request(app).post('/api/documents/folders').send({ name, parent_uuid: parent }).expect(201)).body.uuid;
    expect((await request(app).post('/api/documents/folders').send({ name: 'd', parent_uuid: parent })).body.code).toBe('FOLDER_TOO_DEEP');

    const renamed = await request(app).patch(`/api/documents/folders/${made.body.uuid}`).send({ name: 'Paystubs before 2020' }).expect(200);
    expect(renamed.body.name).toBe('Paystubs before 2020');

    // Deleting one moves what is in it up to its parent.
    const [document] = await upload(['in-2016.pdf'], `?folder=${inner.body.uuid}`);
    const deleted = await request(app).delete(`/api/documents/folders/${inner.body.uuid}`).expect(200);
    expect(deleted.body).toMatchObject({ moved_documents: 1, moved_folders: 1 });
    expect((await request(app).get(`/api/documents/${document!.uuid}`).expect(200)).body.folder_uuid).toBe(made.body.uuid);
  });

  it('deletes only an empty folder of a person’s for an agent’s token', async () => {
    const make = async (name: string, parent_uuid?: string) => (await request(app).post('/api/documents/folders').send({ name, parent_uuid }).expect(201)).body as DocumentFolder;
    const remove = async (uuid: string) => {
      const res = await request(app).delete(`/api/documents/folders/${uuid}`).set('x-test-token', '1');
      return [res.status, res.body.code];
    };
    const outer = await make('Made-up outer');
    const inner = await make('Made-up inner', outer.uuid);
    const [document] = await upload(['kept.pdf'], `?folder=${inner.uuid}`);
    expect(await remove(outer.uuid)).toEqual([409, 'FOLDER_NOT_EMPTY']);
    expect(await remove(inner.uuid)).toEqual([409, 'FOLDER_NOT_EMPTY']);
    expect((await request(app).get(`/api/documents/${document!.uuid}`).expect(200)).body.folder_uuid).toBe(inner.uuid);
    await request(app).post('/api/documents/move').send({ document_uuids: [document!.uuid], folder_uuid: null }).expect(200);
    expect([await remove(inner.uuid), await remove(outer.uuid)]).toEqual([[200, undefined], [200, undefined]]);
    expect(await remove((await folderKeyed('insurance')).uuid)).toEqual([409, 'FOLDER_IS_DEFAULT']);
  });

  describe('a file the library has already', () => {
    const send = (file: Buffer, name: string, at = '/api/documents/upload') => request(app).post(at).attach('attachments', file, name);
    const total = async () => (await folders()).total;
    const sent = async (file: Buffer, name: string) => {
      const [document] = (await send(file, name).expect(201)).body.documents as DocumentResponse[];
      added.push((await tenant.pool.query('SELECT safe_filename FROM attachments WHERE uuid = $1', [document!.uuid])).rows[0].safe_filename);
      return document!;
    };

    it('isn’t stored again: the answer is the document it has, where it is filed', async () => {
      const file = pdfSaying('once');
      const first = await sent(file, 'once.pdf');
      expect(first).toMatchObject({ already_in_library: false });
      const insurance = await folderKeyed('insurance');
      await request(app).post('/api/documents/move').send({ document_uuids: [first.uuid], folder_uuid: insurance.uuid }).expect(200);
      const before = await total();

      const again = await send(file, 'another name.pdf').expect(200);
      expect(again.body.documents).toMatchObject([{ uuid: first.uuid, name: 'once.pdf', folder_uuid: insurance.uuid, already_in_library: true }]);
      const base64 = await request(app).post('/api/documents/base64').send({ file_name: 'agent.pdf', content_base64: file.toString('base64') }).expect(200);
      expect(base64.body.documents).toMatchObject([{ uuid: first.uuid, already_in_library: true }]);
      expect(await total()).toBe(before);

      // Among new ones, and twice in one upload: an answer for each file, in order.
      const twice = pdfSaying('twice');
      const mixed = await request(app).post('/api/documents/upload').attach('attachments', twice, 'a.pdf').attach('attachments', file, 'b.pdf').attach('attachments', twice, 'c.pdf').expect(201);
      const [a, b, c] = mixed.body.documents;
      expect([a.already_in_library, b.already_in_library, c.already_in_library]).toEqual([false, true, true]);
      expect([b.uuid, c.uuid]).toEqual([first.uuid, a.uuid]);
      expect(await total()).toBe(before + 1);
    });

    it('goes on the record it is uploaded to, and stays on its others', async () => {
      const file = pdfSaying('shared');
      const first = await sent(file, 'shared.pdf');
      const account = (await tenant.pool.query(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Made-up Shared', 'checking', 'cash', 'Asset') RETURNING uuid`)).rows[0];
      for (const at of [`/api/paychecks/${paycheck.uuid}/attachments`, `/api/accounts/${account.uuid}/attachments`, `/api/accounts/${account.uuid}/attachments`]) {
        const res = await send(file, 'shared.pdf', at).expect(200);
        expect(res.body.attachments).toMatchObject([{ uuid: first.uuid, folder_uuid: null, already_in_library: true }]);
      }
      const { body } = await request(app).get(`/api/documents/${first.uuid}`).expect(200);
      expect(body.links.map((link: { kind: string }) => link.kind)).toEqual(['paycheck', 'account']);
      // No folder is made for an account whose file wasn't stored.
      expect((await folders()).folders.some((f) => f.name === 'Made-up Shared')).toBe(false);
      await request(app).delete(`/api/documents/${first.uuid}`).expect(200);
    });

    it('gives the document the notes sent with it only while it has none', async () => {
      const file = pdfSaying('noted');
      const first = await sent(file, 'noted.pdf');
      const notes = async (text: string) => (await request(app).post(`/api/paychecks/${paycheck.uuid}/attachments/base64`).send({ file_name: 'noted.pdf', content_base64: file.toString('base64'), notes: text }).expect(200)).body.attachments[0];
      expect(await notes('Replaces the March stub')).toMatchObject({ uuid: first.uuid, name: 'noted.pdf', notes: 'Replaces the March stub' });
      expect(await notes('Another')).toMatchObject({ uuid: first.uuid, notes: 'Replaces the March stub' });
      await request(app).delete(`/api/documents/${first.uuid}`).expect(200);
    });

    it('is found among documents from before hashes were kept, and one at once with it', async () => {
      const file = pdfSaying('old');
      const first = await sent(file, 'old.pdf');
      await tenant.pool.query('UPDATE attachments SET content_sha256 = NULL');
      expect((await send(file, 'old.pdf').expect(200)).body.documents[0].uuid).toBe(first.uuid);

      const racy = pdfSaying('racy');
      const both = await Promise.all([send(racy, 'racy.pdf'), send(racy, 'racy.pdf')]);
      expect(both.map((res) => res.status).sort()).toEqual([200, 201]);
      expect(both[0]!.body.documents[0].uuid).toBe(both[1]!.body.documents[0].uuid);
    });

    it('is stored again once its document is deleted or its file is gone or damaged, and for another ledger', async () => {
      const file = pdfSaying('back');
      const first = await sent(file, 'back.pdf');
      await request(app).delete(`/api/documents/${first.uuid}`).expect(200);
      const second = await sent(file, 'back.pdf');
      await fsp.unlink(path.join(UPLOAD_DIR, added.at(-1)!));
      const third = await sent(file, 'back.pdf');
      await fsp.writeFile(path.join(UPLOAD_DIR, added.at(-1)!), 'damaged');
      const fourth = await sent(file, 'back.pdf');
      expect(new Set([first.uuid, second.uuid, third.uuid, fourth.uuid]).size).toBe(4);

      const theirs = express();
      theirs.use(other.context());
      theirs.use('/api/documents', createDocumentLibraryRoutes());
      const res = await request(theirs).post('/api/documents/upload').attach('attachments', file, 'back.pdf').expect(201);
      expect(res.body.documents[0]).toMatchObject({ already_in_library: false });
      added.push((await other.pool.query('SELECT safe_filename FROM attachments WHERE uuid = $1', [res.body.documents[0].uuid])).rows[0].safe_filename);
    });
  });

  it('keeps folders in the order people put them: dragged to a place, into another, or out of a deleted one', async () => {
    const make = async (name: string, parent_uuid?: string) =>
      (await request(app).post('/api/documents/folders').send({ name, parent_uuid }).expect(201)).body as DocumentFolder;
    const order = async (parent: string) => (await folders()).folders.filter((f) => f.parent_uuid === parent).map((f) => f.name);
    const box = await make('Made-up box');
    // New ones go last, whatever their names.
    for (const name of ['Cherry', 'Apple', 'Banana']) await make(name, box.uuid);
    expect(await order(box.uuid)).toEqual(['Cherry', 'Apple', 'Banana']);
    const byName = async (name: string) => (await folders()).folders.find((f) => f.parent_uuid === box.uuid && f.name === name)!;

    // Dragged to a place among its siblings; past the end is last.
    await request(app).patch(`/api/documents/folders/${(await byName('Banana')).uuid}`).send({ position: 0 }).expect(200);
    expect(await order(box.uuid)).toEqual(['Banana', 'Cherry', 'Apple']);
    await request(app).patch(`/api/documents/folders/${(await byName('Banana')).uuid}`).send({ position: 99 }).expect(200);
    expect(await order(box.uuid)).toEqual(['Cherry', 'Apple', 'Banana']);

    // Dropped into another folder: last there, unless it says where.
    const other = await make('Made-up shelf');
    await make('Zebra', other.uuid);
    await make('Yak', other.uuid);
    await request(app).patch(`/api/documents/folders/${(await byName('Cherry')).uuid}`).send({ parent_uuid: other.uuid }).expect(200);
    expect(await order(other.uuid)).toEqual(['Zebra', 'Yak', 'Cherry']);
    await request(app).patch(`/api/documents/folders/${(await byName('Apple')).uuid}`).send({ parent_uuid: other.uuid, position: 1 }).expect(200);
    expect(await order(other.uuid)).toEqual(['Zebra', 'Apple', 'Yak', 'Cherry']);

    // A renamed folder keeps its place.
    const yak = (await folders()).folders.find((f) => f.name === 'Yak')!;
    await request(app).patch(`/api/documents/folders/${yak.uuid}`).send({ name: 'Aardvark' }).expect(200);
    expect(await order(other.uuid)).toEqual(['Zebra', 'Apple', 'Aardvark', 'Cherry']);

    // A deleted folder's folders go after those already in its parent, in their order.
    await request(app).delete(`/api/documents/folders/${other.uuid}`).expect(200);
    expect((await folders()).folders.filter((f) => f.parent_uuid === null).map((f) => f.name).slice(-4)).toEqual(['Zebra', 'Apple', 'Aardvark', 'Cherry']);
    expect((await request(app).patch(`/api/documents/folders/${box.uuid}`).send({ position: -1 })).status).toBe(400);
  });

  it('uploads many at once into a folder, lists, files, links and unlinks them', async () => {
    const paychecks = await folderKeyed('paychecks');
    const docs = await upload(['2016-01-15.pdf', '2016-01-29.pdf', '2016-02-12.pdf']);
    expect(docs.map((d) => d.folder_uuid)).toEqual([null, null, null]);

    const unlinked = await request(app).get('/api/documents').query({ linked: 'false', search: '2016-0' }).expect(200);
    expect(unlinked.body.total).toBe(3);

    await request(app).post('/api/documents/move').send({ document_uuids: docs.map((d) => d.uuid), folder_uuid: paychecks.uuid }).expect(200);
    const inFolder = await request(app).get('/api/documents').query({ folder: paychecks.uuid }).expect(200);
    expect((inFolder.body.documents as DocumentResponse[]).map((d) => d.uuid).sort()).toEqual(docs.map((d) => d.uuid).sort());

    const linked = await request(app).post(`/api/documents/${docs[0]!.uuid}/links`).send({ kind: 'paycheck', record_uuid: paycheck.uuid }).expect(200);
    expect(linked.body.links).toEqual([{ kind: 'paycheck', record_uuid: paycheck.uuid, label: '2016-01-15 · Made-up Co · Robin' }]);
    // Again changes nothing.
    expect((await request(app).post(`/api/documents/${docs[0]!.uuid}/links`).send({ kind: 'paycheck', record_uuid: paycheck.uuid }).expect(200)).body.links).toHaveLength(1);
    const onPaycheck = await request(app).get('/api/documents').query({ kind: 'paycheck', record: paycheck.uuid }).expect(200);
    expect((onPaycheck.body.documents as DocumentResponse[]).map((d) => d.uuid)).toEqual([docs[0]!.uuid]);
    expect((await request(app).get(`/api/paychecks/${paycheck.uuid}/attachments`).expect(200)).body.attachments).toHaveLength(1);

    const off = await request(app).delete(`/api/documents/${docs[0]!.uuid}/links/${paycheck.uuid}`).expect(200);
    expect(off.body.links).toEqual([]);

    // Two at once (an agent retrying): both answer the one link.
    const both = await Promise.all([0, 1].map(() => request(app).post(`/api/documents/${docs[1]!.uuid}/links`).send({ kind: 'paycheck', record_uuid: paycheck.uuid })));
    expect(both.map((answer) => [answer.status, answer.body.links.length])).toEqual([[200, 1], [200, 1]]);
  });

  it('refuses another ledger’s record, folder or document', async () => {
    const theirs = (
      await other.pool.query<{ uuid: string }>(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Theirs', 'checking', 'cash', 'Asset') RETURNING uuid`)
    ).rows[0]!;
    const theirFolder = (await other.pool.query<{ uuid: string }>(`SELECT uuid FROM document_folders WHERE default_key = 'receipts'`)).rows[0]!;
    const [mine] = await upload(['mine.pdf']);
    const link = await request(app).post(`/api/documents/${mine!.uuid}/links`).send({ kind: 'account', record_uuid: theirs.uuid });
    expect([link.status, link.body.code]).toEqual([404, 'RECORD_NOT_FOUND']);
    const move = await request(app).post('/api/documents/move').send({ document_uuids: [mine!.uuid], folder_uuid: theirFolder.uuid });
    expect([move.status, move.body.code]).toEqual([404, 'FOLDER_NOT_FOUND']);
    const into = await request(app).post(`/api/documents/upload?folder=${theirFolder.uuid}`).attach('attachments', pdfSaying('x'), 'x.pdf');
    expect(into.status).toBe(404);
  });

  it('counts a record’s own documents by folder, wherever they are filed, and says where its next upload goes', async () => {
    const made = (await tenant.pool.query<{ uuid: string }>(`INSERT INTO accounts (name, account_type, account_group) VALUES ('Made-up savings', 'savings', 'cash') RETURNING uuid`)).rows[0]!;
    const accounts = await folderKeyed('accounts');
    const insurance = await folderKeyed('insurance');
    const [filed, loose] = await upload(['policy.pdf', 'letter.pdf']);
    await upload(['not-its-own.pdf'], `?folder=${insurance.uuid}`);
    await request(app).post('/api/documents/move').send({ document_uuids: [filed!.uuid], folder_uuid: insurance.uuid }).expect(200);
    for (const { uuid } of [filed!, loose!]) await request(app).post(`/api/documents/${uuid}/links`).send({ kind: 'account', record_uuid: made.uuid });

    const scoped = await request(app).get('/api/documents/folders').query({ kind: 'account', record: made.uuid }).expect(200);
    const every = await folders();
    expect(scoped.body).toMatchObject({ total: 2, unfiled: 1, upload_folder: { folder_uuid: accounts.uuid, new_folder_name: 'Made-up savings' } });
    expect((scoped.body.folders as DocumentFolder[]).map((f) => f.uuid)).toEqual(every.folders.map((f) => f.uuid));
    expect((scoped.body.folders as DocumentFolder[]).filter((f) => f.document_count > 0).map((f) => [f.uuid, f.document_count])).toEqual([[insurance.uuid, 1]]);
    expect(every).not.toHaveProperty('upload_folder');

    expect((await request(app).get('/api/documents/folders').query({ kind: 'account' })).status).toBe(400);
    const theirs = (await other.pool.query<{ uuid: string }>(`INSERT INTO accounts (name, account_type, account_group) VALUES ('Made-up savings', 'savings', 'cash') RETURNING uuid`)).rows[0]!;
    const refused = await request(app).get('/api/documents/folders').query({ kind: 'account', record: theirs.uuid });
    expect([refused.status, refused.body.code]).toEqual([404, 'RECORD_NOT_FOUND']);
  });

  it('puts a record’s upload in its kind’s folder unless it names another', async () => {
    const paychecks = await folderKeyed('paychecks');
    const insurance = await folderKeyed('insurance');
    const byDefault = await request(app).post(`/api/paychecks/${paycheck.uuid}/attachments`).attach('attachments', pdfSaying('stub'), 'stub.pdf').expect(201);
    const named = await request(app)
      .post(`/api/paychecks/${paycheck.uuid}/attachments?folder=${insurance.uuid}`)
      .attach('attachments', pdfSaying('benefits'), 'benefits.pdf')
      .expect(201);
    const top = await request(app).post(`/api/paychecks/${paycheck.uuid}/attachments?folder=none`).attach('attachments', pdfSaying('top'), 'top.pdf').expect(201);
    added.push(...[byDefault, named, top].map((res) => res.body.attachments[0].safe_filename as string));
    expect(byDefault.body.attachments[0].folder_uuid).toBe(paychecks.uuid);
    expect(named.body.attachments[0].folder_uuid).toBe(insurance.uuid);
    expect(top.body.attachments[0].folder_uuid).toBeNull();
  });

  /** Runs `during` while another connection holds `hold` uncommitted, then commits it: a request racing that write. */
  const racing = async <T>(hold: string, params: unknown[], during: () => Promise<T>): Promise<T> => {
    const client = await tenant.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(hold, params);
      const pending = during();
      await new Promise((resolve) => setTimeout(resolve, 500));
      await client.query('COMMIT');
      return await pending;
    } finally {
      client.release();
    }
  };

  describe('an account’s own folder', () => {
    const account = async (name: string, number: string | null = null) =>
      (
        await tenant.pool.query<{ id: number; uuid: string }>(
          `INSERT INTO accounts (name, account_number, account_type, account_group, type) VALUES ($1, $2, 'checking', 'cash', 'Asset') RETURNING id, uuid`,
          [name, number]
        )
      ).rows[0]!;
    const drop = async (uuid: string) => {
      const res = await request(app).post(`/api/accounts/${uuid}/attachments`).attach('attachments', pdfSaying('statement'), 'statement.pdf');
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      added.push(res.body.attachments[0].safe_filename as string);
      return res.body.attachments[0].folder_uuid as string | null;
    };
    const uploadFolder = async (uuid: string) => (await request(app).get(`/api/accounts/${uuid}/attachments`).expect(200)).body.upload_folder;
    const folder = async (uuid: string | null) => (await folders()).folders.find((f) => f.uuid === uuid);
    const make = async (name: string, parent_uuid: string) => (await request(app).post('/api/documents/folders').send({ name, parent_uuid }).expect(201)).body as DocumentFolder;

    it('is made under Accounts at the first upload, with its number’s last four, and stays its own when renamed and moved', async () => {
      const accounts = await folderKeyed('accounts');
      const checking = await account('Made-up Checking', '0000-1111-2222');
      expect(await uploadFolder(checking.uuid)).toEqual({ folder_uuid: accounts.uuid, new_folder_name: '••2222 Made-up Checking' });
      // Saying so made nothing.
      expect((await folders()).folders.filter((f) => f.parent_uuid === accounts.uuid)).toEqual([]);

      const own = await drop(checking.uuid);
      expect(await folder(own)).toMatchObject({ name: '••2222 Made-up Checking', parent_uuid: accounts.uuid, document_count: 1 });
      expect(await uploadFolder(checking.uuid)).toEqual({ folder_uuid: own, new_folder_name: null });

      const insurance = await folderKeyed('insurance');
      await request(app).patch(`/api/documents/folders/${own}`).send({ name: 'Renamed', parent_uuid: insurance.uuid }).expect(200);
      expect(await drop(checking.uuid)).toBe(own);

      // Deleted: the next upload makes another.
      await request(app).delete(`/api/documents/folders/${own}`).expect(200);
      expect(await folder(await drop(checking.uuid))).toMatchObject({ name: '••2222 Made-up Checking', parent_uuid: accounts.uuid });
    });

    it('is one folder for uploads at once, and one each for accounts of one name', async () => {
      const [a, b] = [await account('Made-up Twin'), await account('Made-up Twin')];
      const made = await Promise.all([drop(a.uuid), drop(a.uuid), drop(a.uuid)]);
      expect(new Set(made).size).toBe(1);
      expect((await folder(made[0]!))?.name).toBe('Made-up Twin');
      // The page says the name it will really get.
      expect((await uploadFolder(b.uuid)).new_folder_name).toBe('Made-up Twin (2)');
      expect((await folder(await drop(b.uuid)))?.name).toBe('Made-up Twin (2)');
    });

    it('is a folder of its name someone made there already', async () => {
      const mine = await make('Made-up Savings', (await folderKeyed('accounts')).uuid);
      const savings = await account('Made-up Savings');
      expect(await uploadFolder(savings.uuid)).toEqual({ folder_uuid: mine.uuid, new_folder_name: null });
      expect(await drop(savings.uuid)).toBe(mine.uuid);
    });

    it('is a budget item’s too, in Bills, and never another record’s', async () => {
      const bills = await folderKeyed('bills');
      const item = (await tenant.pool.query<{ id: number }>(`INSERT INTO budget_items (name, expense_type, type) VALUES ('Made-up Streaming', 'Expense', 'Monthly') RETURNING id`)).rows[0]!;
      const dropOnItem = async () => {
        const res = await request(app).post('/api/attachments/upload').field('budget_item_id', String(item.id)).attach('attachments', pdfSaying('receipt'), 'receipt.pdf');
        expect(res.status, JSON.stringify(res.body)).toBe(201);
        added.push(res.body.attachments[0].safe_filename as string);
        return res.body.attachments[0].folder_uuid as string;
      };
      const own = await dropOnItem();
      expect(await folder(own)).toMatchObject({ name: 'Made-up Streaming', parent_uuid: bills.uuid });
      // Moved among the accounts', it stays the item's: an account of its name gets another.
      await request(app).patch(`/api/documents/folders/${own}`).send({ parent_uuid: (await folderKeyed('accounts')).uuid }).expect(200);
      expect((await folder(await drop((await account('Made-up Streaming')).uuid)))?.name).toBe('Made-up Streaming (2)');
      expect(await dropOnItem()).toBe(own);
    });

    it('takes a name as long as an account’s, cut to a folder’s', async () => {
      const name = (await folder(await drop((await account('x'.repeat(100), '1234')).uuid)))?.name;
      expect(name).toBe(`••1234 ${'x'.repeat(93)}`);
    });

    it('stays, no one’s, when its account is deleted', async () => {
      const gone = await account('Made-up Closed');
      const own = await drop(gone.uuid);
      await request(app).delete(`/api/accounts/${gone.uuid}`).expect(200);
      expect(await folder(own)).toMatchObject({ name: 'Made-up Closed', document_count: 1 });
    });

    it('is made again when it is deleted while a file is uploaded to it', async () => {
      const racy = await account('Made-up Racy');
      const own = await drop(racy.uuid);
      const next = await racing('DELETE FROM document_folders WHERE uuid = $1', [own], () => drop(racy.uuid));
      expect(next).not.toBe(own);
      expect(await folder(next)).toMatchObject({ name: 'Made-up Racy', document_count: 1 });
    });

    // Last: they change the Accounts folder itself.
    it('is the Accounts folder when that is too deep to hold one, and the top when it is gone', async () => {
      const accounts = await folderKeyed('accounts');
      let parent = (await folderKeyed('insurance')).uuid;
      for (const name of ['1', '2', '3']) parent = (await make(name, parent)).uuid;
      await tenant.pool.query('UPDATE document_folders SET parent_id = (SELECT id FROM document_folders WHERE uuid = $1) WHERE uuid = $2', [parent, accounts.uuid]);
      const late = await account('Made-up Late');
      expect(await drop(late.uuid)).toBe(accounts.uuid);
      await request(app).delete(`/api/documents/folders/${accounts.uuid}`).expect(200);
      expect(await drop(late.uuid)).toBeNull();
    });
  });

  it('reads a PDF’s text, and deletes a document with its links', async () => {
    const [document] = await upload(['readable.pdf']);
    const content = await request(app).get(`/api/documents/${document!.uuid}/content`).expect(200);
    expect(content.body).toMatchObject({ readable: true, pages: 1, truncated: false });
    expect(content.body.text).toContain('Made-up paystub readable.pdf');

    await request(app).post(`/api/documents/${document!.uuid}/links`).send({ kind: 'paycheck', record_uuid: paycheck.uuid }).expect(200);
    await request(app).delete(`/api/documents/${document!.uuid}`).expect(200);
    expect((await request(app).get(`/api/documents/${document!.uuid}`)).status).toBe(404);
    expect((await tenant.pool.query('SELECT 1 FROM attachment_links WHERE paycheck_id = $1 AND attachment_id IN (SELECT id FROM attachments WHERE uuid = $2)', [paycheck.id, document!.uuid])).rowCount).toBe(0);
  });

  it('moves a merged record’s documents onto one that is getting the same document meanwhile', async () => {
    const [document] = await upload(['race-merge.pdf']);
    const ids = async (sqlText: string) => (await tenant.pool.query<{ id: number }>(sqlText)).rows[0]!.id;
    const from = await ids(`INSERT INTO merchants (name) VALUES ('Made-up Source') RETURNING id`);
    const to = await ids(`INSERT INTO merchants (name) VALUES ('Made-up Target') RETURNING id`);
    const documentId = await ids(`SELECT id FROM attachments WHERE uuid = '${document!.uuid}'`);
    await tenant.pool.query('INSERT INTO attachment_links (attachment_id, merchant_id) VALUES ($1, $2)', [documentId, from]);
    await racing('INSERT INTO attachment_links (attachment_id, merchant_id) VALUES ($1, $2)', [documentId, to], () =>
      withTenant(tenant.tenantId, () => moveDocumentLinks('merchant_id', [from], to))
    );
    const links = await tenant.pool.query('SELECT merchant_id FROM attachment_links WHERE attachment_id = $1', [documentId]);
    expect(links.rows).toEqual([{ merchant_id: to }]);
  });

  it('leaves out of a merge a document being deleted meanwhile, and moves the rest', async () => {
    const [gone, kept] = await upload(['race-gone.pdf', 'race-kept.pdf']);
    const ids = async (sqlText: string) => (await tenant.pool.query<{ id: number }>(sqlText)).rows[0]!.id;
    const from = await ids(`INSERT INTO merchants (name) VALUES ('Made-up Source 2') RETURNING id`);
    const to = await ids(`INSERT INTO merchants (name) VALUES ('Made-up Target 2') RETURNING id`);
    const goneId = await ids(`SELECT id FROM attachments WHERE uuid = '${gone!.uuid}'`);
    const keptId = await ids(`SELECT id FROM attachments WHERE uuid = '${kept!.uuid}'`);
    await tenant.pool.query('INSERT INTO attachment_links (attachment_id, merchant_id) VALUES ($1, $3), ($2, $3)', [goneId, keptId, from]);
    await racing('DELETE FROM attachments WHERE id = $1', [goneId], () =>
      withTenant(tenant.tenantId, () => moveDocumentLinks('merchant_id', [from], to))
    );
    const links = await tenant.pool.query('SELECT attachment_id, merchant_id FROM attachment_links WHERE merchant_id IN ($1, $2)', [from, to]);
    expect(links.rows).toEqual([{ attachment_id: keptId, merchant_id: to }]);
  });

  it('answers 404, not a failure, for documents filed into a folder deleted meanwhile', async () => {
    const [document] = await upload(['race-folder.pdf']);
    const folder = (await request(app).post('/api/documents/folders').send({ name: 'Made-up race folder' }).expect(201)).body as DocumentFolder;
    const moved = await racing('DELETE FROM document_folders WHERE uuid = $1', [folder.uuid], () =>
      // .then sends it now (supertest waits for one otherwise).
      request(app).post('/api/documents/move').send({ document_uuids: [document!.uuid], folder_uuid: folder.uuid }).then((answer) => answer)
    );
    expect(moved.status).toBe(404);
  });
});
