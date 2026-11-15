import React, { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import AuthCard, { AuthSurface } from '../components/AuthCard';
import FormActions from '../components/FormActions';
import PageContainer from '../components/PageContainer';
import { logger } from '../utils/logger';

/**
 * Shown for an address no route matches, instead of an empty page: the sign-in card as a panel
 * inside the app's shell (only someone signed in gets this far), so the menu, the breadcrumb
 * and the ledger search stay beside it.
 */
const NotFoundPage: React.FC = () => {
  const { pathname } = useLocation();
  // The path alone (no query, which can carry what someone typed), so a broken link in the
  // app or in an email can be found from a report.
  useEffect(() => {
    logger.warn({ path: pathname }, 'Page not found');
  }, [pathname]);

  return (
    <PageContainer>
      <AuthSurface panel>
        <AuthCard title="Page not found" subtitle="That page doesn’t exist, or you don’t have access to it. The link may be out of date.">
          <FormActions>
            <Button size="3" variant="soft" color="gray" asChild>
              <Link to="/transactions">Search transactions</Link>
            </Button>
            <Button size="3" asChild>
              <Link to="/">Go home</Link>
            </Button>
          </FormActions>
        </AuthCard>
      </AuthSurface>
    </PageContainer>
  );
};

export default NotFoundPage;
