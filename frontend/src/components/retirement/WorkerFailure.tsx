import React from 'react';
import { Button } from '@radix-ui/themes';
import { RotateCw } from 'lucide-react';

/** What a failed answer says, wherever it would have been. */
export const WORKER_FAILED_TEXT = 'Couldn’t work this out';

/** Retry for an answer whose worker failed: a fresh worker, asked again. Named for what it retries. */
export const RetryButton: React.FC<{ onRetry: () => void; what: string; size?: '1' | '2' }> = ({ onRetry, what, size = '1' }) => (
  <Button size={size} variant="soft" color="gray" className="self-start" onClick={onRetry} aria-label={`Retry ${what}`}>
    <RotateCw size={12} aria-hidden="true" />
    Retry
  </Button>
);
