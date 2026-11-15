import { Router, Response } from 'express';
import multer from 'multer';
import { tenantHandler, AuthenticatedRequest } from '../utils/routeHandler.js';
import { validateBody } from '../middleware/validate.js';
import { institutionCreateSchema, institutionUpdateSchema, type InstitutionWriteInput } from '@nuggets/shared';
import { createLogger } from '../utils/logger.js';
import { InstitutionService } from '../services/institutions/InstitutionService.js';
import { imageFileFilter, IMAGE_UPLOAD_LIMITS } from '../utils/imageUpload.js';
import { refuseNulFields } from '../middleware/nulText.js';

const logger = createLogger({ service: 'InstitutionsRoute' });

// An institution's logo is stored in the database (stored_images), so it rides the backup.
// Buffered in memory, bounded by IMAGE_UPLOAD_LIMITS, and filtered on its extension and type
// here; storeImage then reads its type from its bytes and strips its metadata. The router is
// mounted behind authenticateToken, resolveTenant and requireTenantMember, so a request is
// authorized before multer reads a byte of it.
const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: IMAGE_UPLOAD_LIMITS,
  fileFilter: imageFileFilter,
});

/**
 * A ledger's institutions (/api/institutions): list, read, create, rename, delete, and a
 * logo uploaded, replaced or removed (POST / DELETE /:uuid/logo). The
 * handlers check the body (institutionCreateSchema / institutionUpdateSchema) and call
 * InstitutionService; its refusals (InstitutionError: not found, accounts still at it) are
 * answered by the route wrapper. Log lines carry ids, never an institution's name.
 */
export function createInstitutionsRoutes(): Router {
  const router = Router();
  const institutions = new InstitutionService();

  router.get('/', tenantHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.status(200).json(await institutions.list());
  }));

  router.get('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await institutions.find(String(req.params.uuid)));
  }));

  router.post('/', validateBody(institutionCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const created = await institutions.create(req.body as InstitutionWriteInput);
    logger.info({ userId: req.user.userId, institutionId: created.id }, 'Institution created');
    res.status(201).json(created);
  }));

  router.put('/:uuid', validateBody(institutionUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const uuid = String(req.params.uuid);
    const updated = await institutions.update(uuid, req.body as InstitutionWriteInput);
    logger.info({ userId: req.user.userId, institutionUuid: uuid, institutionId: updated.id }, 'Institution updated');
    res.json(updated);
  }));

  /** POST /api/institutions/:uuid/logo (multipart, field `logo`): give the institution a logo, replacing any. */
  router.post('/:uuid/logo', logoUpload.single('logo'), refuseNulFields, tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!req.file) {
      res.status(400).json({ error: 'No logo file provided', code: 'VALIDATION_ERROR' });
      return;
    }
    const uuid = String(req.params.uuid);
    const updated = await institutions.setLogo(uuid, req.file, req.user.userId);
    logger.info({ userId: req.user.userId, institutionId: updated.id }, 'Institution logo uploaded');
    res.json(updated);
  }));

  /** DELETE /api/institutions/:uuid/logo: take the institution's logo off it. */
  router.delete('/:uuid/logo', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const updated = await institutions.removeLogo(String(req.params.uuid));
    logger.info({ userId: req.user.userId, institutionId: updated.id }, 'Institution logo removed');
    res.json(updated);
  }));

  router.delete('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const uuid = String(req.params.uuid);
    const deleted = await institutions.remove(uuid);
    logger.info({ userId: req.user.userId, institutionUuid: uuid, institutionId: deleted.id }, 'Institution deleted');
    res.json({
      success: true,
      deleted,
      message: 'Institution deleted successfully',
    });
  }));

  return router;
}
