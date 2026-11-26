import React from 'react';
import { Badge, Box, Flex, Text, Tooltip } from '@radix-ui/themes';
import { Wand2 } from 'lucide-react';
import TagSelector, { type Tag } from '../TagSelector';
import { chosenColourProps } from '../../utils/textColor';
import { TAKEN_OFF_STAYS_OFF, tagRuleOrigin } from '../tagRules/tagOrigin';
import { FieldCaption, ReadOnlyValue } from './TransactionFieldParts';

const CAPTION_ID = 'transaction-tags';
const HINT_ID = 'transaction-tags-hint';

interface TransactionTagsFieldProps {
  editing: boolean;
  /** The transaction's tags (with who put each on: a person or a tag rule, when the tag list says). */
  selectedTags: Tag[];
  /** The ledger's tags, to pick from. */
  tags: Tag[];
  onChange: (tags: Tag[]) => void;
}

/**
 * The transaction's own tags (a split parent's splits have theirs: the split card shows them). A
 * tag a rule put on is marked with the rule's name; one taken off stays off.
 */
export const TransactionTagsField: React.FC<TransactionTagsFieldProps> = ({ editing, selectedTags, tags, onChange }) => (
  <Box>
    <FieldCaption id={CAPTION_ID}>Tags</FieldCaption>
    {editing ? (
      <>
        <TagSelector
          aria-labelledby={CAPTION_ID}
          aria-describedby={HINT_ID}
          selectedTags={selectedTags}
          onChange={onChange}
          tags={tags}
          placeholder="Add tags..."
          chipOrigin={tagRuleOrigin}
        />
        <Text as="p" id={HINT_ID} size="1" color="gray" mt="1">
          {TAKEN_OFF_STAYS_OFF}
        </Text>
      </>
    ) : (
      <ReadOnlyValue>
        {selectedTags.length > 0 ? (
          <Flex gap="2" wrap="wrap">
            {selectedTags.map((tag) => {
              const origin = tagRuleOrigin(tag);
              const badge = (
                <Badge key={tag.id} size="2" {...chosenColourProps(tag.color)}>
                  {tag.name}
                  {origin && <Wand2 role="img" aria-label={origin} size={12} />}
                </Badge>
              );
              return origin ? (
                <Tooltip key={tag.id} content={origin}>
                  {badge}
                </Tooltip>
              ) : (
                badge
              );
            })}
          </Flex>
        ) : (
          <Text color="gray">No tags</Text>
        )}
      </ReadOnlyValue>
    )}
  </Box>
);
