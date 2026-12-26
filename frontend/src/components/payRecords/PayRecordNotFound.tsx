import React from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import EmptyState from '../EmptyState';
import { eyebrowText } from '../Eyebrow';
import PageHeader from '../PageHeader';

/** Each pay record's words, and the list it goes back to. */
const RECORDS = {
  paycheck: { list: 'Paychecks', title: 'Paycheck not found', path: '/paychecks', back: 'Back to paychecks' },
  w2: { list: 'W-2s', title: 'W-2 not found', path: '/paychecks/w2s', back: 'Back to W-2s' },
  stockGrant: { list: 'Stock grants', title: 'Stock grant not found', path: '/paychecks/stock-grants', back: 'Back to stock grants' },
  taxFiling: { list: 'Tax filings', title: 'Tax year not found', path: '/paychecks/tax-filings', back: 'Back to tax filings' },
  stockVest: { list: 'Stock grants', title: 'Vest not found', path: '/paychecks/stock-grants', back: 'Back to stock grants' },
} as const;

/**
 * A paycheck's, W-2's, stock grant's, vest's or tax year's page when there is none by its uuid: the header, and a line saying it may
 * have been deleted, each with the way back to its list. The page puts it in its own PageContainer.
 */
const PayRecordNotFound: React.FC<{ record: keyof typeof RECORDS }> = ({ record }) => {
  const { list, title, path, back } = RECORDS[record];
  return (
    <>
      <PageHeader eyebrow={eyebrowText('Ledger', list)} title={title} backPath={path} backLabel={back} />
      <EmptyState
        title={title}
        description="It may have been deleted."
        action={
          <Button asChild variant="soft" color="gray">
            <Link to={path}>{back}</Link>
          </Button>
        }
      />
    </>
  );
};

export default PayRecordNotFound;
