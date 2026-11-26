import { Router, type Response } from 'express';
import {
  tagRuleListQuery,
  tagRuleOrderSchema,
  tagRuleTestSchema,
  tagRuleWriteSchema,
  type TagRuleOrderInput,
  type TagRuleTestInput,
  type TagRuleWriteInput,
} from '@nuggets/shared';
import { tenantHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';
import { parsedQuery, validateBody, validateQuery } from '../middleware/validate.js';
import { TagRuleService } from '../services/tagRules/TagRuleService.js';

/**
 * The tag rules (services/tagRules): the ledger's ordered list, one rule, writing them, and
 * what a draft rule's conditions match now. Every write runs the rules again over the ledger
 * before it commits, so the answer's counts are what the rules tag.
 */
export function createTagRulesRoutes(): Router {
  const router = Router();
  const rules = new TagRuleService();

  router.get('/', validateQuery(tagRuleListQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json({ rules: await rules.list(parsedQuery(req, tagRuleListQuery)) });
  }));

  router.post('/test', validateBody(tagRuleTestSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await rules.test(req.body as TagRuleTestInput));
  }));

  router.put('/order', validateBody(tagRuleOrderSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { uuids, gives } = req.body as TagRuleOrderInput;
    res.json({ rules: await rules.reorder(uuids, gives) });
  }));

  router.get('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await rules.get(String(req.params.uuid)));
  }));

  router.post('/', validateBody(tagRuleWriteSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await rules.create(req.body as TagRuleWriteInput, req.user.userId));
  }));

  router.put('/:uuid', validateBody(tagRuleWriteSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await rules.update(String(req.params.uuid), req.body as TagRuleWriteInput, req.user.userId));
  }));

  router.delete('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await rules.remove(String(req.params.uuid));
    res.json({ success: true, message: 'Tag rule deleted' });
  }));

  return router;
}
