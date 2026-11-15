import React, { useId, useMemo, useState } from 'react';
import { Flex, Select, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import {
  setBudgetItemNamespaceTag,
  type ReportRoot,
  type Tag
} from '../services/api';
import { useReportRootsQuery, useTagsQuery, useBudgetItemTagsQuery } from '../hooks/queries';
import { logger } from '../utils/logger';
import { errorMessage, errorResponseMessage } from '../utils/errors';
import SectionCard from './SectionCard';
import { FormField, fieldHintId } from './FormSection';
import { SMALL_TEXT } from './templateStyles';

interface Props {
  /** Budget item UUID. When null/undefined, the section renders disabled with an explanation. */
  budgetItemUuid?: string | null | undefined;
  /**
   * `card` (the default): a side card of its own, titled "Report tags". `fields`: the selects
   * alone, each a `FormField`, for a `FormSection` of a form that already has a card.
   */
  variant?: 'card' | 'fields';
}

/** The select's "no tag" choice: a Radix Select.Item's value can't be empty. */
const NO_TAG = 'none';

interface NamespaceState {
  selectedTagUuid: string | null;
  saving: boolean;
}

/**
 * Renders one single-select dropdown per report namespace. Each selection is
 * persisted immediately via the namespace-replace endpoint.
 *
 * If the host page is creating a brand-new budget item (no uuid yet), the
 * section explains that and stays hidden until after save — keeps the UX
 * simple instead of buffering selections client-side.
 */
const BudgetItemNamespaceTags: React.FC<Props> = ({ budgetItemUuid, variant = 'card' }) => {
  const idPrefix = useId();
  const { data: reportRoots = [], isLoading: rootsLoading } = useReportRootsQuery();
  const { data: allTags = [], isLoading: tagsLoading } = useTagsQuery();
  const loading = rootsLoading || tagsLoading;
  const budgetItemTagsQuery = useBudgetItemTagsQuery(budgetItemUuid ?? undefined);
  const [byNamespace, setByNamespace] = useState<Record<string, NamespaceState>>({});

  // Pre-populate the dropdowns from the budget item's current namespace taggings,
  // again whenever a new answer arrives (adjusted while rendering, not in an effect).
  // No item: nothing is selected. A query still loading keeps what is shown.
  const taggings = budgetItemUuid ? budgetItemTagsQuery.data : null;
  const [seededFrom, setSeededFrom] = useState<typeof taggings>(undefined);
  if (taggings !== seededFrom) {
    setSeededFrom(taggings);
    if (taggings === null) {
      setByNamespace({});
    } else if (taggings) {
      const next: Record<string, NamespaceState> = {};
      for (const t of taggings) {
        if (t.report_root_uuid) {
          next[t.report_root_uuid] = { selectedTagUuid: t.uuid, saving: false };
        }
      }
      setByNamespace(next);
    }
  }

  // Group tags by their root id for fast lookup
  const descendantsByRootId = useMemo(() => {
    const result: Record<number, Tag[]> = {};
    for (const root of reportRoots) result[root.id] = [];
    // Walk the tag tree: a tag belongs to a root if any ancestor id matches the root id.
    // We approximate by checking hierarchy_path's prefix against the root's name —
    // simpler is to walk parents using the flat tag list.
    const byId = new Map<number, Tag>();
    for (const t of allTags) byId.set(t.id, t);

    const findRootOf = (tag: Tag): number | null => {
      let current: Tag | undefined = tag;
      while (current) {
        if (current.parent_id === null) {
          return current.is_report_root ? current.id : null;
        }
        current = byId.get(current.parent_id);
      }
      return null;
    };

    for (const t of allTags) {
      const rootId = findRootOf(t);
      if (rootId !== null && result[rootId] !== undefined && t.id !== rootId) {
        result[rootId].push(t);
      }
    }
    return result;
  }, [reportRoots, allTags]);

  const handleChange = async (root: ReportRoot, tagUuid: string) => {
    if (!budgetItemUuid) return;
    const normalized = tagUuid === '' || tagUuid === NO_TAG ? null : tagUuid;
    setByNamespace(prev => ({
      ...prev,
      [root.uuid]: { selectedTagUuid: normalized, saving: true }
    }));
    try {
      await setBudgetItemNamespaceTag(budgetItemUuid, root.uuid, normalized);
      toast.success(normalized === null
        ? `Cleared ${root.name} tag`
        : `Saved ${root.name} tag`);
      setByNamespace(prev => ({
        ...prev,
        [root.uuid]: { selectedTagUuid: normalized, saving: false }
      }));
    } catch (err) {
      logger.error({ err, budgetItemUuid, rootUuid: root.uuid, tagUuid: normalized }, 'Namespace tag save failed');
      toast.error(errorResponseMessage(err) ?? errorMessage(err, 'Failed to save namespace tag'));
      // Reload to get the actual server state
      try {
        const { data: tags } = await budgetItemTagsQuery.refetch();
        if (tags) {
          const found = tags.find(t => t.report_root_uuid === root.uuid);
          setByNamespace(prev => ({
            ...prev,
            [root.uuid]: { selectedTagUuid: found?.uuid ?? null, saving: false }
          }));
        }
      } catch { /* ignore */ }
    }
  };

  // Quiet while loading and when the ledger has no namespaces yet.
  if (loading || reportRoots.length === 0) return null;

  if (!budgetItemUuid) {
    const note = (
      <Text as="p" color="gray" className={SMALL_TEXT}>
        Save this item first, then come back to assign it within {reportRoots.length === 1 && reportRoots[0]
          ? `the "${reportRoots[0].name}" namespace`
          : `${reportRoots.length} report namespaces`}.
      </Text>
    );
    if (variant === 'fields') {
      return (
        <Flex direction="column" gap="6px" gridColumn="1 / -1">
          <Text as="div" weight="medium" className={SMALL_TEXT}>Report tags</Text>
          {note}
        </Flex>
      );
    }
    return <SectionCard label="Report tags" padded>{note}</SectionCard>;
  }

  const fields = reportRoots.map((root, at) => {
    const state = byNamespace[root.uuid] || { selectedTagUuid: null, saving: false };
    const options = (descendantsByRootId[root.id] || [])
      .slice()
      .sort((a, b) => (a.hierarchy_path || a.name).localeCompare(b.hierarchy_path || b.name));
    const id = `${idPrefix}-${root.uuid}`;
    // The form's first select says what these are for; the card says it once, above them.
    const hint = state.saving ? 'Saving…' : variant === 'fields' && at === 0 ? 'Where this item counts in Reports’ money flow. Saved as you choose.' : undefined;
    return (
      <FormField key={root.uuid} label={variant === 'fields' ? `Report tag: ${root.name}` : root.name} htmlFor={id} {...(hint ? { hint } : {})}>
        <Select.Root
          size="3"
          value={state.selectedTagUuid || NO_TAG}
          disabled={state.saving}
          onValueChange={(value) => void handleChange(root, value)}
        >
          <Select.Trigger id={id} {...(hint ? { 'aria-describedby': fieldHintId(id) } : {})} />
          <Select.Content>
            <Select.Item value={NO_TAG}>None</Select.Item>
            {options.map((tag) => (
              <Select.Item key={tag.id} value={tag.uuid}>
                {tag.hierarchy_path || tag.name}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </FormField>
    );
  });

  if (variant === 'fields') return <>{fields}</>;

  return (
    <SectionCard label="Report tags" description="One tag per namespace: where this counts in Reports’ money flow. Saved as you choose." padded>
      <Flex direction="column" gap="3">
        {fields}
      </Flex>
    </SectionCard>
  );
};

export default BudgetItemNamespaceTags;
