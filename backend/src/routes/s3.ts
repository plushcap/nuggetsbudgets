import express, { type Response, type Router } from 'express';
import { s3ConfigRequestSchema, s3CertificateRequestSchema, s3SettingsRequestSchema, type S3CertificateRequest, type S3ConfigRequest, type S3SettingsRequest } from '@nuggets/shared';
import { validateBody } from '../middleware/validate.js';
import { createLogger } from '../utils/logger.js';
import { authHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';
import type { RouteDependencies } from './dependencies.js';

const logger = createLogger({ service: 'S3Route' });

/**
 * The S3 bucket backups are copied to (/api/s3). Backups are whole-deployment archives, so this
 * is a deployment admin's to set up: mounted behind authenticateToken and
 * requireDeploymentAdmin. A refusal (not connected, AWS didn't let this server in, no key to
 * seal the certificate's with) is a DomainError the route wrapper answers.
 */
export function createS3Routes({ s3BackupService }: Pick<RouteDependencies, 's3BackupService'>): Router {
  const router = express.Router();

  /** GET /api/s3/status: the certificate, the bucket, and how the last copy went. Asks AWS nothing. */
  router.get('/status', authHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.json({ success: true, ...(await s3BackupService.status()) });
  }));

  /** GET /api/s3/files: the backups in the bucket, with their sizes there. */
  router.get('/files', authHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.json({ success: true, files: await s3BackupService.listFiles() });
  }));

  /**
   * POST /api/s3/certificate: make this server a certificate for AWS, if it has none or to replace it.
   * Its private key stays on the server, sealed.
   */
  router.post('/certificate', validateBody(s3CertificateRequestSchema), authHandler(async (req: AuthenticatedRequest, res: Response) => {
    const made = await s3BackupService.createCertificate(req.body as S3CertificateRequest);
    if (made) logger.info({ userId: req.user.userId }, 'New certificate made for S3 backup copies');
    res.json({ success: true, message: made ? 'Certificate made' : 'This server has a certificate already' });
  }));

  /** GET /api/s3/template: the CloudFormation template that sets AWS up for this server's certificate. */
  router.get('/template', authHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.json({ success: true, ...(await s3BackupService.template()) });
  }));

  /** PUT /api/s3/config: connect to the bucket, once AWS lets this server in, and start copying the backups there are. */
  router.put('/config', validateBody(s3ConfigRequestSchema), authHandler(async (req: AuthenticatedRequest, res: Response) => {
    await s3BackupService.connect(req.body as S3ConfigRequest);
    logger.info({ userId: req.user.userId }, 'S3 backup copies connected');
    await s3BackupService.startCopy();
    res.json({ success: true, message: 'Connected to S3' });
  }));

  /** POST /api/s3/settings: whether each new backup is copied. */
  router.post('/settings', validateBody(s3SettingsRequestSchema), authHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { autoCopy } = req.body as S3SettingsRequest;
    await s3BackupService.setAutoCopy(autoCopy);
    logger.info({ userId: req.user.userId, autoCopy }, 'S3 backup settings updated');
    res.json({ success: true, message: 'Settings updated' });
  }));

  /** POST /api/s3/copy: copy the backups the bucket doesn't have, in the background; GET /status says how it went. */
  router.post('/copy', authHandler(async (req: AuthenticatedRequest, res: Response) => {
    await s3BackupService.startCopy();
    logger.info({ userId: req.user.userId }, 'Copying backups to S3 started by hand');
    res.status(202).json({ success: true, message: 'Copying started' });
  }));

  /** DELETE /api/s3/config: forget the bucket and the certificate. The copies in the bucket stay. */
  router.delete('/config', authHandler(async (req: AuthenticatedRequest, res: Response) => {
    await s3BackupService.disconnect();
    logger.info({ userId: req.user.userId }, 'S3 backup copies disconnected');
    res.json({ success: true, message: 'S3 disconnected' });
  }));

  return router;
}
