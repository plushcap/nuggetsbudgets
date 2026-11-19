import React from 'react';
import PageContainer, { PageStack } from '../components/PageContainer';
import SettingsPageHeader from '../components/SettingsPageHeader';
import LoadError from '../components/LoadError';
import HouseholdPeopleCard from '../components/householdPeople/HouseholdPeopleCard';
import { useHouseholdPeopleQuery } from '../hooks/queries/retirement';
import { EMPTY_LIST } from '../utils/emptyList';

/**
 * Settings → Household people: who is in the household (name, birth date, relationship, and the
 * family facts Social Security reads). A fact about a person is edited here, once: every
 * retirement plan and scenario reads these people, and so does Edit account's Owner picker. What
 * a plan chooses for each person (retirement age, salary, claim age) stays on Retirement.
 */
const HouseholdPeopleSettingsPage: React.FC = () => {
  const { data, isLoading, isError, error, refetch, isFetching } = useHouseholdPeopleQuery();
  const header = (
    <SettingsPageHeader
      eyebrow="Settings · This ledger"
      title="Household people"
      subtitle="Who is in the household. Retirement plans and Edit account’s Owner picker read these people; each plan’s choices for them are made on Retirement."
    />
  );
  if (isError && !data) {
    return (
      <LoadError
        title="Couldn’t load the household"
        message="The server didn’t answer, or failed to. Try again in a moment."
        error={error}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }
  return (
    <PageContainer>
      {header}
      <PageStack>
        <HouseholdPeopleCard people={data?.people ?? EMPTY_LIST} loading={isLoading} />
      </PageStack>
    </PageContainer>
  );
};

export default HouseholdPeopleSettingsPage;
