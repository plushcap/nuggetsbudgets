import React, { useEffect, useRef, useState } from 'react';
import { Box, Button, Card, Flex, Heading, Text } from '@radix-ui/themes';
import { Check, Copy } from 'lucide-react';
import toast from 'react-hot-toast';
import NavySurface from './NavySurface';
import { CARD_PAD, SMALL_TEXT, cx, scaled } from './templateStyles';

interface CopyableCodeProps {
  /** What the snippet is ("Claude Code"): the block's heading, and the Copy button's name. */
  title: string;
  /** A line under the heading: where to run it. */
  description?: React.ReactNode;
  /** The text to show and to copy, exactly. */
  code: string;
  /**
   * Wrap long lines (a token, a URL) rather than scroll them sideways. Leave it off for a
   * command or a config file, whose line breaks matter.
   */
  wrap?: boolean;
  /** Draw it without the card: inside a dialog or another section. */
  plain?: boolean;
  /** Called after a copy that worked (to note that a token was copied). */
  onCopy?: () => void;
}

/**
 * A snippet to copy: its heading with a Copy button, a line of explanation, and the text in a
 * navy block in the monospace face. The button says "Copied" for a moment after a copy; a
 * browser that refuses the clipboard gets a toast saying to select the text instead.
 */
const CopyableCode: React.FC<CopyableCodeProps> = ({ title, description, code, wrap = false, plain = false, onCopy }) => {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      toast.error('Failed to copy. Select the text and copy it yourself.');
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
    onCopy?.();
  };

  const block = (
    <Flex direction="column" gap="3">
      <Flex justify="between" align="center" gap="3">
        <Heading as="h3" size="3" weight="bold" className="text-[length:calc(15px*var(--scaling))]">
          {title}
        </Heading>
        <Button type="button" size="2" variant="soft" color="gray" onClick={copy} aria-label={`Copy ${title}`}>
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
        </Button>
      </Flex>
      {description && (
        <Text as="p" color="gray" className={SMALL_TEXT}>
          {description}
        </Text>
      )}
      <NavySurface className="rounded-[var(--radius-2)]">
        <Box asChild p={scaled(14)} overflowX="auto" tabIndex={0}>
          <pre
            className={cx(
              'font-[family-name:var(--code-font-family)] text-[length:var(--font-size-1)] leading-[calc(18px*var(--scaling))] text-[var(--accent-11)]',
              wrap ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre',
            )}
          >
            {code}
          </pre>
        </Box>
      </NavySurface>
    </Flex>
  );
  return plain ? block : <Card className={CARD_PAD}>{block}</Card>;
};

export default CopyableCode;
