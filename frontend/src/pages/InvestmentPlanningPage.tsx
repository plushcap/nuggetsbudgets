import React, { useState } from 'react';
import { Controller, useForm, useWatch, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Box, Button, Flex, Grid, Select, Table, Text, TextField } from '@radix-ui/themes';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import InvestmentsTabs from '../components/InvestmentsTabs';
import SettingsSection from '../components/SettingsSection';
import SectionCard from '../components/SectionCard';
import FormSection, { FormField } from '../components/FormSection';
import KeyValueList, { KeyValueRow } from '../components/KeyValueList';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import EmptyState from '../components/EmptyState';
import StatusDot from '../components/StatusDot';
import Notice from '../components/Notice';
import AdvisoryDisclaimer from '../components/AdvisoryDisclaimer';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { BLOCK_GAP, cx } from '../components/templateStyles';
import { fieldErrorProps } from '../components/forms/FieldError';
import { DESKTOP_ONLY, PHONE_ONLY, sumCents } from '../components/investments/reportFigures';
import { useAccountsQuery } from '../hooks/queries/accounts';
import { useSecuritiesQuery, useSellTaxImpactQuery, useTaxLossHarvestQuery, useConcentrationQuery } from '../hooks/queries/investments';
import type { SellTaxImpactParams } from '../services/api/investments';
import { apiErrorMessage } from '../utils/errors';
import { centsOf } from '../utils/currency';
import { MEDIUM_DATE, formatCalendarDate } from '../utils/dateUtils';
import { decimalTextProblem } from '../utils/decimalText';
import { focusFirstError } from '../utils/focusFirstError';
import { EMPTY_LIST } from '../utils/emptyList';
import { COST_BASIS_METHODS, COST_BASIS_METHOD_LABELS, type CostBasisMethod, sellTaxImpactQuery } from '@nuggets/shared';
import { oneOf } from '../utils/vocabularyOptions';
import { holdsInvestments } from '../utils/accountKinds';

/** What each method does to a sale, under its picker: which shares it sells. */
const METHOD_HINTS: Record<CostBasisMethod, string> = {
  fifo: 'Sells the shares you have held longest first.',
  lifo: 'Sells the shares you bought most recently first.',
  hifo: 'Sells the shares that cost the most first, for the smallest gain.',
  specific_id: "Needs the lots named one by one, which an estimate can't do: choose another method here.",
  average_cost: 'Gives every share the holding’s average cost.',
};
/** The method as the result's basis line names it. */
const METHOD_SHORT: Record<CostBasisMethod, string> = {
  fifo: 'FIFO',
  lifo: 'LIFO',
  hifo: 'highest cost',
  specific_id: 'specific lots',
  average_cost: 'average cost',
};

const dayText = (day: string) => formatCalendarDate(day, undefined, MEDIUM_DATE);
/** A day within weeks of today, without its year: "Dec 2". */
const shortDay = (day: string) => formatCalendarDate(day, undefined, { month: 'short', day: 'numeric' });
/** A rate typed as a fraction (0.24) as "24%". */
const rateText = (rate: unknown): string => `${Number((Number(rate) * 100).toFixed(2))}%`;

/** The sell-tax calculator's inputs, as typed (react-hook-form). */
export interface SellTaxFormData {
  account: string;
  security: string;
  shares: string;
  method: CostBasisMethod;
  st_rate: string;
  lt_rate: string;
}

const RATE_PROBLEM = 'Enter the rate as a fraction from 0 to 1, like 0.25.';
const rateProblem = (rate: string): string | null => {
  const text = rate.trim();
  return text !== '' && Number.isFinite(Number(text)) && Number(text) >= 0 && Number(text) <= 1 ? null : RATE_PROBLEM;
};

/**
 * The calculator's checks: each field in the page's words, then the query as
 * GET /investments/reports/sell-tax-impact reads it (`sellTaxImpactQuery`, the route's own).
 */
export const sellTaxFormSchema = z
  .object({ account: z.string(), security: z.string(), shares: z.string(), method: z.enum(COST_BASIS_METHODS), st_rate: z.string(), lt_rate: z.string() })
  .superRefine((form, ctx) => {
    const problems: Array<[keyof SellTaxFormData, string | null]> = [
      ['account', form.account ? null : 'Choose an investment account.'],
      ['security', form.security ? null : 'Choose a security.'],
      // A plain decimal: a number field takes 1e2.
      ['shares', decimalTextProblem(form.shares, 6)],
      ['st_rate', rateProblem(form.st_rate)],
      ['lt_rate', rateProblem(form.lt_rate)],
    ];
    let refused = false;
    for (const [field, message] of problems) {
      if (!message) continue;
      refused = true;
      ctx.addIssue({ code: 'custom', path: [field], message });
    }
    if (refused) return;
    const checked = sellTaxImpactQuery.safeParse(form);
    for (const issue of checked.success ? [] : checked.error.issues) ctx.addIssue({ code: 'custom', path: [String(issue.path[0] ?? 'shares')], message: issue.message });
  });

/** What the calculator asks for: the figures as numbers, as it always has. */
const sellTaxParams = (form: SellTaxFormData): SellTaxImpactParams => ({
  account: form.account,
  security: form.security,
  shares: Number(form.shares),
  method: form.method,
  st_rate: Number(form.st_rate),
  lt_rate: Number(form.lt_rate),
});

const FORM_ID = 'sell-tax-form';

const InvestmentPlanningPage: React.FC = () => {
  const { data: accounts = EMPTY_LIST } = useAccountsQuery();
  const { data: securities = EMPTY_LIST } = useSecuritiesQuery();
  const investmentAccounts = accounts.filter(holdsInvestments);

  // Sell-tax calculator inputs. Calculate stays enabled: one pressed too soon says what to fill in.
  const { control, register, handleSubmit, formState: { errors } } = useForm<SellTaxFormData>({
    defaultValues: { account: '', security: '', shares: '', method: 'fifo', st_rate: '', lt_rate: '' },
    resolver: zodResolver(sellTaxFormSchema),
    // The selects are buttons react-hook-form doesn't focus: focusFirstError, in the fields' order.
    shouldFocusError: false,
  });
  const method = useWatch({ control, name: 'method' });
  const [submitted, setSubmitted] = useState<SellTaxImpactParams | null>(null);

  const { data: impact, isError, error, isFetching } = useSellTaxImpactQuery(submitted);
  const { data: tlh } = useTaxLossHarvestQuery();
  const { data: concentration } = useConcentrationQuery(10);

  const calculate = (form: SellTaxFormData) => setSubmitted(sellTaxParams(form));
  const refused = (found: FieldErrors<SellTaxFormData>) =>
    focusFirstError(found, [
      ['account', '#tax-account'],
      ['security', '#tax-security'],
      ['shares', '#tax-shares'],
      ['st_rate', '#tax-st-rate'],
      ['lt_rate', '#tax-lt-rate'],
    ]);
  const problem = (field: keyof SellTaxFormData) => errors[field]?.message ?? null;

  // The harvest candidates are lots. Each comes with its security's page, the day it was
  // bought and the wash-sale warning, which the server decides by the rule it checks a sale
  // with, on the household's day.
  const candidates = tlh?.candidates ?? EMPTY_LIST;
  // The loss lots the server left out, in IRAs, 401(k)s and the like: a loss there saves no tax.
  const excluded = tlh?.excluded_tax_advantaged;
  const excludedText =
    excluded && excluded.lots > 0
      ? `${excluded.lots === 1 ? '1 lot at a loss' : `${excluded.lots} lots at a loss`} in ${excluded.accounts === 1 ? '1 tax-advantaged account' : `${excluded.accounts} tax-advantaged accounts`} ${excluded.lots === 1 ? 'is' : 'are'} not listed: a loss there saves no tax.`
      : null;
  // A security the pickers don't list (an inactive one) has no page to open.
  const listed = new Set(securities.map((security) => security.uuid));
  // What the portfolio is worth, as the concentration check counts it: every priced holding.
  const portfolioCents = sumCents((concentration?.rows ?? EMPTY_LIST).map((row) => row.marketValue));

  return (
    <PageContainer>
      <PageHeader eyebrow="Investments · Planning" title="Tax planning" subtitle="Preview the tax on a sale, find losses to harvest, watch concentration." />
      <PageStack>
        <InvestmentsTabs />
        {/* DetailLayout's two columns, in three areas: on a phone the result comes right under the calculator, before the candidates. */}
        <Grid
          columns={{ initial: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) minmax(260px, 340px)' }}
          rows={{ initial: 'auto', md: 'auto 1fr' }}
          areas={{ initial: '"calculator" "result" "candidates"', md: '"calculator result" "candidates result"' }}
          gap={BLOCK_GAP}
          align="start"
        >
          <Box gridArea="calculator" minWidth="0">
            <SettingsSection
              title="Sell-tax calculator"
              actions={
                <Button size="3" type="submit" form={FORM_ID}>
                  Calculate
                </Button>
              }
            >
              <form id={FORM_ID} noValidate onSubmit={handleSubmit(calculate, refused)}>
                <FormSection>
                  <FormField label="Account" htmlFor="tax-account" error={problem('account')}>
                    <Controller control={control} name="account" render={({ field }) => (
                      <Select.Root size="3" value={field.value} onValueChange={field.onChange}>
                        <Select.Trigger ref={field.ref} id="tax-account" placeholder="Choose an account" {...fieldErrorProps('tax-account', problem('account'))} />
                        <Select.Content>{investmentAccounts.map((a) => <Select.Item key={a.uuid} value={a.uuid}>{a.name}</Select.Item>)}</Select.Content>
                      </Select.Root>
                    )} />
                  </FormField>
                  <FormField label="Security" htmlFor="tax-security" error={problem('security')}>
                    <Controller control={control} name="security" render={({ field }) => (
                      <Select.Root size="3" value={field.value} onValueChange={field.onChange}>
                        <Select.Trigger ref={field.ref} id="tax-security" placeholder="Choose a security" {...fieldErrorProps('tax-security', problem('security'))} />
                        <Select.Content>{securities.map((s) => <Select.Item key={s.uuid} value={s.uuid}>{s.ticker}</Select.Item>)}</Select.Content>
                      </Select.Root>
                    )} />
                  </FormField>
                  <FormField label="Shares" htmlFor="tax-shares" error={problem('shares')}>
                    <TextField.Root id="tax-shares" size="3" type="number" min="0" step="0.000001" placeholder="100" {...register('shares')} {...fieldErrorProps('tax-shares', problem('shares'))} />
                  </FormField>
                  <FormField label="Method" htmlFor="tax-method" hint={METHOD_HINTS[method]}>
                    <Controller control={control} name="method" render={({ field }) => (
                      <Select.Root size="3" value={field.value} onValueChange={(v) => field.onChange(oneOf(COST_BASIS_METHODS, v) ?? 'fifo')}>
                        <Select.Trigger ref={field.ref} id="tax-method" />
                        <Select.Content>{COST_BASIS_METHODS.map((m) => <Select.Item key={m} value={m}>{COST_BASIS_METHOD_LABELS[m]}</Select.Item>)}</Select.Content>
                      </Select.Root>
                    )} />
                  </FormField>
                  <FormField label="Short-term rate" htmlFor="tax-st-rate" error={problem('st_rate')} hint="Your marginal rate as a fraction: 0.24 is 24%.">
                    <TextField.Root id="tax-st-rate" size="3" type="number" min="0" max="1" step="0.01" placeholder="0.24" {...register('st_rate')} {...fieldErrorProps('tax-st-rate', problem('st_rate'))} />
                  </FormField>
                  <FormField label="Long-term rate" htmlFor="tax-lt-rate" error={problem('lt_rate')} hint="For shares held over a year: 0.15 is 15%.">
                    <TextField.Root id="tax-lt-rate" size="3" type="number" min="0" max="1" step="0.01" placeholder="0.15" {...register('lt_rate')} {...fieldErrorProps('tax-lt-rate', problem('lt_rate'))} />
                  </FormField>
                </FormSection>
              </form>
            </SettingsSection>
          </Box>

          <Flex asChild gridArea="result" direction="column" gap="4" minWidth="0">
            <aside>
              <SectionCard label="Estimated result" padded>
                {/* The API's reason, or this, never an error's own text ("Failed to fetch"). */}
                {isError ? (
                  <Text as="p" size="2" color="red" role="alert">
                    {apiErrorMessage(error, 'Could not calculate — check that a price exists.')}
                  </Text>
                ) : impact && submitted ? (
                  <Flex direction="column" gap="3">
                  <KeyValueList>
                    <KeyValueRow
                      label="Proceeds"
                      value={<Money amount={impact.plan.totalProceeds} />}
                      note={`${Number(submitted.shares).toLocaleString(undefined, { maximumFractionDigits: 6 })} shares at ${ledgerMoney(impact.price_per_share)}`}
                    />
                    <KeyValueRow label={`Basis (${METHOD_SHORT[impact.method]})`} value={<Money amount={impact.plan.totalBasis} />} />
                    <KeyValueRow
                      label={centsOf(impact.plan.totalRealized) < 0 ? 'Loss' : 'Gain'}
                      value={<Money amount={impact.plan.totalRealized} tone="signed" plusSign />}
                      note={`Long-term ${ledgerMoney(impact.plan.longTermRealized)} · short-term ${ledgerMoney(impact.plan.shortTermRealized)}`}
                    />
                    {impact.tax ? (
                      <>
                        <KeyValueRow
                          total
                          label="Estimated tax"
                          value={<Money amount={impact.tax.estimatedTotalTax} />}
                          note={`Long-term at ${rateText(submitted.lt_rate)}, short-term at ${rateText(submitted.st_rate)}`}
                        />
                        <KeyValueRow label="Net after tax" value={<Money amount={impact.tax.netProceedsAfterTax} />} />
                      </>
                    ) : (
                      // A tax-advantaged account: a sale inside it owes no capital-gains tax.
                      <KeyValueRow total label="Capital-gains tax" value="None" note="A tax-advantaged account" />
                    )}
                  </KeyValueList>
                  {impact.tax_advantaged && impact.note && (
                    <Notice tone="info" title="No capital-gains tax here">
                      {impact.note}
                    </Notice>
                  )}
                  </Flex>
                ) : (
                  <Text as="p" size="2" color="gray">
                    {isFetching ? 'Calculating…' : 'Fill in the sale and press Calculate: its proceeds, gain and estimated tax appear here.'}
                  </Text>
                )}
              </SectionCard>
              <AdvisoryDisclaimer />
              <SectionCard label="Concentration" description={`More than ${concentration?.threshold_pct ?? 10}% of the portfolio in one security is flagged.`}>
                {!concentration || concentration.rows.length === 0 ? (
                  <EmptyState bare compact level="none" title="No holdings." />
                ) : (
                  <Flex asChild direction="column" m="0" p="0">
                    <ul className="list-none">
                      {concentration.rows.map((row) => (
                        <Flex asChild key={row.securityId} justify="between" align="center" gap="3" px="20px" py="10px" className="border-b border-[var(--hairline-soft)] last:border-b-0">
                          <li>
                            <Flex direction="column" minWidth="0">
                              <Text size="2" weight="medium">
                                {row.ticker}
                              </Text>
                              {row.exceedsThreshold && <StatusDot tone="amber">Concentrated</StatusDot>}
                            </Flex>
                            <Flex direction="column" align="end">
                              <Text size="2" weight={row.exceedsThreshold ? 'bold' : 'regular'} className="tabular-nums">
                                {row.portfolioPct.toFixed(1)}%
                              </Text>
                              <Text color="gray" className="note-text">
                                <Money amount={row.marketValue} />
                              </Text>
                            </Flex>
                          </li>
                        </Flex>
                      ))}
                    </ul>
                  </Flex>
                )}
              </SectionCard>
            </aside>
          </Flex>

          <Box gridArea="candidates" minWidth="0">
            <TableCard
              title="Loss-harvest candidates"
              minWidth="0"
              {...(candidates.length === 0
                ? { empty: <EmptyState bare compact level="none" title={excludedText ? 'No lots in taxable accounts are at a loss.' : 'No lots are currently at a loss.'} /> }
                : {})}
              {...(tlh && (candidates.length > 0 || excludedText)
                ? {
                    footer: (
                      <Flex direction="column" gap="2">
                        {candidates.length > 0 && (
                          <StatusDot tone="amber" variant="plain">
                            {tlh.note}
                          </StatusDot>
                        )}
                        {excludedText && (
                          <Text as="p" color="gray" className="note-text">
                            {excludedText}
                          </Text>
                        )}
                      </Flex>
                    ),
                  }
                : {})}
            >
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Security</Table.ColumnHeaderCell>
                  <MoneyHeaderCell className={cx(DESKTOP_ONLY, 'whitespace-nowrap')}>Market value</MoneyHeaderCell>
                  <MoneyHeaderCell className="sm:whitespace-nowrap">Unrealized loss</MoneyHeaderCell>
                  <MoneyHeaderCell className={cx(DESKTOP_ONLY, 'whitespace-nowrap')}>% of portfolio</MoneyHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {candidates.map((candidate) => {
                  const wash = candidate.wash_sale;
                  return (
                    <TableRow key={candidate.lot_uuid} align="center">
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <Text size="2">
                            {listed.has(candidate.security_uuid) ? (
                              <RowLink to={`/investments/positions/${candidate.security_uuid}`}>{candidate.ticker}</RowLink>
                            ) : (
                              <Text weight="medium">{candidate.ticker}</Text>
                            )}
                          </Text>
                          <Text color="gray" className="note-text">
                            Lot bought {dayText(candidate.acquisition_date)}
                          </Text>
                          {wash && (
                            <Text color="amber" weight="medium" className="note-text">
                              Wash sale until {shortDay(wash.until)}: more bought {shortDay(wash.bought)}
                            </Text>
                          )}
                        </Flex>
                      </Table.RowHeaderCell>
                      <MoneyCell className={DESKTOP_ONLY}>
                        <Money amount={candidate.market_value} />
                      </MoneyCell>
                      <MoneyCell>
                        <Flex direction="column" align="end">
                          {/* The API sends the size of the loss: shown as the loss it is. */}
                          <Money amount={-candidate.unrealized_loss} tone="negative" />
                          {/* A phone's table leaves the other two columns out: the lot's value goes under its loss. */}
                          <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                            of <Money amount={candidate.market_value} />
                          </Text>
                        </Flex>
                      </MoneyCell>
                      <MoneyCell className={DESKTOP_ONLY}>{portfolioCents > 0 ? `${((centsOf(candidate.market_value) / portfolioCents) * 100).toFixed(1)}%` : '—'}</MoneyCell>
                    </TableRow>
                  );
                })}
              </Table.Body>
            </TableCard>
          </Box>
        </Grid>
      </PageStack>
    </PageContainer>
  );
};

export default InvestmentPlanningPage;
