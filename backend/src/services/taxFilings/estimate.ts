import {
  STATE_TAX_RULES,
  TAX_ESTIMATE_FIRST_YEAR,
  TAX_ESTIMATE_LAST_PUBLISHED_YEAR,
  TAX_LINES,
  estimateTax,
  stateMethod,
  supplementalWithholding,
  type TaxEstimate,
  type TaxEstimateAnswer,
  type TaxEstimateInput,
  type TaxEstimateLine,
  type TaxLine,
} from '@nuggets/shared';
import { centsToNumber } from '../../utils/money.js';
import type { FilingRow } from './filingRows.js';
import { emptyJobYear, payOfYears, peopleOn, type JobYear, type TaxPerson } from './pay.js';
import { recordedLines, vestsOutsidePay, type VestOutsidePay } from './records.js';

/**
 * A filing's tax estimate: its input gathered from what was typed for the year, the ledger's records
 * and the filing before it, and worked out by @nuggets/shared (taxEstimate.ts). A figure typed wins.
 */

/** The lines a year not begun takes from the filing before it. Not sales: a gain isn't a habit. */
const CARRIED: readonly TaxLine[] = ['interest', 'dividends', 'qualified_dividends', 'mortgage_interest', 'property_taxes', 'charitable_gifts', 'other_itemized'];

/** The year's last estimated payment is due January 15 of the next, or a few days on over a weekend and a holiday. */
const LAST_ESTIMATED_DAY = '01-18';

type Line = { cents: number; source: TaxEstimateLine['source']; insteadOf: number | null };

interface YearInputs {
  filing: FilingRow;
  jobs: JobYear[];
  /** Still to come. */
  vests: VestOutsidePay[];
  lines: Record<TaxLine, Line>;
  /** Sent to the state in the year, with this return or the one before: a balance paid, not a refund. */
  statePaid: number;
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** The estimates of a ledger's filings on one day. Each year is read once, however many estimates it is in. */
export class TaxEstimator {
  private readonly inputs = new Map<number, Promise<YearInputs>>();

  constructor(
    private readonly filings: readonly FilingRow[],
    private readonly people: readonly TaxPerson[],
    private readonly today: string,
  ) {}

  private filingOf(year: number): FilingRow | undefined {
    return this.filings.find((filing) => filing.tax_year === year);
  }

  private inputsOf(filing: FilingRow): Promise<YearInputs> {
    const found = this.inputs.get(filing.tax_year) ?? this.read(filing);
    this.inputs.set(filing.tax_year, found);
    return found;
  }

  private async read(filing: FilingRow): Promise<YearInputs> {
    const year = filing.tax_year;
    const counted = peopleOn(this.people, filing.person?.id ?? null);
    const paid = (await payOfYears([year], counted, this.today)).get(year) ?? [];
    const uncounted = (await vestsOutsidePay(year, this.today)).filter((vest) => counted.some((person) => person.id === vest.person.id));
    // One that has happened is pay already, though its paystub isn't in yet.
    const { jobs } = vestPay({ filing, jobs: paid }, uncounted.filter((vest) => vest.happened).flatMap(pricedVest));
    const vests = uncounted.filter((vest) => !vest.happened);
    const recorded = await recordedLines(year, this.today);
    const before = this.filingOf(year - 1);
    const carried = before && year > Number(this.today.slice(0, 4)) ? (await this.inputsOf(before)).lines : null;
    const prior = before ? await this.priorYear(before) : null;

    const lineOf = (line: TaxLine): Line => {
      let found: Omit<Line, 'insteadOf'> | null = null;
      const record = (recorded as Partial<Record<TaxLine, number>>)[line];
      if (record !== undefined) found = { cents: record, source: 'records' };
      else if (line === 'prior_year_tax' || line === 'prior_year_agi') found = prior && { cents: line === 'prior_year_tax' ? prior.tax : prior.agi, source: 'last_year' };
      else if (carried && CARRIED.includes(line) && carried[line].source !== 'none') found = { cents: carried[line].cents, source: 'last_year' };
      const typed = filing.amounts.get(line);
      if (typed !== undefined) return { cents: typed, source: 'entered', insteadOf: found?.cents ?? null };
      return { ...(found ?? { cents: 0, source: 'none' as const }), insteadOf: null };
    };
    const statePaid = sum(
      this.filings.flatMap((one) =>
        one.payments.filter((payment) => payment.jurisdiction === 'state' && payment.kind !== 'refund' && payment.paid_on.startsWith(`${year}-`)).map((payment) => payment.cents),
      ),
    );
    return { filing, jobs, vests, statePaid, lines: Object.fromEntries(TAX_LINES.map((line) => [line, lineOf(line)])) as Record<TaxLine, Line> };
  }

  /** The tax and income of the year before, for the penalty check: as filed, else as estimated. Null with neither. */
  private async priorYear(before: FilingRow): Promise<{ tax: number; agi: number } | null> {
    const filed = before.returns.find((one) => one.jurisdiction === 'federal' && one.status === 'filed');
    if (filed?.total_tax != null && filed.adjusted_gross_income != null) return { tax: filed.total_tax, agi: filed.adjusted_gross_income };
    if (before.tax_year < TAX_ESTIMATE_FIRST_YEAR) return null;
    const estimate = estimateTax(inputFor(await this.inputsOf(before)));
    return { tax: filed?.total_tax ?? estimate.total_tax, agi: filed?.adjusted_gross_income ?? estimate.agi };
  }

  /** The filing's estimate; null for a year before the app's tax tables. */
  async estimate(filing: FilingRow): Promise<TaxEstimateAnswer | null> {
    if (filing.tax_year < TAX_ESTIMATE_FIRST_YEAR) return null;
    const inputs = await this.inputsOf(filing);
    const without = estimateTax(inputFor(inputs));
    const priced = inputs.vests.flatMap(pricedVest);
    let withVests: TaxEstimate | null = null;
    let vests: TaxEstimateAnswer['vests'] = null;
    if (inputs.vests.length > 0) {
      const added = vestPay(inputs, priced);
      withVests = priced.length > 0 ? estimateTax(inputFor({ ...inputs, jobs: added.jobs })) : null;
      const federalTax = withVests ? withVests.total_tax - without.total_tax : 0;
      vests = {
        count: inputs.vests.length,
        unpriced: inputs.vests.length - priced.length,
        value: centsToNumber(sum(priced.map((vest) => vest.cents))),
        federal_withheld: centsToNumber(added.federal),
        state_withheld: centsToNumber(added.state),
        federal_tax: centsToNumber(federalTax),
        federal_gap: centsToNumber(Math.max(0, federalTax - (withVests ? withVests.paid - without.paid : 0))),
      };
    }
    const rules = filing.state === null ? undefined : STATE_TAX_RULES[filing.state];
    return {
      without_vests: without,
      with_vests: withVests,
      vests,
      jobs: inputs.jobs.map((job) => ({
        person: { uuid: job.person.uuid, name: job.person.name },
        employer: job.employer,
        source: job.source,
        wages: centsToNumber(job.wages),
        federal_withheld: centsToNumber(job.federalWithheld),
        state_withheld: centsToNumber(job.stateWithheld),
        paychecks_to_come: job.toCome,
      })),
      lines: TAX_LINES.map((line) => {
        const { cents, source, insteadOf } = inputs.lines[line];
        return { line, amount: centsToNumber(cents), source, instead_of: insteadOf === null ? null : centsToNumber(insteadOf) };
      }),
      federal_rules_year: Math.min(filing.tax_year, TAX_ESTIMATE_LAST_PUBLISHED_YEAR),
      state_rules_year: rules ? Math.min(filing.tax_year, rules.last_year) : null,
      state_notes: rules?.notes ?? null,
    };
  }
}

type PricedVest = VestOutsidePay & { cents: number };
const pricedVest = (vest: VestOutsidePay): PricedVest[] => (vest.cents === null ? [] : [{ ...vest, cents: vest.cents }]);

/** The jobs with `vests` paid by them, and what their employers hold back of it. */
function vestPay(inputs: Pick<YearInputs, 'filing' | 'jobs'>, vests: readonly PricedVest[]): { jobs: JobYear[]; federal: number; state: number } {
  const { filing } = inputs;
  const method = stateMethod(filing.state, filing.state_rate_percent);
  const stateRate = method === 'rules' ? (STATE_TAX_RULES[filing.state ?? '']?.supplemental_rate ?? 0) : method === 'rate' ? (filing.state_rate_percent ?? 0) / 100 : 0;
  const jobs = inputs.jobs.map((job) => ({ ...job }));
  const totals = { federal: 0, state: 0 };
  for (const vest of vests) {
    let job = jobs.find((one) => one.person.id === vest.person.id && one.employer.uuid === vest.employer.uuid);
    if (!job) {
      job = emptyJobYear(vest.person, vest.employer);
      jobs.push(job);
    }
    const federal = supplementalWithholding(vest.cents, job.supplemental);
    const state = Math.round(vest.cents * stateRate);
    job.wages += vest.cents;
    job.medicareWages += vest.cents;
    job.federalWithheld += federal;
    job.stateWithheld += state;
    job.supplemental += vest.cents;
    totals.federal += federal;
    totals.state += state;
  }
  return { jobs, ...totals };
}

function inputFor({ filing, jobs, lines, statePaid }: Pick<YearInputs, 'filing' | 'jobs' | 'lines' | 'statePaid'>): TaxEstimateInput {
  const amount = (line: TaxLine): number => lines[line].cents;
  const known = (line: TaxLine): number | null => (lines[line].source === 'none' ? null : lines[line].cents);
  const paid = (jurisdiction: 'federal' | 'state', kind: 'estimated' | 'extension'): number =>
    sum(filing.payments.filter((payment) => payment.jurisdiction === jurisdiction && payment.kind === kind).map((payment) => payment.cents));
  const onTime = sum(
    filing.payments.filter((payment) => payment.jurisdiction === 'federal' && payment.kind === 'estimated' && payment.paid_on <= `${filing.tax_year + 1}-${LAST_ESTIMATED_DAY}`).map((payment) => payment.cents),
  );
  return {
    year: filing.tax_year,
    status: filing.filing_status,
    filers_65: filing.filers_65,
    children: filing.children,
    state: filing.state,
    state_rate_percent: filing.state_rate_percent,
    jobs: jobs.map((job) => ({ wages: job.wages, medicare_wages: job.medicareWages })),
    other_wages: amount('other_wages'),
    interest: amount('interest'),
    dividends: amount('dividends'),
    qualified_dividends: amount('qualified_dividends'),
    short_term_gains: amount('short_term_gains'),
    long_term_gains: amount('long_term_gains'),
    other_income: amount('other_income'),
    adjustments: amount('adjustments'),
    mortgage_interest: amount('mortgage_interest'),
    property_taxes: amount('property_taxes'),
    charitable_gifts: amount('charitable_gifts'),
    other_itemized: amount('other_itemized'),
    federal_credits: amount('federal_credits'),
    state_subtractions: amount('state_subtractions'),
    state_credits: amount('state_credits'),
    federal_withheld: sum(jobs.map((job) => job.federalWithheld)) + amount('other_federal_withheld'),
    state_withheld: sum(jobs.map((job) => job.stateWithheld)) + amount('other_state_withheld'),
    // Paid before the return: not the balance sent with it, nor a refund.
    federal_payments: onTime,
    federal_late_payments: paid('federal', 'estimated') - onTime + paid('federal', 'extension'),
    state_payments: paid('state', 'estimated') + paid('state', 'extension'),
    state_paid_in_year: statePaid,
    prior_year_tax: known('prior_year_tax'),
    prior_year_agi: known('prior_year_agi'),
  };
}
