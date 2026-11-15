import React from 'react';
import { Flex } from '@radix-ui/themes';
import { cx } from './templateStyles';

interface FormActionsProps {
  /**
   * The buttons, the primary one last: `<Button size="3" variant="soft" color="gray">Cancel</Button>`
   * then `<Button size="3">Save</Button>`.
   */
  children: React.ReactNode;
  /** Something kept at the left end: a destructive or a secondary action (Delete, Reset to defaults). */
  start?: React.ReactNode;
  /** Where the buttons sit: the right (the default), or the left for a section whose action continues its text. */
  align?: 'end' | 'start';
  /** The hairline above the row; leave it out when nothing stands above the buttons. */
  divider?: boolean;
}

/**
 * A form's or a settings section's closing row of buttons: under a hairline, at the bottom
 * right, the primary button last. On a phone the row wraps and stays right-aligned.
 */
const FormActions: React.FC<FormActionsProps> = ({ children, start, align = 'end', divider = true }) => (
  <Flex
    align="center"
    justify={start ? 'between' : align}
    gap="2"
    wrap="wrap"
    {...(divider ? { pt: '4' as const } : {})}
    className={cx(divider && 'border-t border-[var(--hairline-soft)]')}
  >
    {start && (
      <Flex align="center" gap="2" wrap="wrap">
        {start}
      </Flex>
    )}
    <Flex align="center" justify={align} gap="2" wrap="wrap" {...(start ? { ml: 'auto' as const } : { flexGrow: '1' as const })}>
      {children}
    </Flex>
  </Flex>
);

export default FormActions;
