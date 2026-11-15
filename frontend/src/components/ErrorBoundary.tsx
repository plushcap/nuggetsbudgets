import React, { Component, useCallback, useState, type ErrorInfo, type ReactNode } from 'react';
import { Box, Button } from '@radix-ui/themes';
import { logger } from '../utils/logger';
import AuthCard, { AuthSurface } from './AuthCard';
import AuthPage from './AuthPage';
import FormActions from './FormActions';
import PageContainer from './PageContainer';

interface ErrorBoundaryProps {
  children: ReactNode;
  /**
   * When any value in this array changes, the boundary clears its error state
   * and re-renders its children. Pass the current route (e.g. the pathname) so
   * a transient error on one page doesn't persist after the user navigates.
   */
  resetKeys?: ReadonlyArray<unknown>;
  /** Optional custom fallback. Defaults to the recoverable error card below. */
  fallback?: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

/**
 * The default fallback: the sign-in card saying the page failed, with a reload and a way home.
 * Inside the app's shell it is a panel that replaces the page, so the menu and the header stay
 * beside it. Anywhere else (a public page that failed to load, or the shell itself) nothing
 * else is on the screen, so it takes the whole of it, as sign-in does.
 */
const ErrorFallback: React.FC = () => {
  // Where the boundary stands is the app's markup, not a prop: the shell's page area is
  // `.shell-page` (FlexLayout). Read once, when the fallback mounts, before the first paint.
  const [inShell, setInShell] = useState(false);
  const probe = useCallback((node: HTMLSpanElement | null) => {
    if (node) setInShell(node.closest('.shell-page') !== null);
  }, []);

  const card = (
    <Box role="alert" width="100%">
      <AuthCard
        title="Something went wrong"
        subtitle="This page failed to load. Reloading usually fixes it; this can happen briefly after an update."
      >
        <FormActions>
          <Button size="3" variant="soft" color="gray" onClick={() => window.location.assign('/')}>
            Go home
          </Button>
          <Button size="3" onClick={() => window.location.reload()}>
            Reload page
          </Button>
        </FormActions>
      </AuthCard>
    </Box>
  );

  return (
    <>
      <span ref={probe} hidden data-error-fallback={inShell ? 'panel' : 'screen'} />
      {inShell ? (
        <PageContainer>
          <AuthSurface panel>{card}</AuthSurface>
        </PageContainer>
      ) : (
        <AuthPage>{card}</AuthPage>
      )}
    </>
  );
};

const resetKeysChanged = (a: ReadonlyArray<unknown> = [], b: ReadonlyArray<unknown> = []): boolean =>
  a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]));

/**
 * Catches render-time exceptions and lazy-chunk load failures anywhere below it
 * and shows a recoverable fallback instead of unmounting the whole tree to a
 * blank screen. The app previously had no error boundary at all.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    logger.error({ err: error, componentStack: info.componentStack }, 'Uncaught error in React tree');
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && resetKeysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.setState({ hasError: false });
    }
  }

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.fallback !== undefined) {
      return this.props.fallback;
    }

    return <ErrorFallback />;
  }
}

export default ErrorBoundary;
