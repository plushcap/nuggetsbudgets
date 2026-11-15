import React from 'react';
import { Card } from '@radix-ui/themes';
import NavySurface, { PaperSurface } from '../NavySurface';
import NuggetsLogo from '../NuggetsLogo';
import PageContainer from '../PageContainer';

/**
 * A message that stands in for a page inside the shell (there is no ledger yet, the ledgers
 * didn't load): the wordmark on a navy band, and under it a white card with a gold edge that
 * holds the message. The design's "system" card, as on the not-found page.
 */
const ShellPanel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <PageContainer>
    <NavySurface className="shell-panel">
      <NuggetsLogo size={36} wordmark />
      <PaperSurface className="shell-panel-paper">
        <Card size="3" className="shell-panel-card">
          {children}
        </Card>
      </PaperSurface>
    </NavySurface>
  </PageContainer>
);

export default ShellPanel;
