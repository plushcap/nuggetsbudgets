import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { Button, DropdownMenu, Flex, IconButton, Link as TextLink, Table, Text } from '@radix-ui/themes';
import { logger } from '../utils/logger';
import { errorMessage, errorResponseMessage } from '../utils/errors';
import { formatInstantDate } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { useInstitutionsQuery, useDeleteInstitutionMutation } from '../hooks/queries/referenceData';
import { useConfirmation } from '../hooks/useConfirmation';
import type { Institution } from '../services/api';
import ConfirmationDialog from '../components/ConfirmationDialog';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import FilterBar, { FilterSearch } from '../components/FilterBar';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import SharedPagination from '../components/SharedPagination';
import InstitutionLogo from '../components/institutions/InstitutionLogo';
import { rowClick } from '../components/StretchedLink';
import { useHideGlobalSearch } from '../components/shell/pageChrome';
import { SMALL_TEXT } from '../components/templateStyles';
import { plural } from '@nuggets/shared';

/** A page of the table: under this many institutions there is no pager. */
const PAGE_SIZE = 25;

const ADD_PATH = '/settings/institutions/add';
const editPath = (institution: Pick<Institution, 'uuid'>) => `/settings/institutions/edit/${institution.uuid}`;
/** The accounts at an institution: the Accounts page, told which one. */
const accountsPath = (institution: Pick<Institution, 'uuid'>) => `/accounts?institution=${institution.uuid}`;

const accountCount = (institution: Institution): number => Number(institution.account_count ?? 0);
const countWords = (count: number): string => plural(count, 'account', 'accounts');

const InstitutionsPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchTerm, setSearchTerm] = useState('');
  const [page, setPage] = useState(1);
  useHideGlobalSearch();

  // Page renders its own error panel below, so suppress the global error toast.
  const {
    data: institutions = EMPTY_LIST as Institution[],
    isLoading: loading,
    error,
    refetch,
    isRefetching,
  } = useInstitutionsQuery({ meta: { suppressErrorToast: true } });
  const deleteInstitutionMutation = useDeleteInstitutionMutation();

  const { confirmAsync, dialogProps } = useConfirmation();

  // The API lists them by name; the search narrows that list.
  const filteredInstitutions = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    if (!term) return institutions;
    return institutions.filter(
      (institution) => institution.name.toLowerCase().includes(term) || (institution.notes ?? '').toLowerCase().includes(term),
    );
  }, [institutions, searchTerm]);

  const totalPages = Math.max(1, Math.ceil(filteredInstitutions.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const rows = filteredInstitutions.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const search = (text: string) => {
    setSearchTerm(text);
    setPage(1);
  };

  const handleDelete = async (institution: Institution) => {
    const { uuid, name } = institution;
    const count = accountCount(institution);
    // The server refuses to delete an institution accounts belong to: say so, and why, first.
    if (count > 0) {
      const view = await confirmAsync({
        title: "This institution can't be deleted",
        message: `${countWords(count)} ${count === 1 ? 'belongs' : 'belong'} to "${name}", so it can't be deleted.`,
        confirmText: 'View accounts',
        cancelText: 'Close',
        variant: 'warning',
        icon: <Trash2 size={24} />,
        details: ['Move those accounts to another institution, or delete them, first'],
      });
      if (view) navigate(accountsPath(institution));
      return;
    }

    const confirmed = await confirmAsync({
      title: 'Delete institution',
      message: `Are you sure you want to delete "${name}"?\n\nThis action cannot be undone.`,
      variant: 'danger',
      confirmText: 'Delete institution',
      cancelText: 'Cancel',
      icon: <Trash2 size={24} />,
      details: ['No accounts belong to this institution'],
    });

    if (!confirmed) return;

    try {
      await deleteInstitutionMutation.mutateAsync(uuid);
      toast.success('Institution deleted successfully');
    } catch (deleteError) {
      logger.error({ err: deleteError, institutionUuid: uuid }, 'Failed to delete institution');

      // Show the server's reason in a confirmation dialog
      const view = await confirmAsync({
        title: 'Unable to delete institution',
        message: errorResponseMessage(deleteError) ?? errorMessage(deleteError, 'Failed to delete institution'),
        confirmText: 'View accounts',
        cancelText: 'Close',
        variant: 'warning',
        icon: <Trash2 size={24} />,
        details: [
          'Check if this institution is being used by any accounts',
          'Reassign accounts to other institutions or delete them first',
        ],
      });
      if (view) navigate(accountsPath(institution));
    }
  };

  if (error) {
    return (
      <LoadError
        title="Institutions didn't load"
        message="The server couldn't be reached, or it failed. Your institutions are unchanged."
        error={error}
        onRetry={() => void refetch()}
        retrying={isRefetching}
      />
    );
  }

  const header = (
    <SettingsPageHeader
      eyebrow="Settings · This ledger"
      title="Institutions"
      subtitle="Banks and brokers your accounts belong to."
      primaryAction={{ label: 'Add institution', onClick: () => navigate(ADD_PATH) }}
    />
  );

  if (loading) {
    return (
      <PageContainer>
        {header}
        <PageLoader label="Loading institutions" />
      </PageContainer>
    );
  }

  const empty =
    filteredInstitutions.length > 0 ? undefined : searchTerm.trim() ? (
      <EmptyState
        bare
        title="No institutions match"
        description="Try another name, or clear the search to see them all."
        action={
          <Button variant="soft" color="gray" onClick={() => search('')}>
            Clear search
          </Button>
        }
      />
    ) : (
      <EmptyState
        bare
        title="No institutions yet"
        description="Add the banks, card issuers and brokers your accounts are held at."
        action={
          <Button asChild>
            <Link to={ADD_PATH}>Add institution</Link>
          </Button>
        }
      />
    );

  return (
    <PageContainer>
      {header}
      <PageStack>
        <FilterBar label="Filter institutions">
          <FilterSearch label="Search institutions" value={searchTerm} onChange={search} />
        </FilterBar>

        <TableCard
          label="Institutions"
          minWidth="0"
          empty={empty}
          footer={
            totalPages > 1 ? (
              <SharedPagination
                variant="footer"
                currentPage={currentPage}
                totalPages={totalPages}
                totalItems={filteredInstitutions.length}
                itemsPerPage={PAGE_SIZE}
                onPageChange={setPage}
                itemLabel="institutions"
              />
            ) : undefined
          }
        >
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Institution</Table.ColumnHeaderCell>
              <MoneyHeaderCell>Accounts</MoneyHeaderCell>
              <Table.ColumnHeaderCell className="max-md:hidden">Notes</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell className="max-sm:hidden">Added</Table.ColumnHeaderCell>
              <ActionsHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((institution) => {
              const count = accountCount(institution);
              return (
                <TableRow key={institution.uuid} align="center" onClick={rowClick(() => navigate(editPath(institution)))}>
                  <Table.RowHeaderCell>
                    <Flex align="center" gap="3" minWidth="0">
                      <InstitutionLogo name={institution.name} image={institution.institution_image} size="1" />
                      <Flex direction="column" minWidth="0">
                        <RowLink to={editPath(institution)}>{institution.name}</RowLink>
                        {institution.notes && (
                          <Text color="gray" weight="regular" className={`${SMALL_TEXT} md:hidden line-clamp-2`}>
                            {institution.notes}
                          </Text>
                        )}
                      </Flex>
                    </Flex>
                  </Table.RowHeaderCell>
                  <MoneyCell>
                    {count > 0 ? (
                      <TextLink asChild underline="hover" aria-label={`${countWords(count)} at ${institution.name}`}>
                        <Link to={accountsPath(institution)}>{count}</Link>
                      </TextLink>
                    ) : (
                      <Text color="gray" weight="regular">
                        0
                      </Text>
                    )}
                  </MoneyCell>
                  <Table.Cell className="max-md:hidden">
                    <Text color="gray" className="line-clamp-2">
                      {institution.notes || '—'}
                    </Text>
                  </Table.Cell>
                  <Table.Cell className="max-sm:hidden whitespace-nowrap">
                    <Text color="gray">
                      {formatInstantDate(institution.created_at, undefined, { year: 'numeric', month: 'short', day: 'numeric' })}
                    </Text>
                  </Table.Cell>
                  <ActionsCell>
                    <IconButton asChild variant="ghost" color="gray">
                      <Link to={editPath(institution)} aria-label={`Edit ${institution.name}`}>
                        <Pencil size={15} />
                      </Link>
                    </IconButton>
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger>
                        <IconButton variant="ghost" color="gray" aria-label={`More for ${institution.name}`}>
                          <MoreHorizontal size={16} />
                        </IconButton>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Content align="end">
                        <DropdownMenu.Item asChild>
                          <Link to={editPath(institution)}>Edit institution</Link>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item asChild>
                          <Link to={accountsPath(institution)}>View its accounts</Link>
                        </DropdownMenu.Item>
                        <DropdownMenu.Separator />
                        <DropdownMenu.Item color="red" onSelect={() => void handleDelete(institution)}>
                          Delete…
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Root>
                  </ActionsCell>
                </TableRow>
              );
            })}
          </Table.Body>
        </TableCard>
      </PageStack>

      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default InstitutionsPage;
