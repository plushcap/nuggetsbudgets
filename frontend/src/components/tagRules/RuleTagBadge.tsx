import React from 'react';
import { Badge } from '@radix-ui/themes';
import type { TagRule } from '../../services/api/tagRules';
import { chosenColourProps } from '../../utils/textColor';

/** A rule's tag as a badge in the tag's own colour, named by its path ("Home › Utilities"). */
const RuleTagBadge: React.FC<{ tag: TagRule['tag']; size?: '1' | '2' }> = ({ tag, size = '2' }) => (
  <Badge size={size} {...chosenColourProps(tag.color, 'gray')}>
    {tag.hierarchy_path || tag.name}
  </Badge>
);

export default RuleTagBadge;
