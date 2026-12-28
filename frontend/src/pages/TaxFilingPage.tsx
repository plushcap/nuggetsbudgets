import React from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Box, Button, Text } from '@radix-ui/themes';
import { Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { TAX_ESTIMATE_FIRST_YEAR, type TaxFilingDetail, type TaxJurisdiction } from '@nuggets/shared';
import { useDeleteTaxFilingMutation, useTaxFilingQuery } from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { logger } from '../utils/logger';
import { FILING_STATUS_NAMES, filingName, filingPath, netRefund, refundWord, returnOf } from '../utils/taxFilings';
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
import DocumentBrowser from '../components/documents/DocumentBrowser';
import { ParamTabPanel, ParamTabs, type ParamTab } from '../components/TabNav';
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

type Outcome = ReturnType<typeof outcomeOf>;

/** One return's refund, below 0 owed: the filed one's (`filed`), else the estimate's (`shown` is either), and what the vests to come would make it. */
function outcomeOf({ returns, estimate }: Pick<TaxFilingDetail, 'returns' | 'estimate'>, jurisdiction: TaxJurisdiction) {
  const recorded = returnOf(returns, jurisdiction);
  const read = (which: 'without_vests' | 'with_vests') => {
    const found = estimate?.[which];
    return found ? (jurisdiction === 'federal' ? found.refund : found.state.refund) / 100 : null;
  };
  const filed = recorded?.status === 'filed' ? recorded.refund : null;
  const estimated = read('without_vests');
  return { filed, estimated, shown: filed ?? estimated, vested: read('with_vests') };
}

/** "refund $1,234.00", or "owed $1,234.00". */
const inWords = (amount: number) => `${refundWord(amount).toLowerCase()} ${ledgerMoney(Math.abs(amount))}`;

/** One return's refund or amount owed. */
const OutcomeStat: React.FC<{ outcome: Outcome; name: string }> = ({ outcome: { filed, estimated, shown, vested }, name }) => {
  const note = filed !== null ? (estimated === null ? 'As filed' : `As filed. Estimated: ${inWords(estimated)}`) : vested !== null ? `If your stock vests: ${inWords(vested)}` : 'Estimate';
  return (
    <Stat
      label={`${name} ${shown === null ? 'refund' : refundWord(shown).toLowerCase()}`}
      value={<Money amount={shown === null ? null : Math.abs(shown)} fallback="Not entered" />}
      note={shown === null ? 'Record the return to see it' : note}
    />
  );
};

/** The band's lead: the federal and state amounts together, or which of them it still needs. */
const NetStat: React.FC<{ state: string | null; federal: Outcome; stateOutcome: Outcome | null }> = ({ state, federal, stateOutcome }) => {
  const net = netRefund(state, federal.shown, stateOutcome?.shown ?? null);
  const parts = [federal, stateOutcome].filter((part): part is Outcome => part !== null && part.shown !== null);
  const filed = parts.filter((part) => part.filed !== null).length;
  const vested = netRefund(state, federal.filed ?? federal.vested, stateOutcome && (stateOutcome.filed ?? stateOutcome.vested));
  const note =
    net === null
      ? `Needs the ${federal.shown === null ? 'federal' : (state ?? 'state')} amount`
      : filed === parts.length
        ? 'As filed'
        : vested !== null
          ? `If your stock vests: ${inWords(vested)}`
          : filed > 0
            ? 'Part filed, part estimated'
            : 'Estimate';
  return (
    <Stat lead labelTone="gold" label={`Net ${net === null ? 'refund' : refundWord(net).toLowerCase()}`} value={<Money amount={net === null ? null : Math.abs(net)} fallback="Not known yet" />} note={note} />
  );
};

type FilingTab = 'overview' | 'forms' | 'documents';
const TABS: readonly ParamTab<FilingTab>[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'forms', label: 'Forms' },
  { value: 'documents', label: 'Documents' },
];

/** A tax year: what it comes to, then tabs (`?tab=`) for its notes, estimate, payments and returns, for its forms, and for its documents. */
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
  const needed = forms.filter((form) => form.status !== 'not_needed').length;
  const federal = returnOf(returns, 'federal');
  const state = returnOf(returns, 'state');
  const stateEstimated = estimate !== null && filing.state !== null && estimate.without_vests.state.method !== 'none';
  const federalOutcome = outcomeOf(detail, 'federal');
  const stateOutcome = filing.state !== null || state ? outcomeOf(stateEstimated ? detail : { returns, estimate: null }, 'state') : null;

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
          <NetStat state={filing.state} federal={federalOutcome} stateOutcome={stateOutcome} />
          <OutcomeStat outcome={federalOutcome} name="Federal" />
          {stateOutcome && <OutcomeStat outcome={stateOutcome} name={filing.state ?? 'State'} />}
          <Stat label="Forms still to come" value={String(missing)} note={forms.length === 0 ? 'None expected yet' : needed === 0 ? 'None needed' : `${needed} expected`} to={`${filingPath(filing.uuid)}?tab=forms`} />
        </StatBand>
        <ParamTabs label={filingName(filing)} tabs={TABS}>
          <ParamTabPanel value="overview">
            <PageStack>
              <EstimateNotices detail={detail} editPath={editPath} />
              <DetailLayout side={<TaxReturnsCard detail={detail} />}>
                {filing.notes && (
                  <SectionCard label="Notes" padded>
                    <Text as="p" size="2" className="whitespace-pre-wrap">
                      {filing.notes}
                    </Text>
                  </SectionCard>
                )}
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
          </ParamTabPanel>
          <ParamTabPanel value="forms">
            <TaxFormsCard filingUuid={filing.uuid} forms={forms} confirmAsync={confirmAsync} />
          </ParamTabPanel>
          <ParamTabPanel value="documents">
            <PageStack>
              <SuggestedDocumentsCard filingUuid={filing.uuid} documents={detail.suggested_documents} />
              <Box>
                <DocumentBrowser record={{ kind: 'tax_filing', uuid: filing.uuid }} />
              </Box>
            </PageStack>
          </ParamTabPanel>
        </ParamTabs>
      </PageStack>
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default TaxFilingPage;
