import React, { useCallback, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import type { Merchant } from '../services/api';
import { useMerchantsQuery } from '../hooks/queries';
import { useMerchantListPaging } from '../hooks/useMerchantListPaging';
import { MERCHANT_PAGE_SIZE, useMerchantListData } from '../hooks/useMerchantListData';
import { useMerchantListActions } from '../hooks/useMerchantListActions';
import { useHideGlobalSearch } from '../components/shell/pageChrome';
import ConfirmationDialog from '../components/ConfirmationDialog';
import PageHeader from '../components/PageHeader';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import SharedPagination from '../components/SharedPagination';
import { LinkCardGrid } from '../components/LinkCard';
import MerchantAdminMenu from '../components/merchants/MerchantAdminMenu';
import MerchantFilterBar from '../components/merchants/MerchantFilterBar';
import MerchantCard from '../components/merchants/MerchantCard';
import MerchantListEmpty from '../components/merchants/MerchantListEmpty';
import DeleteMerchantDialog from '../components/merchants/DeleteMerchantDialog';
import MergeMerchantDialog from '../components/merchants/MergeMerchantDialog';
import { merchantPaths } from '../components/merchants/merchantFields';

/**
 * The ledger's merchants as cards, a page at a time, each page chosen by the server: search,
 * order and cleanup views in the filter bar (and the URL), each card's own actions in its menu, and the ledger-wide tools (merge, remove
 * unused, export) under Admin.
 */
const MerchantListPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const paging = useMerchantListPaging();
  const actions = useMerchantListActions();
  const list = useMerchantListData(paging);
  useHideGlobalSearch();

  // A dialog chooses among every merchant of the ledger, not only this page's: the whole list
  // (with the counts the merge's before and after show) loads when one opens.
  const { data: everyMerchant } = useMerchantsQuery(undefined, { enabled: actions.dialog !== null });
  const candidates: readonly Merchant[] = everyMerchant ?? list.merchants;

  // A page past the last one (a link, or the last card of the last page deleted): the last page.
  const { currentPage, setCurrentPage } = paging;
  // Not from the page before, still shown while this one loads: its count is another view's.
  useEffect(() => {
    if (!list.isLoading && !list.isPrevious && list.totalPages > 0 && currentPage > list.totalPages) setCurrentPage(list.totalPages);
  }, [list.isLoading, list.isPrevious, list.totalPages, currentPage, setCurrentPage]);

  // Stable, so the memoized cards re-render only when their own merchant changes. The edit and
  // rules pages are told where they were opened from, so they come back to this view.
  const here = `${location.pathname}${location.search}`;
  const openEdit = useCallback((m: Merchant) => navigate(merchantPaths.edit(m), { state: { returnTo: here } }), [navigate, here]);
  const openRules = useCallback((m: Merchant) => navigate(merchantPaths.rules(m)), [navigate]);
  const addMerchant = () => navigate(merchantPaths.add);

  const { selectedMerchant } = actions;
  const filtered = paging.debouncedSearchTerm.trim() !== '' || paging.show !== 'all';

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Settings · This ledger"
        title="Merchants"
        subtitle="Clean names and logos for the places you spend."
        actions={
          <>
            <MerchantAdminMenu
              onMerge={actions.openMergeChoice}
              onRemoveUnused={actions.removeUnused}
              onExport={actions.exportAll}
              exporting={actions.exporting}
            />
            <Button size="3" asChild>
              <Link to={merchantPaths.add}>Add merchant</Link>
            </Button>
          </>
        }
      />

      <PageStack>
        <MerchantFilterBar
          searchTerm={paging.searchTerm}
          onSearchChange={paging.setSearchTerm}
          sort={paging.sort}
          onSortChange={paging.setSort}
          show={paging.show}
          onShowChange={paging.setShow}
        />

        {list.isLoading ? (
          <PageLoader label="Loading merchants" />
        ) : list.isError ? (
          <LoadError
            title="Merchants didn’t load"
            message="The merchant list couldn’t be read. Try again in a moment."
            error={list.error}
            onRetry={list.refetch}
            retrying={list.isRefetching}
          />
        ) : list.merchants.length === 0 ? (
          <MerchantListEmpty filtered={filtered} onAdd={addMerchant} onClear={paging.clear} />
        ) : (
          <>
            <LinkCardGrid columns={4}>
              {list.merchants.map((merchant) => (
                <MerchantCard
                  key={merchant.id}
                  merchant={merchant}
                  viewPath={merchantPaths.view(merchant)}
                  onEdit={openEdit}
                  onManageRules={openRules}
                  onDelete={actions.openDelete}
                  onMerge={actions.openMerge}
                />
              ))}
            </LinkCardGrid>
            <SharedPagination
              currentPage={paging.currentPage}
              totalPages={list.totalPages}
              totalItems={list.total}
              itemsPerPage={MERCHANT_PAGE_SIZE}
              onPageChange={paging.setCurrentPage}
              itemLabel="merchants"
            />
          </>
        )}
      </PageStack>

      {actions.dialog === 'delete' && selectedMerchant && (
        <DeleteMerchantDialog
          merchant={selectedMerchant}
          merchants={candidates.filter((m) => m.uuid !== selectedMerchant.uuid)}
          replacementMerchant={actions.replacementMerchant}
          onReplacementChange={actions.setReplacementMerchant}
          onConfirm={actions.deleteSelected}
          onCancel={actions.closeDialog}
        />
      )}

      {actions.dialog === 'merge' && (
        <MergeMerchantDialog
          sourceMerchant={selectedMerchant}
          onSourceChange={actions.setMergeSource}
          merchants={candidates}
          targetMerchant={actions.targetMerchant}
          onTargetChange={actions.setTargetMerchant}
          onConfirm={actions.mergeSelected}
          onCancel={actions.closeDialog}
        />
      )}

      <ConfirmationDialog {...actions.confirmationProps} />
    </PageContainer>
  );
};

export default MerchantListPage;
