import React from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import { usePayYearQuery } from '../../hooks/queries';
import { payYearPath, type PayYearRefusal } from '../../utils/payYears';
import Notice from '../Notice';

/**
 * A closed pay year keeps its person's paychecks (by pay date) and W-2s (by tax year) as they
 * are: the server refuses their writes (409 PAY_YEAR_CLOSED) until a ledger admin reopens the
 * year. These mirror that on the pages that edit them: the lock, and a refusal that came anyway.
 */

/**
 * Whether the record's year is closed for its person, from the year's own answer (the narrowest
 * the server has: one person's one year, which the pay year page reads too). Unknown (`closed`
 * false) while it loads or when it didn't: the server still refuses a write, and the page says
 * so then.
 */
export function usePayYearLock(personUuid: string | undefined, year: number | undefined): { closed: boolean } {
  // The page carries on without it: no toast for a failed read.
  const query = usePayYearQuery(personUuid, year, { meta: { suppressErrorToast: true } });
  return { closed: query.data?.status === 'closed' };
}

/** "2024 is closed for Robin: …", with a link to the pay year, on a page whose record is in it. */
export const PayYearLockNotice: React.FC<{ personUuid: string; personName: string; year: number }> = ({ personUuid, personName, year }) => (
  <Notice
    tone="info"
    title={`${year} is closed`}
    actions={
      <Button size="2" variant="soft" color="gray" asChild>
        <Link to={payYearPath(personUuid, year)}>Open the {year} pay year</Link>
      </Button>
    }
  >
    {year} is closed for {personName}: its paychecks and W-2s can’t be changed. A ledger admin can reopen it from Pay years.
  </Notice>
);

/** A write refused because its pay year is closed: the server's words, and a link to the year it names. */
export const PayYearRefusalNotice: React.FC<{ refusal: PayYearRefusal }> = ({ refusal }) => (
  <Notice
    tone="danger"
    title={refusal.year !== null ? `The ${refusal.year} pay year is closed` : 'This pay year is closed'}
    {...(refusal.to
      ? {
          actions: (
            <Button size="2" variant="soft" color="gray" asChild>
              <Link to={refusal.to}>{refusal.year !== null ? `Open the ${refusal.year} pay year` : 'Open the pay year'}</Link>
            </Button>
          ),
        }
      : {})}
  >
    {refusal.message}
  </Notice>
);
