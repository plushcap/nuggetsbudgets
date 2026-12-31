import React, { useId, useState } from 'react';
import { Button, Flex, Text } from '@radix-ui/themes';
import SectionCard from '../SectionCard';
import { SMALL_TEXT, cx } from '../templateStyles';

/** Text longer than either is folded to its first lines (the `line-clamp-6` below). */
const FOLDED_LINES = 6;
const FOLDED_CHARACTERS = 240;

/**
 * How to download the account's statements, as an agent or a person wrote it: plain text with its
 * line breaks, never links or markup. It can run to pages, so a long one starts folded.
 */
const StatementInstructionsCard: React.FC<{ text: string }> = ({ text }) => {
  const [open, setOpen] = useState(false);
  const textId = useId();
  const long = text.length > FOLDED_CHARACTERS || text.split('\n').length > FOLDED_LINES;
  return (
    <SectionCard label="How to download statements" padded>
      <Flex direction="column" gap="3" align="start">
        <Text as="p" id={textId} className={cx(SMALL_TEXT, 'whitespace-pre-wrap [overflow-wrap:anywhere]', long && !open && 'line-clamp-6')}>
          {text}
        </Text>
        {long && (
          <Button type="button" variant="ghost" color="gray" size="2" aria-expanded={open} aria-controls={textId} onClick={() => setOpen(!open)}>
            {open ? 'Show less' : 'Show all'}
          </Button>
        )}
      </Flex>
    </SectionCard>
  );
};

export default StatementInstructionsCard;
