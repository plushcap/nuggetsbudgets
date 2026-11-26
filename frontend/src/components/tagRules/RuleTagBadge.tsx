import React from 'react';
import { Badge } from '@radix-ui/themes';
import { FolderOpen } from 'lucide-react';
import type { TagRule } from '../../services/api/tagRules';
import { chosenColourProps } from '../../utils/textColor';

/**
 * What a rule gives, as a badge: its tag in the tag's own colour, named by its path ("Home ›
 * Utilities"), or a category rule's category by its path, with a folder.
 */
const RuleTagBadge: React.FC<{ rule: Pick<TagRule, 'tag' | 'category'>; size?: '1' | '2' }> = ({ rule, size = '2' }) => {
  if (rule.tag) {
    return (
      <Badge size={size} {...chosenColourProps(rule.tag.color, 'gray')}>
        {rule.tag.hierarchy_path || rule.tag.name}
      </Badge>
    );
  }
  return (
    <Badge size={size} color="gray" variant="soft">
      <FolderOpen aria-hidden size={12} />
      {rule.category?.path || rule.category?.name || 'A deleted category'}
    </Badge>
  );
};

export default RuleTagBadge;
