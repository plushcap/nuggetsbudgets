import { X509Certificate, createHash, createPrivateKey, randomBytes, sign, webcrypto } from 'crypto';
import { z } from 'zod';

/**
 * Signing in to AWS as an IAM role from outside AWS, with IAM Roles Anywhere: this server
 * proves who it is with a certificate's private key, and gets the role's credentials for an
 * hour. No AWS access key is stored. The role trusts the certificate authority given to AWS as
 * a trust anchor.
 *
 * Nothing here is about what the role is for: the S3 backup copies (services/backup/s3Backup.ts)
 * are its first use.
 */

/** The certificate's lifetime. Its page shows when it ends, and a new one can be made at any time. */
const CERTIFICATE_YEARS = 5;
/** A certificate starts a little before now, for a clock that runs ahead of AWS's. */
const CLOCK_SKEW_MS = 60 * 60 * 1000;
const EC_KEY = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGNATURE = { name: 'ECDSA', hash: 'SHA-256' } as const;

/** The role credentials' lifetime: AWS's shortest default maximum for a role. */
const SESSION_SECONDS = 60 * 60;
const REQUEST_TIMEOUT_MS = 30_000;

/** What this server signs in to AWS with. */
export interface ClientIdentity {
  /** Its certificate (PEM): sent with each sign-in, not a secret. */
  certificate: string;
  /** The certificate's private key (PKCS #8 PEM): a secret. */
  privateKey: string;
}

export interface NewClientIdentity extends ClientIdentity {
  /** The authority that issued it (PEM), for the trust anchor in AWS. */
  authority: string;
}

/** The certificate maker, loaded when one is made: that is once in years, so not at every start. */
async function loadX509() {
  await import('reflect-metadata'); // Its dependency injection needs it, loaded first.
  return import('@peculiar/x509');
}

/**
 * A new certificate for this server, and the authority that issued it. The authority's own
 * private key is never returned or stored, so it can issue no other: trusting it in AWS trusts
 * this one certificate.
 */
export async function createClientIdentity(commonName: string): Promise<NewClientIdentity> {
  const x509 = await loadX509();
  const [authorityKeys, keys] = await Promise.all([
    webcrypto.subtle.generateKey(EC_KEY, true, ['sign', 'verify']),
    webcrypto.subtle.generateKey(EC_KEY, true, ['sign', 'verify']),
  ]);
  const notBefore = new Date(Date.now() - CLOCK_SKEW_MS);
  const notAfter = new Date(notBefore);
  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + CERTIFICATE_YEARS);
  // A positive number of 16 bytes: the first byte is 0x40 to 0x7f.
  const serialNumber = () => {
    const bytes = randomBytes(16);
    bytes[0] = ((bytes[0] ?? 0) & 0x3f) | 0x40;
    return bytes.toString('hex');
  };
  const issuer = `CN=${commonName} authority`;
  const authority = await x509.X509CertificateGenerator.createSelfSigned(
    {
      serialNumber: serialNumber(),
      name: issuer,
      notBefore,
      notAfter,
      signingAlgorithm: SIGNATURE,
      keys: authorityKeys,
      extensions: [
        new x509.BasicConstraintsExtension(true, 0, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
        await x509.SubjectKeyIdentifierExtension.create(authorityKeys.publicKey),
      ],
    },
    webcrypto as Crypto
  );
  const certificate = await x509.X509CertificateGenerator.create(
    {
      serialNumber: serialNumber(),
      subject: `CN=${commonName}`,
      issuer,
      notBefore,
      notAfter,
      signingAlgorithm: SIGNATURE,
      publicKey: keys.publicKey,
      signingKey: authorityKeys.privateKey,
      extensions: [
        new x509.BasicConstraintsExtension(false, undefined, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        await x509.AuthorityKeyIdentifierExtension.create(authorityKeys.publicKey),
      ],
    },
    webcrypto as Crypto
  );
  return {
    authority: authority.toString('pem'),
    certificate: certificate.toString('pem'),
    privateKey: x509.PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey), x509.PemConverter.PrivateKeyTag),
  };
}

/** When a certificate stops working. */
export function certificateExpiry(certificate: string): Date {
  return new Date(new X509Certificate(certificate).validTo);
}

/** What a sign-in names in AWS. */
export interface RoleTarget {
  trustAnchorArn: string;
  profileArn: string;
  roleArn: string;
}

export interface RoleCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  expiration: Date;
}

/** AWS refused a sign-in. Its own text is for the log, never for an answer. */
export class RoleSessionError extends Error {
  constructor(
    readonly status: number,
    /** AWS's error name, such as AccessDeniedException. */
    readonly awsCode: string,
    awsMessage: string
  ) {
    super(`IAM Roles Anywhere answered ${status} ${awsCode}: ${awsMessage}`);
    this.name = 'RoleSessionError';
  }
}

const createSessionAnswer = z.object({
  credentialSet: z
    .array(
      z.object({
        credentials: z.object({
          accessKeyId: z.string().min(1),
          secretAccessKey: z.string().min(1),
          sessionToken: z.string().min(1),
          expiration: z.iso.datetime({ offset: true }),
        }),
      })
    )
    .min(1),
});

/** The region an ARN names (its fourth part). */
export function arnRegion(arn: string): string {
  return arn.split(':')[3] ?? '';
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * The headers of a CreateSession request, signed as IAM Roles Anywhere asks: AWS Signature
 * Version 4 with the certificate's key in place of a secret key, and its serial number in place
 * of an access key id.
 * https://docs.aws.amazon.com/rolesanywhere/latest/userguide/authentication-sign-process.html
 */
export function signCreateSession(
  request: { host: string; region: string; body: string; now: Date },
  identity: ClientIdentity
): Record<string, string> {
  const certificate = new X509Certificate(identity.certificate);
  const amzDate = request.now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const scope = `${amzDate.slice(0, 8)}/${request.region}/rolesanywhere/aws4_request`;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    host: request.host,
    'x-amz-date': amzDate,
    'x-amz-x509': certificate.raw.toString('base64'),
  };
  // Already in the order of their names, as the canonical request needs them.
  const signedHeaders = Object.keys(headers).join(';');
  const canonical = [
    'POST',
    '/sessions',
    '',
    ...Object.entries(headers).map(([name, value]) => `${name}:${value}`),
    '',
    signedHeaders,
    sha256(request.body),
  ].join('\n');
  const algorithm = 'AWS4-X509-ECDSA-SHA256';
  const signature = sign('sha256', Buffer.from([algorithm, amzDate, scope, sha256(canonical)].join('\n')), createPrivateKey(identity.privateKey));
  const serial = BigInt(`0x${certificate.serialNumber}`).toString(10);
  return {
    ...headers,
    authorization: `${algorithm} Credential=${serial}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature.toString('hex')}`,
  };
}

/** AWS's name and text for an error answer, whichever way it gave them. */
async function readRefusal(response: Response): Promise<RoleSessionError> {
  const text = await response.text().catch(() => '');
  let message = '';
  try {
    const body: unknown = JSON.parse(text);
    if (body && typeof body === 'object' && 'message' in body) message = String(body.message);
  } catch {
    // Not JSON (a proxy's page): the status says enough.
  }
  const code = (response.headers.get('x-amzn-errortype') ?? '').split(':')[0] || 'UnknownError';
  return new RoleSessionError(response.status, code.slice(0, 100), message.slice(0, 500));
}

/**
 * Sign in to AWS as `target`'s role, for an hour.
 * @param options.endpoint where Roles Anywhere is: AWS's in the trust anchor's region, or a test's stand-in.
 */
export async function createRoleSession(
  target: RoleTarget,
  identity: ClientIdentity,
  options: { endpoint?: string | undefined; signal?: AbortSignal | undefined } = {}
): Promise<RoleCredentials> {
  const region = arnRegion(target.trustAnchorArn);
  const url = new URL('/sessions', options.endpoint ?? `https://rolesanywhere.${region}.amazonaws.com`);
  const { trustAnchorArn, profileArn, roleArn } = target;
  const body = JSON.stringify({ durationSeconds: SESSION_SECONDS, trustAnchorArn, profileArn, roleArn });
  const { host, ...headers } = signCreateSession({ host: url.host, region, body, now: new Date() }, identity);
  void host; // Signed, but fetch sets it itself, from the URL.
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body,
    redirect: 'error',
    signal: AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...(options.signal ? [options.signal] : [])]),
  });
  if (!response.ok) throw await readRefusal(response);
  const answer = createSessionAnswer.safeParse(await response.json());
  const credentials = answer.data?.credentialSet[0]?.credentials;
  if (!credentials) throw new Error('IAM Roles Anywhere answered without credentials');
  return { ...credentials, expiration: new Date(credentials.expiration) };
}
