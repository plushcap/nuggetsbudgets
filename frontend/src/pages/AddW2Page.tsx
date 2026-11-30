import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import W2Form from '../components/w2s/W2Form';
import { eyebrowText } from '../components/Eyebrow';
import { useBreadcrumb } from '../components/shell/pageChrome';
import { createDefaultW2Form, type W2FormData } from '../types/forms';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Add a W-2: /paychecks/w2s/new, for last year (a W-2 comes in January) in the household's time
 * zone, so the form waits for the household's day before it starts; the person in the address
 * (`?person=`, the list's filter) is chosen. Its documents are attached on its page once it is saved.
 */
const AddW2Page: React.FC = () => {
  const [params] = useSearchParams();
  const { today, known } = useHouseholdToday();
  const [initial, setInitial] = useState<W2FormData | null>(null);
  const person = params.get('person');
  // The form takes its first values once: the household's day arriving later doesn't start it over.
  if (initial === null && known) {
    setInitial(createDefaultW2Form(String(Number(today.slice(0, 4)) - 1), person && UUID.test(person) ? { person_uuid: person } : {}));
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
