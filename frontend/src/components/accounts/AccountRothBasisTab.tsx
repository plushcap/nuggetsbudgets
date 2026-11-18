import React from 'react';
import type { Account } from '../../services/api';
import EmptyState from '../EmptyState';

/**
 * The account page's Roth basis tab (Roth and mixed accounts): the slot the Roth basis view fills
 * (its summary, layers, entries and tagging rules). Until it does, it says what will be here.
 */
const AccountRothBasisTab: React.FC<{ account: Account }> = ({ account }) => (
  <EmptyState
    title="Roth basis"
    description={`What’s been put in to ${account.name} (contributions and conversions), which can come out before 59½ without tax. Recording it arrives with the Roth basis view.`}
  />
);

export default AccountRothBasisTab;
