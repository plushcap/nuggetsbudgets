import React from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { Box, Flex, Text } from '@radix-ui/themes';
import { Dot } from './StatusDot';
import { TONE_TEXT, classes, type StatusTone, type TextTone } from './displayTones';

export interface AttentionItem {
  /** A stable key; the `to` is used without one. */
  key?: string;
  /** Where the row leads: the screen that fixes it. */
  to: string;
  /** What needs attention ("Overspent budget items"). */
  label: React.ReactNode;
  /** A line under it ("Was due on the 9th"). */
  detail?: React.ReactNode;
  /** The dot before the label: how pressing it is. No dot without one (a plain list of links). */
  tone?: StatusTone;
  /** The figure on the right: a count, an amount. */
  value?: React.ReactNode;
  /** The figure's colour. Default: ink. */
  valueTone?: TextTone;
}

export interface AttentionListProps {
  items: readonly AttentionItem[];
  /** Under the rows, in the list's padding: a quiet status line ("9 of 10 bank connections healthy"). */
  footer?: React.ReactNode;
  /** What to say when there are no rows. Default "Nothing needs attention." */
  emptyText?: React.ReactNode;
  /** The list's name for a screen reader, when the card around it doesn't name it. */
  label?: string;
  className?: string;
}

/**
 * Rows that each lead somewhere: a status dot, a label and a line of detail, a figure, a
 * chevron. Each row is one real link (the whole row), so the keyboard reaches it and a screen
 * reader reads it as one. It has no card of its own: put it in a SectionCard's unpadded body.
 * Without tones or values it is a plain list of links (the Reports page's "All reports").
 */
const AttentionList: React.FC<AttentionListProps> = ({ items, footer, emptyText = 'Nothing needs attention.', label, className }) => (
  <Box className={className}>
    {items.length === 0 ? (
      <Box px="20px" py="5">
        <Text as="p" size="2" color="gray">
          {emptyText}
        </Text>
      </Box>
    ) : (
      <Box asChild m="0" p="0">
        <ul className="list-none" {...(label ? { 'aria-label': label } : {})}>
          {items.map((item, at) => (
            <li key={item.key ?? `${item.to}-${at}`} className={classes((at < items.length - 1 || !!footer) && 'border-b border-[var(--hairline-soft)]')}>
              <Flex asChild align="center" gap="3" px="20px" py="14px">
                <Link to={item.to} className="link-row">
                  {item.tone && <Dot tone={item.tone} size="2" />}
                  <Flex direction="column" flexGrow="1" minWidth="0">
                    <Text as="span" size="2" weight="medium">
                      {item.label}
                    </Text>
                    {item.detail && (
                      <Text as="span" color="gray" className="note-text">
                        {item.detail}
                      </Text>
                    )}
                  </Flex>
                  {item.value !== undefined && item.value !== null && (
                    <Text as="span" size="2" weight="bold" className={classes('tabular-nums whitespace-nowrap', TONE_TEXT[item.valueTone ?? 'ink'])}>
                      {item.value}
                    </Text>
                  )}
                  <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-[var(--gray-8)]" />
                </Link>
              </Flex>
            </li>
          ))}
        </ul>
      </Box>
    )}
    {footer && (
      <Flex align="center" gap="2" px="20px" py="3">
        {footer}
      </Flex>
    )}
  </Box>
);

export default AttentionList;
