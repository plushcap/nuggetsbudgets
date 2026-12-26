import React from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, Text } from '@radix-ui/themes';
import { Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { TAX_ESTIMATE_FIRST_YEAR, type TaxFilingDetail, type TaxJurisdiction } from '@nuggets/shared';
import { useDeleteTaxFilingMutation, useTaxFilingQuery } from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { logger } from '../utils/logger';
import { FILING_STATUS_NAMES, filingName, filingPath, refundWord, returnOf } from '../utils/taxFilings';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import DetailLayout from '../components/DetailLayout';
import Notice from '../components/Notice';
import SectionCard from '../components/SectionCard';
import StatBand, { Stat } from '../components/StatBand';
import ConfirmationDialog from '../components/ConfirmationDialog';
import PayRecordNotFound from '../components/payRecords/PayRecordNotFound';
import RecordDocumentsCard from '../components/attachments/RecordDocumentsCard';
import EstimateCard from '../components/taxFilings/EstimateCard';
import EstimateInputsCard from '../components/taxFilings/EstimateInputsCard';
import EstimateNotices from '../components/taxFilings/EstimateNotices';
import SuggestedDocumentsCard from '../components/taxFilings/SuggestedDocumentsCard';
import TaxFormsCard from '../components/taxFilings/TaxFormsCard';
import TaxPaymentsCard from '../components/taxFilings/TaxPaymentsCard';
import TaxReturnsCard from '../components/taxFilings/TaxReturnsCard';
import { eyebrowText } from '../components/Eyebrow';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { useBreadcrumb } from '../components/shell/pageChrome';

/** One return's refund or amount owed: the filed one's, else the estimate's, with what the vests to come would make it. */
const OutcomeStat: React.FC<{ detail: TaxFilingDetail; jurisdiction: TaxJurisdiction; name: string; lead?: boolean }> = ({ detail: { returns, estimate }, jurisdiction, name, lead = false }) => {
  const filed = returnOf(returns, jurisdiction);
  const read = (which: 'without_vests' | 'with_vests') => {
    const found = estimate?.[which];
    return found ? (jurisdiction === 'federal' ? found.refund : found.state.refund) / 100 : null;
  };
  const without = read('without_vests');
  const real = filed?.status === 'filed' ? filed.refund : null;
  const shown = real ?? without;
  const vested = read('with_vests');
  const note =
    real !== null ? (without === null ? 'As filed' : `As filed. Estimated: ${refundWord(without).toLowerCase()} ${ledgerMoney(Math.abs(without))}`) : vested !== null ? `If your stock vests: ${refundWord(vested).toLowerCase()} ${ledgerMoney(Math.abs(vested))}` : 'Estimate';
  return (
    <Stat
      {...(lead ? { lead, labelTone: 'gold' as const } : {})}
      label={`${name} ${shown === null ? 'refund' : refundWord(shown).toLowerCase()}`}
      value={<Money amount={shown === null ? null : Math.abs(shown)} fallback="Not entered" />}
      note={shown === null ? 'Record the return to see it' : note}
    />
  );
};

/** A tax year: what it comes to, the estimate line by line, what that is based on, payments, forms, returns and documents. */
const TaxFilingPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const navigate = useNavigate();
  const query = useTaxFilingQuery(uuid, { meta: { suppressErrorToast: true } });
  const remove = useDeleteTaxFilingMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const detail = query.data;
  useBreadcrumb([{ label: 'Tax filings', to: '/paychecks/tax-filings' }], detail ? filingName(detail.filing) : undefined);

  if (query.isError && !detail && errorStatus(query.error) !== 404) {
    return (
      <LoadError
        title="Couldn't load this tax year"
        message={apiErrorMessage(query.error, 'The tax year didn’t load. Try again in a moment.')}
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  if (!detail) return <PageContainer>{query.isLoading ? <PageLoader label="Loading the tax year…" /> : <PayRecordNotFound record="taxFiling" />}</PageContainer>;

  const { filing, forms, payments, estimate, returns } = detail;
  const editPath = `${filingPath(filing.uuid)}/edit`;
  const missing = forms.filter((form) => form.status === 'expected').length;
  const federal = returnOf(returns, 'federal');
  const state = returnOf(returns, 'state');
  const stateEstimated = estimate !== null && filing.state !== null && estimate.without_vests.state.method !== 'none';

  const requestDelete = async () => {
    const confirmed = await confirmAsync({
      title: `Delete ${filingName(filing)}`,
      message: `Delete the figures, returns, payments and forms kept for ${filing.tax_year}? Its transactions stay, and its documents stay in Documents. This can’t be undone.`,
      confirmText: 'Delete',
      variant: 'danger',
      icon: <Trash2 size={24} />,
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(filing.uuid);
      toast.success(`${filingName(filing)} deleted`);
      navigate('/paychecks/tax-filings');
    } catch (error) {
      logger.error({ err: error, filingUuid: filing.uuid }, 'Failed to delete a tax filing');
      toast.error(apiErrorMessage(error, 'Failed to delete the tax year'));
    }
  };

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Tax filing')}
        title={filingName(filing)}
        subtitle={[FILING_STATUS_NAMES[filing.filing_status], filing.person?.name, filing.state].filter(Boolean).join(' · ')}
        backPath="/paychecks/tax-filings"
        backLabel="Back to tax filings"
        actions={
          <>
            <Button size="3" variant="soft" color="red" onClick={() => void requestDelete()} loading={remove.isPending}>
              Delete
            </Button>
            <Button size="3" asChild>
              <Link to={editPath}>Edit</Link>
            </Button>
          </>
        }
      />
      <PageStack>
        <StatBand label={`${filing.tax_year} at a glance`} leadAlone="narrow">
          <OutcomeStat detail={detail} jurisdiction="federal" name="Federal" lead />
          {(filing.state !== null || state) && <OutcomeStat detail={stateEstimated ? detail : { ...detail, estimate: null }} jurisdiction="state" name={filing.state ?? 'State'} />}
          <Stat label="Forms still to come" value={String(missing)} note={forms.length === 0 ? 'None expected yet' : `${forms.length} expected`} />
        </StatBand>
        <EstimateNotices detail={detail} editPath={editPath} />
        <DetailLayout
          side={
            <>
              <TaxReturnsCard detail={detail} />
              <TaxFormsCard filingUuid={filing.uuid} forms={forms} />
              <RecordDocumentsCard kind="tax_filing" recordUuid={filing.uuid} confirmAsync={confirmAsync} />
              <SuggestedDocumentsCard filingUuid={filing.uuid} documents={detail.suggested_documents} />
              {filing.notes && (
                <SectionCard label="Notes" padded>
                  <Text as="p" size="2" className="whitespace-pre-wrap">
                    {filing.notes}
                  </Text>
                </SectionCard>
              )}
            </>
          }
        >
          {estimate ? (
            <>
              <EstimateCard title="Federal tax" estimate={estimate} jurisdiction="federal" filed={federal} />
              {stateEstimated && <EstimateCard title={`${filing.state} tax`} estimate={estimate} jurisdiction="state" filed={state} />}
              <EstimateInputsCard estimate={estimate} editPath={editPath} />
            </>
          ) : (
            <Notice tone="neutral">{`Nuggets estimates taxes from ${TAX_ESTIMATE_FIRST_YEAR} on, so ${filing.tax_year} keeps only its record.`}</Notice>
          )}
          <TaxPaymentsCard filingUuid={filing.uuid} today={detail.today} payments={payments} confirmAsync={confirmAsync} />
        </DetailLayout>
      </PageStack>
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default TaxFilingPage;
