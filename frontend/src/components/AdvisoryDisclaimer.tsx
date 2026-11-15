import React from 'react';
import Notice from './Notice';

/**
 * Mandatory disclaimer for AI-generated / estimated investment guidance.
 * Render once on any page that shows tax estimates or recommendations.
 */
const AdvisoryDisclaimer: React.FC = () => (
  <Notice tone="neutral" title="Estimates only">
    Informational, not financial or tax advice, and not a recommendation to buy or sell. Figures use the marginal rates you
    supply and your recorded data; confirm with a professional.
  </Notice>
);

export default AdvisoryDisclaimer;
