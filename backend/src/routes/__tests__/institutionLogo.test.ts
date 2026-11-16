import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { institutionListResponseSchema, institutionLogoResponseSchema } from '@nuggets/shared';
import { createInstitutionsRoutes } from '../institutions.js';
import { createImagesRoutes } from '../images.js';
import { createAccountsRoutes } from '../accounts.js';
import { createMerchantsRoutes } from '../merchants.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { jpeg, latin1, png } from '../../test/imageFixtures.js';

/**
 * An institution's logo (POST / DELETE /api/institutions/:uuid/logo): stored in the ledger as
 * a stored_images row through storeImage, which takes its type from its bytes and strips its
 * metadata; served by GET /api/images/:uuid only inside that ledger. A file that isn't a raster
 * image by its bytes, or is too large, is refused with nothing stored; another ledger's
 * institution is a 404 with nothing written.
 */
describe('institution logos', () => {
  let a: TestTenant;
  let b: TestTenant;
  let appA: Express;
  let appB: Express;

  const appFor = (tenant: TestTenant): Express => {
    const app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/institutions', createInstitutionsRoutes());
    app.use('/api/images', createImagesRoutes());
    app.use('/api/accounts', createAccountsRoutes());
    app.use('/api/merchants', createMerchantsRoutes());
    // The global error handler's answers (a refused upload is 400, one too large 413).
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
    return app;
  };

  beforeAll(async () => {
    a = await createTestTenant('Institution logo A');
    b = await createTestTenant('Institution logo B');
    appA = appFor(a);
    appB = appFor(b);
  });

  afterAll(async () => {
    await Promise.all([a?.cleanup(), b?.cleanup()]);
  });

  const images = async (tenant: TestTenant) =>
    (await tenant.pool.query<{ uuid: string; mime_type: string; data: Buffer }>(
      'SELECT uuid, mime_type, data FROM stored_images WHERE tenant_id = $1 ORDER BY id',
      [tenant.tenantId]
    )).rows;
  const imageUuids = async (tenant: TestTenant) => (await images(tenant)).map((row) => row.uuid);
  const uuidOf = (url: string) => url.split('/').pop() as string;

  const newInstitution = async (app: Express, label: string) => {
    const res = await request(app).post('/api/institutions').send({ name: `${label} ${Date.now()}` });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.institution_image).toBeNull();
    return res.body as { id: number; uuid: string };
  };
  const logoOf = async (tenant: TestTenant, uuid: string) =>
    (await tenant.pool.query<{ institution_image: string | null }>('SELECT institution_image FROM account_institutions WHERE uuid = $1', [uuid]))
      .rows[0]?.institution_image;
  const upload = (app: Express, uuid: string, bytes: Buffer, filename: string, contentType: string) =>
    request(app).post(`/api/institutions/${uuid}/logo`).attach('logo', bytes, { filename, contentType });

  it('stores an uploaded logo with its type from its bytes and its metadata stripped, and serves it in the ledger only', async () => {
    const institution = await newInstitution(appA, 'Logo bank');
    const before = await imageUuids(a);
    // A JPEG sent as a PNG: what is stored is what its bytes are.
    const res = await upload(appA, institution.uuid, jpeg(), 'logo.png', 'image/png');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const answered = institutionLogoResponseSchema.parse(res.body);
    expect(answered.institution_image).toMatch(/^\/api\/images\/[0-9a-f-]{36}$/);
    expect(await logoOf(a, institution.uuid)).toBe(answered.institution_image);

    const stored = (await images(a)).filter((row) => !before.includes(row.uuid));
    expect(stored.map((row) => row.uuid)).toEqual([uuidOf(answered.institution_image as string)]);
    expect(stored[0].mime_type).toBe('image/jpeg');
    expect(stored[0].data.toString('latin1')).not.toContain('SECRET');

    // The list and the accounts at it carry the logo.
    const list = institutionListResponseSchema.parse((await request(appA).get('/api/institutions')).body);
    expect(list.find((row) => row.uuid === institution.uuid)?.institution_image).toBe(answered.institution_image);
    const account = await request(appA).post('/api/accounts').field('name', `At logo bank ${Date.now()}`).field('account_type', 'checking').field('institution_id', String(institution.id));
    expect(account.status, JSON.stringify(account.body)).toBe(201);
    const accounts = (await request(appA).get('/api/accounts')).body.accounts as Array<{ uuid: string; institution_image: string | null }>;
    expect(accounts.find((row) => row.uuid === account.body.uuid)?.institution_image).toBe(answered.institution_image);
    expect((await request(appA).get(`/api/accounts/${account.body.uuid}`)).body.institution_image).toBe(answered.institution_image);

    // Served to the ledger, as the image it is, without the metadata.
    const served = await request(appA).get(answered.institution_image as string).buffer(true).parse((r, done) => {
      const chunks: Buffer[] = [];
      r.on('data', (chunk: Buffer) => chunks.push(chunk));
      r.on('end', () => done(null, Buffer.concat(chunks)));
    });
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toBe('image/jpeg');
    expect(served.headers['x-content-type-options']).toBe('nosniff');
    expect((served.body as Buffer).toString('latin1')).not.toContain('SECRET');
    // Another ledger is told there is no such image.
    expect((await request(appB).get(answered.institution_image as string)).status).toBe(404);
  });

  it('refuses a file that is not an image by its bytes, whatever its name and type say, and stores nothing', async () => {
    const institution = await newInstitution(appA, 'Spoofed logo bank');
    const before = await imageUuids(a);
    const html = latin1('<html><script>alert(1)</script></html>');
    const spoofed = await upload(appA, institution.uuid, html, 'logo.png', 'image/png');
    expect(spoofed.status, JSON.stringify(spoofed.body)).toBe(400);
    expect(spoofed.body.code).toBe('UPLOAD_REJECTED');
    // An SVG (which can carry script) is refused by its name and type before it is read.
    const svg = await upload(appA, institution.uuid, latin1('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'logo.svg', 'image/svg+xml');
    expect(svg.status).toBe(400);
    expect(svg.body.code).toBe('UPLOAD_REJECTED');
    // A request without a file.
    const none = await request(appA).post(`/api/institutions/${institution.uuid}/logo`).field('note', 'no file');
    expect(none.status).toBe(400);
    expect(await imageUuids(a)).toEqual(before);
    expect(await logoOf(a, institution.uuid)).toBeNull();
  });

  it('refuses a file over 5 MB with 413 and stores nothing', async () => {
    const institution = await newInstitution(appA, 'Big logo bank');
    const before = await imageUuids(a);
    const big = Buffer.concat([png(), Buffer.alloc(5 * 1024 * 1024)]);
    const res = await upload(appA, institution.uuid, big, 'logo.png', 'image/png');
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('UPLOAD_REJECTED');
    expect(await imageUuids(a)).toEqual(before);
    expect(await logoOf(a, institution.uuid)).toBeNull();
  });

  it("answers another ledger's institution 404, writing nothing in either ledger", async () => {
    const institution = await newInstitution(appA, 'Not B bank');
    const ok = await upload(appA, institution.uuid, png(), 'logo.png', 'image/png');
    expect(ok.status).toBe(200);
    const [beforeA, beforeB] = [await imageUuids(a), await imageUuids(b)];

    const replaced = await upload(appB, institution.uuid, png(), 'logo.png', 'image/png');
    expect(replaced.status).toBe(404);
    const removed = await request(appB).delete(`/api/institutions/${institution.uuid}/logo`);
    expect(removed.status).toBe(404);

    expect(await imageUuids(a)).toEqual(beforeA);
    expect(await imageUuids(b)).toEqual(beforeB);
    expect(await logoOf(a, institution.uuid)).toBe(ok.body.institution_image);
  });

  it('replaces a logo, deleting the old one; removes it; and deletes it with the institution', async () => {
    const institution = await newInstitution(appA, 'Replaced logo bank');
    const first = (await upload(appA, institution.uuid, png(), 'one.png', 'image/png')).body.institution_image as string;
    const second = (await upload(appA, institution.uuid, png(), 'two.png', 'image/png')).body.institution_image as string;
    expect(second).not.toBe(first);
    expect(await imageUuids(a)).not.toContain(uuidOf(first));
    expect(await imageUuids(a)).toContain(uuidOf(second));

    const removed = await request(appA).delete(`/api/institutions/${institution.uuid}/logo`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(institutionLogoResponseSchema.parse(removed.body).institution_image).toBeNull();
    expect(await imageUuids(a)).not.toContain(uuidOf(second));
    // Nothing left to remove.
    expect((await request(appA).delete(`/api/institutions/${institution.uuid}/logo`)).status).toBe(404);

    const third = (await upload(appA, institution.uuid, png(), 'three.png', 'image/png')).body.institution_image as string;
    expect((await request(appA).delete(`/api/institutions/${institution.uuid}`)).status).toBe(200);
    expect(await imageUuids(a)).not.toContain(uuidOf(third));
  });

  it("keeps a logo a merchant shows too when the merchant's image is replaced", async () => {
    const institution = await newInstitution(appA, 'Shared logo bank');
    const logo = (await upload(appA, institution.uuid, png(), 'logo.png', 'image/png')).body.institution_image as string;
    const merchant = await request(appA).post('/api/merchants').send({ name: `Shares a logo ${Date.now()}`, merchant_image: logo });
    expect(merchant.status, JSON.stringify(merchant.body)).toBeLessThan(300);
    const merchantUuid = (await a.pool.query<{ uuid: string }>('SELECT uuid FROM merchants WHERE merchant_image = $1', [logo])).rows[0].uuid;

    const replaced = await request(appA)
      .post(`/api/merchants/${merchantUuid}/upload-image`)
      .attach('merchant_image', png(), { filename: 'own.png', contentType: 'image/png' });
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
    // The institution still names it, so it stays.
    expect(await imageUuids(a)).toContain(uuidOf(logo));
  });
});
