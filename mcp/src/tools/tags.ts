import { z } from 'zod';
import { TAG_REPORT_FLOW_MEASURES } from '@nuggets/shared';
import { apiPath } from '../client.js';
import { defineTools, definedFields } from './helpers.js';

/**
 * Tag tools.
 *
 * Tags in Nuggets are hierarchical (up to 4 levels deep). Each tag has a
 * uuid (used in URLs) AND a numeric id (used for parent_id references).
 * `list_tags` returns both, so when creating child tags an agent can pull the
 * parent's `id` from a previous list_tags call.
 *
 * Tag→transaction linking uses the UUID-based endpoint on the transactions
 * side (POST /api/transactions/:uuid/tags/:tagUuid), which is idempotent
 * (ON CONFLICT DO NOTHING). The same shape works for removal.
 *
 * REPORT ROOTS
 * Top-level tags can be marked as report roots ("report namespaces") via
 * `set_tag_report_root`: the root tag plus its descendant tree, which the Sankey report
 * reads. A transaction or budget item carries at most ONE tag of each root; tagging one
 * by hand with a tag of a root replaces the root's tag it had.
 *
 * AUTOMATIC TAGS come from tag rules (tagRules.ts); the tagging answers say how each tag
 * came (`tagging_type`, `tag_rule_uuid`, `tag_rule_name`). A tag taken off by hand stays
 * off: no rule puts it back.
 *
 * A savings goal isn't a budget item and takes no tags.
 */

/** A rule's name can be a merchant's (a rule made from a merchant's automatic tag), which a bank's payee can create. */
const TAGGING_UNTRUSTED_FIELDS = ['tag_rule_name'] as const;

/** How the tagging answers say where each tag came from. */
const TAGGING_ORIGIN =
  'Each tag says how it came: tagging_type manual (a person, or a one-way tag rule, added it: it stays until a person takes it off) or auto (a two-way tag rule keeps it, and it comes off when no rule gives it), with tag_rule_uuid and tag_rule_name of the rule that added it (null for a person’s).';

/** What a hand tag does to a report root's tag and to the rules; `rule` is the tag rule that would do it for many. */
const handTag = (rule: string) =>
  'A tag of a report root (list_report_roots) replaces the tag of that root it had, a person’s or a rule’s: there is one tag a root, and a hand tag of a root wins over every tag rule. A rule’s tag added by hand becomes a hand tag, and a tag taken off by hand before can come back this way. ' +
  `To tag everything that matches a condition, now and from now on, make a tag rule (${rule}) instead of tagging one at a time.`;

export const TAG_TOOLS = defineTools((tool) => {
  tool({
    name: 'list_tags',
    title: 'List tags',
    description:
      'Return all tags with hierarchy info (level, parent, transaction count). Use this to find tag uuids before adding them to transactions, or to find parent ids before creating child tags.',
    inputSchema: {},
    readOnly: true,
    routes: ['GET /api/tags'],
    handler: async (_args, { client }) => client.get('/api/tags'),
  });

  tool({
    name: 'get_tag',
    title: 'Get tag',
    description: 'Fetch a single tag by uuid, including hierarchy path and counts.',
    inputSchema: { uuid: z.string().uuid() },
    readOnly: true,
    routes: ['GET /api/tags/:uuid'],
    handler: async ({ uuid }, { client }) => client.get(apiPath`/api/tags/${uuid}`),
  });

  tool({
    name: 'create_tag',
    title: 'Create tag',
    description:
      'Create a new tag. Only `name` is required. To create a child tag, supply the parent’s numeric `parentId` (from list_tags). Hierarchy is capped at 4 levels. Report-root and flow-measure flags are set separately via `set_tag_report_root`; tag rules (create_tag_rule) give a tag automatically.',
    inputSchema: {
      name: z.string().min(1).max(100),
      color: z.string().optional().describe('Hex color, e.g. "#3B82F6". Defaults to a Nuggets blue.'),
      icon: z.string().optional().describe('Lucide icon name. Defaults to "Tag".'),
      description: z.string().optional(),
      parentId: z.coerce.number().int().optional().describe('Numeric id of the parent tag. Pull from list_tags.'),
      sortOrder: z.coerce.number().int().optional(),
      isActive: z.boolean().optional(),
    },
    destructive: false,
    level: 2,
    routes: ['POST /api/tags'],
    handler: async (args, { client }) =>
      client.post('/api/tags', {
        name: args.name,
        ...definedFields(args, {
          color: 'color',
          icon: 'icon',
          description: 'description',
          parentId: 'parent_id',
          sortOrder: 'sort_order',
          isActive: 'is_active',
        }),
      }),
  });

  tool({
    name: 'update_tag',
    title: 'Update tag',
    description:
      'Update an existing tag. The backend’s PUT requires `name`, so this tool first GETs the current tag and merges your changes on top before sending the PUT — unsent fields stay as-is.',
    inputSchema: {
      uuid: z.string().uuid(),
      name: z.string().min(1).max(100).optional(),
      color: z.string().optional(),
      icon: z.string().optional(),
      description: z.string().nullable().optional(),
      parentId: z.coerce.number().int().nullable().optional(),
      sortOrder: z.coerce.number().int().optional(),
      isActive: z.boolean().optional(),
    },
    destructive: true,
    level: 3,
    routes: ['GET /api/tags/:uuid', 'PUT /api/tags/:uuid'],
    handler: async (args, { client }) => {
      const current = await client.get<{
        name?: string;
        color?: string | null;
        icon?: string | null;
        description?: string | null;
        parent_id?: number | null;
        sort_order?: number | null;
        is_active?: boolean | null;
      }>(apiPath`/api/tags/${args.uuid}`);

      const body: Record<string, unknown> = {
        name: args.name ?? current.name,
        color: args.color !== undefined ? args.color : current.color,
        icon: args.icon !== undefined ? args.icon : current.icon,
        description: args.description !== undefined ? args.description : current.description,
        parent_id: args.parentId !== undefined ? args.parentId : current.parent_id,
        sort_order: args.sortOrder !== undefined ? args.sortOrder : current.sort_order,
        is_active: args.isActive !== undefined ? args.isActive : current.is_active,
      };

      return client.put(apiPath`/api/tags/${args.uuid}`, body);
    },
  });

  // -- Transaction tagging --

  tool({
    name: 'list_transaction_tags',
    title: 'List tags on a transaction',
    description: 'Return all tags currently associated with a transaction, by name, with their hierarchy path. ' + TAGGING_ORIGIN,
    inputSchema: { transactionUuid: z.string().uuid() },
    readOnly: true,
    routes: ['GET /api/tags/transaction/:transactionUuid'],
    untrustedFields: TAGGING_UNTRUSTED_FIELDS,
    handler: async ({ transactionUuid }, { client }) =>
      client.get(apiPath`/api/tags/transaction/${transactionUuid}`),
  });

  tool({
    name: 'add_tag_to_transaction',
    title: 'Tag a transaction',
    description:
      'Apply a tag to a transaction by hand. Idempotent — calling it twice with the same pair is a no-op rather than an error. ' + handTag('create_tag_rule'),
    inputSchema: {
      transactionUuid: z.string().uuid(),
      tagUuid: z.string().uuid(),
    },
    destructive: false,
    level: 2,
    routes: ['POST /api/transactions/:uuid/tags/:tagUuid'],
    handler: async ({ transactionUuid, tagUuid }, { client }) =>
      client.post(apiPath`/api/transactions/${transactionUuid}/tags/${tagUuid}`),
  });

  tool({
    name: 'remove_tag_from_transaction',
    title: 'Remove a tag from a transaction',
    description:
      'Detach a tag from a transaction. No-op if the tag wasn’t attached. A tag a person takes off stays off: no tag rule puts it back (another rule may give another tag of its report root). To stop a rule tagging, change or turn off the rule (update_tag_rule).',
    inputSchema: {
      transactionUuid: z.string().uuid(),
      tagUuid: z.string().uuid(),
    },
    destructive: true,
    level: 2,
    routes: ['DELETE /api/transactions/:uuid/tags/:tagUuid'],
    handler: async ({ transactionUuid, tagUuid }, { client }) =>
      client.request('DELETE', apiPath`/api/transactions/${transactionUuid}/tags/${tagUuid}`),
  });

  // -- Report namespaces --

  tool({
    name: 'list_report_roots',
    title: 'List report-root tags',
    description:
      'Return all tags marked as report roots (report namespaces, is_report_root = true), with their flow measure, descendant count, and how many budget items are tagged inside the root (budget_item_tagging_count). Use this to discover the roots before tagging transactions or budget items, writing tag rules for them, or running a Sankey report. A transaction or budget item has at most one tag of each root.',
    inputSchema: {},
    readOnly: true,
    routes: ['GET /api/tags/report-roots'],
    handler: async (_args, { client }) => client.get('/api/tags/report-roots'),
  });

  tool({
    name: 'set_tag_report_root',
    title: 'Mark a tag as a report root (or unmark it)',
    description:
      'Set or unset a top-level tag as a report root (a report namespace: the tag and its tree, which the Sankey report reads). Only level-0 tags (parent_id = null) qualify. A transaction or budget item has at most one tag of a root: inside one, the first matching tag rule in the ledger’s order gives it (reorder_tag_rules), and a hand tag wins. Marking a tag a root that a transaction or budget item has two tags of by hand is refused (409 NAMESPACE_CONFLICT): take one off first. Marking or unmarking a root runs the tag rules again (seconds on a big ledger). Optionally set the flow measure: "actual" (the transactions, the default) or "allocated" (the budget items’ planned amounts, which the app calls Planned).',
    inputSchema: {
      uuid: z.string().uuid(),
      isReportRoot: z.boolean(),
      reportFlowMeasure: z.enum(TAG_REPORT_FLOW_MEASURES).optional()
        .describe('Only meaningful when isReportRoot is true: "actual" (the default) or "allocated".'),
    },
    destructive: true,
    level: 3,
    routes: ['PUT /api/tags/:uuid/report-root'],
    handler: async (args, { client }) =>
      client.put(apiPath`/api/tags/${args.uuid}/report-root`, {
        is_report_root: args.isReportRoot,
        ...definedFields(args, { reportFlowMeasure: 'report_flow_measure' }),
      }),
  });

  // -- Budget-item tagging --

  tool({
    name: 'list_budget_item_tags',
    title: 'List tags on a budget item',
    description:
      'Return all tags currently applied to the given budget item, by report root (report_root_id / report_root_uuid / report_root_name; none last), then name. ' + TAGGING_ORIGIN,
    inputSchema: { budgetItemUuid: z.string().uuid() },
    readOnly: true,
    routes: ['GET /api/tags/budget-items/:budgetItemUuid/tags'],
    untrustedFields: TAGGING_UNTRUSTED_FIELDS,
    handler: async ({ budgetItemUuid }, { client }) =>
      client.get(apiPath`/api/tags/budget-items/${budgetItemUuid}/tags`),
  });

  tool({
    name: 'add_tag_to_budget_item',
    title: 'Add a tag to a budget item',
    description:
      'Attach a tag to a budget item by hand (the Sankey report’s Planned measure counts its planned amounts by its tag). A tag it has by hand already is refused (409). ' + handTag('create_tag_rule with appliesTo budget_items'),
    inputSchema: {
      budgetItemUuid: z.string().uuid(),
      tagId: z.coerce.number().int().describe('Numeric id of the tag (from list_tags).'),
    },
    destructive: false,
    level: 3,
    routes: ['POST /api/tags/budget-items/:budgetItemUuid/tags'],
    handler: async ({ budgetItemUuid, tagId }, { client }) =>
      client.post(apiPath`/api/tags/budget-items/${budgetItemUuid}/tags`, { tag_id: tagId }),
  });

  tool({
    name: 'remove_tag_from_budget_item',
    title: 'Remove a tag from a budget item',
    description:
      'Detach a specific tag from a budget item. A tag a person takes off stays off: no tag rule puts it back (another rule may give another tag of its report root). To stop a rule tagging, change or turn off the rule (update_tag_rule).',
    inputSchema: {
      budgetItemUuid: z.string().uuid(),
      tagId: z.coerce.number().int().describe('Numeric id of the tag to remove (from list_budget_item_tags).'),
    },
    destructive: true,
    level: 3,
    routes: ['DELETE /api/tags/budget-items/:budgetItemUuid/tags/:tagId'],
    handler: async ({ budgetItemUuid, tagId }, { client }) =>
      client.request('DELETE', apiPath`/api/tags/budget-items/${budgetItemUuid}/tags/${tagId}`),
  });
});
