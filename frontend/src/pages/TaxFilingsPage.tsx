import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge, Button, Flex, Grid, Table, Text } from '@radix-ui/themes';
import type { TaxFilingSummary, TaxJurisdiction } from '@nuggets/shared';
import { useTaxFilingsQuery } from '../hooks/queries';
import { FILING_STATUS_NAMES, federalRate, filedNet, filingPath, ratePercent, refundWord, returnOf } from '../utils/taxFilings';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import SectionCard from '../components/SectionCard';
import KeyValueList from '../components/KeyValueList';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import PaycheckTabs from '../components/paychecks/PaycheckTabs';
import AddTaxYearDialog from '../components/taxFilings/AddTaxYearDialog';
import TaxYearsChart from '../components/taxFilings/TaxYearsChart';
import { eyebrowText } from '../components/Eyebrow';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { rowClick } from '../components/StretchedLink';

const filingStatus = (filing: TaxFilingSummary) => [FILING_STATUS_NAMES[filing.filing_status], filing.state].filter(Boolean).join(' · ');

/** A return's refund (below 0, owed), when it is filed. */
const outcome = (filing: TaxFilingSummary, jurisdiction: TaxJurisdiction): number | null => returnOf(filing.returns, jurisdiction)?.refund ?? null;

/** Whether the year is filed, by the federal return. */
const YearBadge: React.FC<{ filing: TaxFilingSummary }> = ({ filing }) => {
  const status = returnOf(filing.returns, 'federal')?.status;
  if (status === 'filed') return <Badge color="green">Filed</Badge>;
  if (status === 'extension') return <Badge color="amber">Extension</Badge>;
  return <Badge color="gray">Not filed</Badge>;
};

const guess = (cents: number) => `${refundWord(cents)} ${ledgerMoney(Math.abs(cents) / 100)}`;

/** One of the two years with an estimate: what it comes to, or the button that begins it. */
const EstimateYear: React.FC<{ year: number; filing: TaxFilingSummary | undefined; next: boolean }> = ({ year, filing, next }) => (
  <SectionCard title={`${year}`} description={next ? 'Next year' : 'Not filed yet'} {...(filing ? { viewTo: filingPath(filing.uuid), viewLabel: `Open ${year}` } : {})} padded>
    {filing?.estimate ? (
      <KeyValueList
        items={[
          { label: 'Federal', value: guess(filing.estimate.federal), note: 'Estimate' },
          ...(filing.estimate.state === null ? [] : [{ label: `State${filing.state ? ` (${filing.state})` : ''}`, value: guess(filing.estimate.state), note: 'Estimate' }]),
          { label: 'Forms still to come', value: String(filing.forms_missing) },
        ]}
      />
    ) : filing ? (
      <Text size="2" color="gray">
        No estimate for this year.
      </Text>
    ) : (
      <Flex direction="column" gap="3" align="start">
        <Text size="2" color="gray">
          {next ? 'See what your pay, and your stock if it vests, may cost you in tax.' : 'Estimate the tax from your paychecks, and keep the year’s forms in one place.'}
        </Text>
        <Button asChild>
          <Link to={`/paychecks/tax-filings/new/${year}`}>{`Start ${year}`}</Link>
        </Button>
      </Flex>
    )}
  </SectionCard>
);

/** Tax filings: a chart of the filed years, the year not filed yet and the one after it with their estimates, then every year kept. */
const TaxFilingsPage: React.FC = () => {
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const query = useTaxFilingsQuery({ meta: { suppressErrorToast: true } });
  if (query.isError && !query.data) {
    return <LoadError title="Couldn't load your tax filings" message="Your tax filings didn’t load. Try again in a moment." error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />;
  }
  const list = query.data;
  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Pay & Taxes')}
        title="Tax filings"
        subtitle="Each year’s forms, returns, payments and refunds, with an estimate until you file. Nuggets doesn’t prepare or send a return."
        actions={
          <Button size="3" variant="soft" onClick={() => setAdding(true)}>
            Add tax year
          </Button>
        }
      />
      <PageStack>
        <PaycheckTabs />
        {!list ? (
          <PageLoader label="Loading tax filings…" />
        ) : (
          <>
            <TaxYearsChart filings={list.filings} />
            <Grid columns={{ initial: '1', md: '2' }} gap="4">
              {list.estimate_years.map((year, at) => (
                <EstimateYear key={year} year={year} next={at === 1} filing={list.filings.find((filing) => filing.tax_year === year)} />
              ))}
            </Grid>
            {list.filings.length > 0 && (
              <TableCard title="Every year" minWidth="0" note="Tax rate: as the federal return prints it">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Year</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell justify="end" className="max-sm:hidden">
                      Effective tax rate
                    </Table.ColumnHeaderCell>
                    <MoneyHeaderCell className="max-sm:hidden">Federal refund</MoneyHeaderCell>
                    <MoneyHeaderCell className="max-sm:hidden">State refund</MoneyHeaderCell>
                    <MoneyHeaderCell>Net refund</MoneyHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {list.filings.map((filing) => (
                    <TableRow key={filing.uuid} align="center" onClick={rowClick(() => navigate(filingPath(filing.uuid)))}>
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <RowLink to={filingPath(filing.uuid)}>{filing.tax_year}</RowLink>
                          <Text as="span" color="gray" weight="regular" className="note-text">
                            {filingStatus(filing)}
                          </Text>
                        </Flex>
                      </Table.RowHeaderCell>
                      <Table.Cell>
                        <YearBadge filing={filing} />
                      </Table.Cell>
                      <Table.Cell justify="end" className="tabular-nums max-sm:hidden">
                        {ratePercent(federalRate(filing))}
                      </Table.Cell>
                      <MoneyCell className="max-sm:hidden">
                        <Money amount={outcome(filing, 'federal')} fallback="—" tone="negative" />
                      </MoneyCell>
                      <MoneyCell className="max-sm:hidden">
                        <Money amount={outcome(filing, 'state')} fallback="—" tone="negative" />
                      </MoneyCell>
                      <MoneyCell>
                        <Money amount={filedNet(filing)} fallback="—" tone="negative" />
                      </MoneyCell>
                    </TableRow>
                  ))}
                </Table.Body>
              </TableCard>
            )}
          </>
        )}
      </PageStack>
      <AddTaxYearDialog open={adding} onOpenChange={setAdding} />
    </PageContainer>
  );
};

export default TaxFilingsPage;
