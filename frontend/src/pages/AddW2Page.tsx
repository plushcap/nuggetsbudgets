import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { W2_TAX_YEARS } from '@nuggets/shared';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { useEmployersQuery } from '../hooks/queries';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import W2Form from '../components/w2s/W2Form';
import { eyebrowText } from '../components/Eyebrow';
import { useBreadcrumb } from '../components/shell/pageChrome';
import { createDefaultW2Form, type W2FormData } from '../types/forms';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The address's `year`, when it is one a W-2 can be for (1970 to 2100); else null. */
function addressYear(value: string | null): string | null {
  if (value === null || !/^\d{4}$/.test(value)) return null;
  const year = Number(value);
  return year >= W2_TAX_YEARS.min && year <= W2_TAX_YEARS.max ? value : null;
}

/**
 * Add a W-2: /paychecks/w2s/new, for last year (a W-2 comes in January) in the household's time
 * zone, so the form waits for the household's day before it starts. The address may name the
 * person (`?person=`, the list's filter), the tax year (`?year=`) and the employer (`?employer=`,
 * one of the ledger's: its EIN goes in box b), as a pay year's "No W-2 on file" does; one that
 * isn't a person's uuid, a W-2's year or an employer of the ledger is left out. Its documents are
 * attached on its page once it is saved.
 */
const AddW2Page: React.FC = () => {
  const [params] = useSearchParams();
  const { today, known } = useHouseholdToday();
  const [initial, setInitial] = useState<W2FormData | null>(null);
  const person = params.get('person');
  const year = addressYear(params.get('year'));
  const employerParam = params.get('employer');
  const wantsEmployer = employerParam !== null && UUID.test(employerParam);
  // The form's own list (archived ones too), so it is asked once; waited for only when the address names an employer.
  const employersQuery = useEmployersQuery(true);
  const employersKnown = !wantsEmployer || !employersQuery.isLoading;
  // The form takes its first values once: the household's day or the employers arriving later don't start it over.
  if (initial === null && known && employersKnown) {
    const employer = wantsEmployer ? employersQuery.data?.find((e) => e.uuid.toLowerCase() === employerParam.toLowerCase()) : undefined;
    setInitial({
      ...createDefaultW2Form(year ?? String(Number(today.slice(0, 4)) - 1), {
        ...(person && UUID.test(person) ? { person_uuid: person } : {}),
        ...(employer ? { employer_uuid: employer.uuid } : {}),
      }),
      ...(employer?.ein ? { employer_ein: employer.ein } : {}),
    });
  }
  useBreadcrumb([{ label: 'W-2s', to: '/paychecks/w2s' }], 'Add');
  return (
    <PageContainer width="form">
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'W-2s')}
        title="Add W-2"
        subtitle="A W-2 as it is printed, box by box. Attach its PDF once it is saved."
        backPath="/paychecks/w2s"
        backLabel="Back to W-2s"
      />
      {initial ? <W2Form initial={initial} cancelPath="/paychecks/w2s" /> : <PageLoader label="Loading the form…" />}
    </PageContainer>
  );
};

export default AddW2Page;
