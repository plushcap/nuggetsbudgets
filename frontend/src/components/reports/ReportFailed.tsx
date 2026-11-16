import React from 'react';
import { Button, Flex } from '@radix-ui/themes';
import Notice from '../Notice';

interface ReportFailedProps {
  /** What didn't load ("The statement didn't load"). */
  title: string;
  onRetry: () => void;
  retrying?: boolean;
}

/** A report's figures didn't load: it says so in place, with a retry, so the page needs no toast. */
const ReportFailed: React.FC<ReportFailedProps> = ({ title, onRetry, retrying = false }) => (
  <Flex direction="column" align="start" gap="3">
    <Notice tone="danger" title={title}>
      The figures couldn&apos;t be read just now. Try again in a moment.
    </Notice>
    <Button size="2" variant="soft" color="gray" onClick={onRetry} loading={retrying}>
      Try again
    </Button>
  </Flex>
);

export default ReportFailed;
