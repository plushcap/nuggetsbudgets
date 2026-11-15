import React from 'react';
import { Box } from '@radix-ui/themes';
import { AuthSurface } from './AuthCard';
import PageContainer from './PageContainer';

/**
 * A whole-screen page of the sign-in family (sign-in, first-run setup, the forced password
 * change, unsubscribe): the navy surface filling the window, with the page's `auth`-width
 * container in the middle of it. Its child is an `AuthCard`, or a loader while the page finds
 * out what to show.
 *
 * The container sits in a full-width box: as a direct child of the surface's centring column
 * it would shrink to its content and stretch to the window's height, so the card came out
 * narrow and at the top.
 */
const AuthPage: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <AuthSurface>
    <Box width="100%">
      <PageContainer width="auth">{children}</PageContainer>
    </Box>
  </AuthSurface>
);

export default AuthPage;
