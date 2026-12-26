import React from 'react';
import { Button } from '@radix-ui/themes';
import { ExternalLink } from 'lucide-react';
import { websiteHref } from '../utils/safeUrls';

interface ExternalSiteLinkProps {
  /** The stored address; nothing is shown for none, or for one that isn't a website's. */
  url: string | null | undefined;
  /** What the button says ("Statements"). */
  label: string;
  /** What it opens, for a screen reader ("Everyday: statements"); "opens in a new tab" is added. */
  describedAs: string;
  /** The small one, beside a name in a list. */
  small?: boolean;
  className?: string;
}

/** The button that opens a page of another site (a lender's, a bank's), saved on a record, in a new tab. */
const ExternalSiteLink: React.FC<ExternalSiteLinkProps> = ({ url, label, describedAs, small = false, className }) => {
  const href = websiteHref(url);
  if (!href) return null;
  return (
    <Button asChild size={small ? '1' : '3'} variant="soft" color="gray" {...(className ? { className } : {})}>
      <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`${describedAs} (opens in a new tab)`}>
        {label}
        <ExternalLink size={small ? 12 : 14} aria-hidden="true" />
      </a>
    </Button>
  );
};

export default ExternalSiteLink;
