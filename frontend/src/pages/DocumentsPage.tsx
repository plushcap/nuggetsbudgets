import React from 'react';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import { eyebrowText } from '../components/Eyebrow';
import DocumentBrowser from '../components/documents/DocumentBrowser';

/** Documents: every document uploaded to the ledger, on any number of records or on none, in folders that nest. */
const DocumentsPage: React.FC = () => (
  <PageContainer>
    <DocumentBrowser
      header={({ actions, shownName }) => (
        <PageHeader
          eyebrow={eyebrowText('Ledger', shownName)}
          title="Documents"
          subtitle="Every document uploaded: paystubs, W-2s, receipts, statements. Drop files anywhere here, or on a folder; drag documents onto a folder to file them."
          actions={actions}
        />
      )}
    />
  </PageContainer>
);

export default DocumentsPage;
