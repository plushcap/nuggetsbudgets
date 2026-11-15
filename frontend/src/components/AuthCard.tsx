import React from 'react';
import { Box, Card, Flex, Heading, Text } from '@radix-ui/themes';
import NavySurface, { PaperSurface } from './NavySurface';
import NuggetsLogo from './NuggetsLogo';
import { scaled } from './templateStyles';

interface AuthSurfaceProps {
  /**
   * A panel inside the app shell (page not found, an invitation) rather than the whole screen
   * (sign-in, first setup, unsubscribe).
   */
  panel?: boolean;
  children: React.ReactNode;
}

/**
 * The navy behind a sign-in or system card: the whole screen by default, with its content in
 * the middle; with `panel`, a rounded navy block inside a page of the app.
 *
 *   <AuthSurface>                              // a public page
 *     <PageContainer width="auth">
 *       <AuthCard title="Sign in">…</AuthCard>
 *     </PageContainer>
 *   </AuthSurface>
 *
 *   <PageContainer>                            // inside the app shell
 *     <AuthSurface panel>
 *       <AuthCard title="Page not found">…</AuthCard>
 *     </AuthSurface>
 *   </PageContainer>
 */
export const AuthSurface: React.FC<AuthSurfaceProps> = ({ panel = false, children }) => (
  <NavySurface {...(panel ? { className: 'rounded-[var(--radius-4)]' } : {})}>
    <Flex direction="column" align="center" justify="center" px={panel ? '4' : '0'} py={panel ? scaled(56) : '8'} {...(panel ? {} : { minHeight: '100vh' })}>
      {children}
    </Flex>
  </NavySurface>
);

interface AuthCardProps {
  /** The card's heading, and the page's `h1` ("Sign in"). */
  title: string;
  /** A line under it: whose Nuggets this is, what the step is for. */
  subtitle?: React.ReactNode;
  /** A line under the card, on the navy: a link back, a note. */
  footer?: React.ReactNode;
  /** The form, or the buttons. */
  children?: React.ReactNode;
}

/**
 * The sign-in template: the mark and wordmark, then one white card with a gold foot, on an
 * `AuthSurface`. The card is paper in either appearance, so the form on it reads the same
 * whatever theme the browser last had.
 */
const AuthCard: React.FC<AuthCardProps> = ({ title, subtitle, footer, children }) => (
  <Flex direction="column" align="center" gap="5" width="100%" maxWidth={scaled(420)} mx="auto">
    <NuggetsLogo size={40} wordmark />
    <Flex direction="column" gap="4" width="100%">
      <PaperSurface>
        <Card size="3">
          <Box position="absolute" bottom="0" left="0" right="0" height="3px" className="bg-[var(--accent-9)]" aria-hidden="true" />
          <Flex direction="column" gap="4">
            <Flex direction="column" gap="1">
              <Heading as="h1" size="6" weight="bold">
                {title}
              </Heading>
              {subtitle && (
                <Text as="p" size="2" color="gray">
                  {subtitle}
                </Text>
              )}
            </Flex>
            {children}
          </Flex>
        </Card>
      </PaperSurface>
      {footer && (
        <Text as="p" size="2" align="center" color="gray">
          {footer}
        </Text>
      )}
    </Flex>
  </Flex>
);

export default AuthCard;

/** A rule across the card with a few words in the middle of it ("or use your password"), between two ways to do one thing. */
export const AuthDivider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Flex align="center" gap="3" role="separator">
    <Box flexGrow="1" height="1px" className="bg-[var(--hairline)]" />
    <Text size="1" color="gray">
      {children}
    </Text>
    <Box flexGrow="1" height="1px" className="bg-[var(--hairline)]" />
  </Flex>
);
