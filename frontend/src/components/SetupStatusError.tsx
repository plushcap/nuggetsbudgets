import React from 'react';
import { Box, Button, Text } from '@radix-ui/themes';
import { errorRequestId } from '../utils/errors';
import AuthCard from './AuthCard';
import AuthPage from './AuthPage';
import FormActions from './FormActions';

/**
 * Sign-in's and first-run setup's screen when the server didn't say whether setup has
 * run. Sending a family to "Set up your admin account" because a restart was slow would
 * read as their data being gone. It stands where the sign-in card would, on the same navy:
 * what happened, a server error's request id (so a report can quote it) and a retry.
 */
export const SetupStatusError: React.FC<{ error: unknown; onRetry: () => void; retrying: boolean }> = ({
  error,
  onRetry,
  retrying,
}) => {
  const requestId = errorRequestId(error);
  return (
    <AuthPage>
      <Box role="alert" width="100%">
        <AuthCard
          title="Can't reach Nuggets"
          subtitle="The server didn't answer. It may be restarting after an update; try again in a moment."
        >
          {requestId && (
            <Text as="p" size="1" color="gray" className="tabular-nums">
              Reference {requestId}
            </Text>
          )}
          <FormActions>
            <Button size="3" onClick={onRetry} loading={retrying}>
              Try again
            </Button>
          </FormActions>
        </AuthCard>
      </Box>
    </AuthPage>
  );
};
