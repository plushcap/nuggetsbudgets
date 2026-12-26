import React from 'react';
import ExternalSiteLink from '../ExternalSiteLink';

interface LenderSiteLinkProps {
  website: string | null;
  loanName: string;
  /** Take the row's spare width, beside a card's other button. */
  grow?: boolean;
}

/** The button that opens the lender's website in a new tab; nothing for a loan without one. */
const LenderSiteLink: React.FC<LenderSiteLinkProps> = ({ website, loanName, grow = false }) => (
  <ExternalSiteLink url={website} label="Lender site" describedAs={`${loanName}: lender’s site`} {...(grow ? { className: 'grow' } : {})} />
);

export default LenderSiteLink;
