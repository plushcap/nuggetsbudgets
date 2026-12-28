import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { X509Certificate, createPrivateKey } from 'crypto';
import { startFakeAws, type FakeAws } from '../../../test/fakeAws.js';
import { RoleSessionError, certificateExpiry, createClientIdentity, createRoleSession } from '../rolesAnywhere.js';

const target = {
  trustAnchorArn: 'arn:aws:rolesanywhere:us-east-2:123456789012:trust-anchor/11111111-2222-3333-4444-555555555555',
  profileArn: 'arn:aws:rolesanywhere:us-east-2:123456789012:profile/11111111-2222-3333-4444-555555555555',
  roleArn: 'arn:aws:iam::123456789012:role/backups',
};

describe('signing in to AWS with IAM Roles Anywhere', () => {
  let aws: FakeAws;
  beforeEach(async () => {
    aws = await startFakeAws();
  });
  afterEach(() => aws.close());

  it('makes a certificate AWS accepts: issued by an authority of its own, for signing only, for five years', async () => {
    const made = await createClientIdentity('Nuggets backups');
    const [certificate, authority] = [new X509Certificate(made.certificate), new X509Certificate(made.authority)];
    expect(certificate.checkIssued(authority)).toBe(true);
    expect(certificate.verify(authority.publicKey)).toBe(true);
    expect(certificate.checkPrivateKey(createPrivateKey(made.privateKey))).toBe(true);
    expect(certificate.subject).toBe('CN=Nuggets backups');
    expect([certificate.ca, authority.ca]).toEqual([false, true]);
    const years = (certificateExpiry(made.certificate).getTime() - Date.now()) / (365.25 * 24 * 3600_000);
    expect(years).toBeGreaterThan(4.9);
    expect(years).toBeLessThan(5.1);
    // The authority's key isn't kept: what comes back holds one private key, the certificate's.
    expect(authority.checkPrivateKey(createPrivateKey(made.privateKey))).toBe(false);
    expect(Object.keys(made).sort()).toEqual(['authority', 'certificate', 'privateKey']);
  });

  it("gets the role's credentials for an hour, sending only what AWS asks for", async () => {
    const identity = await createClientIdentity('Nuggets backups');
    aws.authority = identity.authority;
    const credentials = await createRoleSession({ ...target, bucket: 'not for AWS' } as typeof target, identity, { endpoint: aws.endpoints.rolesAnywhere });
    expect(credentials).toMatchObject({ accessKeyId: 'ASIAFAKEFAKEFAKEFAKE', sessionToken: 'made-up-session-token' });
    expect(credentials.expiration.getTime()).toBeGreaterThan(Date.now());
    expect(aws.sessions.map((s) => s.body)).toEqual([{ durationSeconds: 3600, ...target }]);
  });

  it("is refused with a certificate the trust anchor doesn't have, or another certificate's key", async () => {
    const [identity, other] = await Promise.all([createClientIdentity('Nuggets backups'), createClientIdentity('Nuggets backups')]);
    const options = { endpoint: aws.endpoints.rolesAnywhere };
    aws.authority = other.authority;
    await expect(createRoleSession(target, identity, options)).rejects.toMatchObject({ status: 403, awsCode: 'AccessDeniedException' });
    aws.authority = identity.authority;
    await expect(createRoleSession(target, { certificate: identity.certificate, privateKey: other.privateKey }, options)).rejects.toThrow(RoleSessionError);
    expect(aws.sessions).toEqual([]);
  });
});
