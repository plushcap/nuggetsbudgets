import React from 'react';
import { Button } from '@radix-ui/themes';
import { ExternalLink } from 'lucide-react';
import { websiteHref } from '../../utils/safeUrls';

interface LenderSiteLinkProps {
  website: string | null;
  loanName: string;
  /** Take the row's spare width, beside a card's other button. */
  grow?: boolean;
}

/** The button that opens the lender's website in a new tab; nothing for a loan without one. */
const LenderSiteLink: React.FC<LenderSiteLinkProps> = ({ website, loanName, grow = false }) => {
  const href = websiteHref(website);
  if (!href) return null;
  return (
    <Button asChild size="3" variant="soft" color="gray" {...(grow ? { className: 'grow' } : {})}>
      <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`${loanName}: lender’s site (opens in a new tab)`}>
        Lender site
        <ExternalLink size={14} aria-hidden="true" />
      </a>
    </Button>
  );
};

export default LenderSiteLink;
