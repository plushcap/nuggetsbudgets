import React from 'react';
import { Link } from '@radix-ui/themes';

/** A link in a sentence to a page outside the app, opened in a tab of its own. */
export const Outside: React.FC<{ href: string; children: React.ReactNode }> = ({ href, children }) => (
  <Link href={href} target="_blank" rel="noopener noreferrer" underline="always">
    {children}
  </Link>
);
