import { Router, type Response } from 'express';
import { activityKindRenameSchema, activityTypeCreateSchema, activityTypeUpdateSchema } from '@nuggets/shared';
import { validateBody } from '../middleware/validate.js';
import { createActivityType, deleteActivityType, listActivityTypes, renameActivityKind, renameActivityType } from '../services/activity/types.js';
import { tenantHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';

/**
 * The investment activity types (/api/activity-types; services/activity/types.ts): the built-in
 * kinds, which a household renames, and its own under them. Any member reads and writes them; each
 * write answers the whole list. A transaction's is PUT /api/transactions/:uuid/activity.
 */
export function createActivityTypeRoutes(): Router {
  const router = Router();

  router.get('/', tenantHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.json(await listActivityTypes());
  }));

  router.post('/', validateBody(activityTypeCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await createActivityType(req.body));
  }));

  router.put('/kinds', validateBody(activityKindRenameSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await renameActivityKind(req.body));
  }));

  router.put('/:uuid', validateBody(activityTypeUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await renameActivityType(String(req.params.uuid), req.body.name));
  }));

  router.delete('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await deleteActivityType(String(req.params.uuid)));
  }));

  return router;
}
