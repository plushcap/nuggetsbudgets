import { SaxesParser } from 'saxes';

/**
 * Reads the Statement data XML that my Social Security offers for download (SSA's schema,
 * namespace http://ssa.gov/osss/schemas/2.0: OnlineSocialSecurityStatementData). Pure: no I/O, no
 * logging (the file is a person's earnings; nothing of it is logged anywhere).
 *
 * Safe by construction: saxes is a non-validating parser that never fetches anything and expands
 * only XML's five predefined entities and character references, and this reader refuses any
 * document type declaration outright (no DTD, so no external entities and no entity expansion:
 * no XXE, no "billion laughs"), any processing instruction, more than {@link MAX_ELEMENTS}
 * elements or {@link MAX_DEPTH} levels, and text over {@link MAX_TEXT} characters. The size is
 * bounded before it gets here (the route's limits).
 *
 * The name on the statement is read past and never kept.
 */

export const SSA_STATEMENT_NAMESPACE_PREFIX = 'http://ssa.gov/osss/schemas/';
const ROOT = 'OnlineSocialSecurityStatementData';
/** SSA's namespace, any version of it: http://ssa.gov/osss/schemas/2.0. */
const isStatementNamespace = (uri: string): boolean =>
  uri.startsWith(SSA_STATEMENT_NAMESPACE_PREFIX) && /^\d{1,3}(\.\d{1,3}){0,2}$/.test(uri.slice(SSA_STATEMENT_NAMESPACE_PREFIX.length));
/** The full retirement age a statement can give, in months (65 to 67 in law; 60 to 70 read). */
const FRA_AGE_MONTHS = { min: 60 * 12, max: 70 * 12 } as const;

const MAX_ELEMENTS = 5000;
const MAX_DEPTH = 8;
const MAX_TEXT = 1000;
/** The largest whole-dollar figure read (an estimate or a year's earnings). */
const MAX_DOLLARS = 100_000_000;

/** An estimate at an age: the age in months, the benefit a month in cents (whole dollars, as given). */
export interface StatementEstimate {
  age_months: number;
  monthly_cents: number;
}

/** A year of the earnings record, in cents; null where it isn't posted yet (SSA writes -1, or leaves it out). */
export interface StatementEarningsYear {
  year: number;
  fica_cents: number | null;
  medicare_cents: number | null;
}

export interface ParsedSocialSecurityStatement {
  /** FileCreationDate's calendar day, as written ('YYYY-MM-DD'). */
  statement_date: string;
  /** DateOfBirth ('YYYY-MM-DD'); null when it is missing. */
  birth_date: string | null;
  /** Age62RetirementEstimate … Age70RetirementEstimate, by age. */
  by_age: StatementEstimate[];
  early: StatementEstimate | null;
  full: StatementEstimate | null;
  delayed: StatementEstimate | null;
  disability_cents: number | null;
  death_benefit_cents: number | null;
  survivors: {
    child_cents: number | null;
    family_cents: number | null;
    retired_spouse_cents: number | null;
    spouse_with_child_cents: number | null;
  };
  earnings: StatementEarningsYear[];
}

/** Not a Statement data file this can read: `reason` says why, for people (the service answers it 400 SS_STATEMENT_INVALID). */
export class StatementParseError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'StatementParseError';
  }
}

const statementInvalid = (reason: string): StatementParseError => new StatementParseError(reason);

interface Node {
  name: string;
  attributes: Record<string, string>;
  children: Node[];
  text: string;
}

/** The document as a small tree of the elements in the root's namespace (SSA's); those of another namespace are left out, with everything inside them. */
function parseTree(xml: string): Node {
  const parser = new SaxesParser({ xmlns: true, position: false });
  const stack: Node[] = [];
  let root: Node | null = null;
  let rootUri = '';
  const foreign = new WeakSet<Node>();
  let count = 0;
  let failure: string | null = null;
  const fail = (reason: string) => {
    failure ??= reason;
  };
  parser.on('doctype', () => fail('it has a document type declaration'));
  parser.on('processinginstruction', () => fail('it has a processing instruction'));
  parser.on('opentag', (tag) => {
    // Refused already: the rest is read past, building nothing.
    if (failure) return;
    count += 1;
    if (count > MAX_ELEMENTS) fail('it has too many elements');
    if (stack.length >= MAX_DEPTH) fail('it is nested too deeply');
    if (stack.length === 0 && (tag.local !== ROOT || !isStatementNamespace(String(tag.uri ?? '')))) {
      fail('it isn’t SSA’s Statement data');
    }
    const attributes: Record<string, string> = {};
    for (const attribute of Object.values(tag.attributes)) {
      if (typeof attribute === 'object' && attribute.prefix !== 'xmlns' && attribute.local !== 'xmlns') attributes[attribute.local] = attribute.value;
    }
    const node: Node = { name: tag.local ?? '', attributes, children: [], text: '' };
    // Only the root's namespace is the statement's: an element of another (or of none), and all
    // inside it, is kept off the tree (still on the stack, so its end tag closes it).
    const parent = stack.at(-1);
    const inside = parent === undefined || (!foreign.has(parent) && String(tag.uri ?? '') === rootUri);
    if (inside) parent?.children.push(node);
    else foreign.add(node);
    stack.push(node);
    if (!root) {
      root = node;
      rootUri = String(tag.uri ?? '');
    }
  });
  const addText = (text: string) => {
    const node = stack.at(-1);
    // The indentation between elements is no value.
    if (!node || foreign.has(node) || failure || text.trim() === '') return;
    node.text += text;
    if (node.text.length > MAX_TEXT) fail('a value is too long');
  };
  parser.on('text', addText);
  parser.on('cdata', addText);
  parser.on('closetag', () => {
    if (!failure) stack.pop();
  });
  parser.on('error', (err) => {
    // saxes' message names the parser's position, not the file's content; it isn't passed on.
    void err;
    fail('it isn’t well-formed XML');
  });
  try {
    parser.write(xml).close();
  } catch {
    fail('it isn’t well-formed XML');
  }
  if (failure) throw statementInvalid(failure);
  if (!root) throw statementInvalid('it is empty');
  return root;
}

const child = (node: Node | undefined, name: string): Node | undefined => node?.children.find((c) => c.name === name);
const textOf = (node: Node | undefined): string | null => {
  const text = node?.text.trim();
  return text === undefined || text === '' ? null : text;
};

/** Whole dollars (or dollars and cents) as cents; null when missing, negative (SSA's -1: not posted) or unreadable. */
function dollarsCents(node: Node | undefined): number | null {
  const text = textOf(node)?.replace(/[$,]/g, '');
  if (text === null || text === undefined) return null;
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) return null;
  const value = Number(text);
  if (value < 0 || value > MAX_DOLLARS) return null;
  return Math.round(value * 100);
}

const isDay = (text: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [y, m, d] = text.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

/** A plain decimal whole number (no sign, exponent, hex or spaces), else NaN. */
const wholeNumber = (text: string | null | undefined): number => (text !== null && text !== undefined && /^\d{1,4}$/.test(text) ? Number(text) : Number.NaN);

/** An estimate element: RetirementAge (Years, and Months when given) and Estimate. */
function estimateOf(node: Node | undefined): StatementEstimate | null {
  if (!node) return null;
  const age = child(node, 'RetirementAge');
  const years = wholeNumber(textOf(child(age, 'Years')));
  const monthsText = textOf(child(age, 'Months'));
  const months = monthsText === null ? 0 : wholeNumber(monthsText);
  const monthly = dollarsCents(child(node, 'Estimate'));
  if (!Number.isInteger(years) || years < 50 || years > 80 || !Number.isInteger(months) || months < 0 || months > 11 || monthly === null) return null;
  return { age_months: years * 12 + months, monthly_cents: monthly };
}

/** The full-retirement estimate, when its age is one a full retirement age can be (else none). */
const fullOf = (estimate: StatementEstimate | null): StatementEstimate | null =>
  estimate && estimate.age_months >= FRA_AGE_MONTHS.min && estimate.age_months <= FRA_AGE_MONTHS.max ? estimate : null;

/** Parse a Statement data file, or throw a {@link StatementParseError}. */
export function parseSocialSecurityStatement(xml: string): ParsedSocialSecurityStatement {
  if (typeof xml !== 'string' || xml.trim() === '') throw statementInvalid('it is empty');
  const root = parseTree(xml.replace(/^\uFEFF/, ''));

  const created = textOf(child(root, 'FileCreationDate'));
  const statementDate = created?.slice(0, 10) ?? '';
  if (!isDay(statementDate)) throw statementInvalid('it has no file creation date');
  const birth = textOf(child(child(root, 'UserInformation'), 'DateOfBirth'));
  const birthDate = birth !== null && isDay(birth.slice(0, 10)) ? birth.slice(0, 10) : null;

  const estimates = child(root, 'EstimatedBenefits');
  const byAge: StatementEstimate[] = [];
  for (let age = 62; age <= 70; age += 1) {
    const estimate = estimateOf(child(estimates, `Age${age}RetirementEstimate`));
    if (estimate) byAge.push(estimate);
  }

  const statementYear = Number(statementDate.slice(0, 4));
  const record = child(root, 'EarningsRecord');
  const earnings = new Map<number, StatementEarningsYear>();
  for (const node of record?.children ?? []) {
    if (node.name !== 'Earnings') continue;
    const start = wholeNumber(node.attributes['startYear']);
    const end = wholeNumber(node.attributes['endYear'] ?? node.attributes['startYear']);
    // One year an element; a span (SSA gives one for years summed before 1951, say) isn't a year's
    // earnings, nor is a year after the statement's.
    if (!Number.isInteger(start) || start < 1937 || start > statementYear || end !== start) continue;
    // A year given twice is summed (computePia sums one too); unposted with unposted stays unposted.
    const before = earnings.get(start);
    const add = (a: number | null | undefined, b: number | null) => (a === null || a === undefined ? b : b === null ? a : a + b);
    earnings.set(start, {
      year: start,
      fica_cents: add(before?.fica_cents, dollarsCents(child(node, 'FicaEarnings'))),
      medicare_cents: add(before?.medicare_cents, dollarsCents(child(node, 'MedicareEarnings'))),
    });
  }
  if (!estimates && !record) throw statementInvalid('it has neither estimates nor an earnings record');

  return {
    statement_date: statementDate,
    birth_date: birthDate,
    by_age: byAge,
    early: estimateOf(child(estimates, 'EarlyRetirementEstimate')),
    full: fullOf(estimateOf(child(estimates, 'FullRetirementEstimate'))),
    delayed: estimateOf(child(estimates, 'DelayedRetirementEstimate')),
    disability_cents: dollarsCents(child(estimates, 'DisabilityEstimate')),
    death_benefit_cents: dollarsCents(child(estimates, 'OneTimeDeathBenefit')),
    survivors: {
      child_cents: dollarsCents(child(estimates, 'SurvivorsEstimateChild')),
      family_cents: dollarsCents(child(estimates, 'SurvivorsEstimateFamily')),
      retired_spouse_cents: dollarsCents(child(estimates, 'SurvivorsEstimateRetired')),
      spouse_with_child_cents: dollarsCents(child(estimates, 'SurvivorsEstimateSpouseChild')),
    },
    earnings: [...earnings.values()].sort((a, b) => a.year - b.year),
  };
}
