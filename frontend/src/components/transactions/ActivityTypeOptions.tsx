import React from 'react';
import { Select } from '@radix-ui/themes';
import { ACTIVITY_GROUPS, ACTIVITY_GROUP_LABELS, ACTIVITY_KINDS, ACTIVITY_KIND_INFO, CHOOSABLE_ACTIVITY_KINDS, activityGroupOf, type ActivityKind, type ActivityTypes } from '@nuggets/shared';

/**
 * The activity types as a Select's choices, by group: each built-in one by the ledger's name for
 * it, then the ledger's own under it. A built-in one's value is its kind, an own one's its uuid.
 * Until the ledger's types have loaded they are the built-in ones by their own names.
 */
const ActivityTypeOptions: React.FC<{ types: ActivityTypes | undefined }> = ({ types }) => {
  const kinds: readonly { kind: ActivityKind; name: string; types: readonly { uuid: string; name: string }[] }[] =
    types?.kinds ?? ACTIVITY_KINDS.map((kind) => ({ kind, name: ACTIVITY_KIND_INFO[kind].label, types: [] }));
  return ACTIVITY_GROUPS.map((group) => (
    <Select.Group key={group}>
      <Select.Label>{ACTIVITY_GROUP_LABELS[group]}</Select.Label>
      {kinds
        .filter(({ kind }) => activityGroupOf(kind) === group && CHOOSABLE_ACTIVITY_KINDS.includes(kind))
        .flatMap((kind) => [
          <Select.Item key={kind.kind} value={kind.kind}>
            {kind.name}
          </Select.Item>,
          ...kind.types.map((type) => (
            <Select.Item key={type.uuid} value={type.uuid}>
              {type.name}
            </Select.Item>
          )),
        ])}
    </Select.Group>
  ));
};

export default ActivityTypeOptions;
