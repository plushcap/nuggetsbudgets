import { describe, it, expect } from 'vitest';
import {
  ACTIVITY_GROUPS,
  ACTIVITY_KINDS,
  ACTIVITY_KIND_INFO,
  activityGroupOf,
  activityImportSchema,
  activityName,
  activitySignUnusual,
  activityWordingKey,
  parseFidelityActivity,
  suggestActivity,
  type ActivityCandidate,
  type ActivityKind,
} from '@nuggets/shared';

const suggest = (text: string, cents = -100, rest: Partial<ActivityCandidate> = {}) => suggestActivity({ text, cents, type: cents < 0 ? 'expense' : 'income', dividend: null, pairedWithInvestment: null, ...rest });

describe('suggestActivity', () => {
  it.each<[string, number, ActivityKind | null]>([
    ['Advisory Fee', -100, 'advisory_fee'],
    ['Fee', -100, 'fee'],
    ['RTT SEC FEES', -100, 'regulatory_fee'],
    ['Recordkeeping fee', -100, 'plan_fee'],
    ['JOURNALED RSU (Federal)', -100, 'tax_withheld'],
    ['contribution', 100, 'contribution'],
    ['ROTH IN-PLAN CONVERSION', 100, 'roth_conversion'],
    ['ROLLOVER IN', 100, 'rollover'],
    ['YOU SOLD MADE-UP WORKS', 100, 'sale'],
    ['BUY MADF', -100, 'purchase'],
    ['Dividend Received', 100, null], // findDividends alone says what is a dividend
    ['Dividend Received', -100, null],
    ['DIVIDEND REINVESTMENT', -100, 'dividend_reinvestment'],
    ['DIVIDEND REINVESTMENT', 100, null],
    ['INTEREST EARNED', 100, 'interest'],
    // Words in a fund's name aren't what happened.
    ['MADE-UP EXCHANGE-TRADED FUND', 100, null],
    ['MADE-UP INTEREST RATE HEDGE FUND', 100, null],
    ['MADE-UP BROAD MARKET ETF', 100, null],
  ])('reads %s (%i cents) as %s', (text, cents, kind) => {
    expect(suggest(text, cents)).toBe(kind);
  });

  it('goes by the transaction’s type, its other side and its dividend before its words', () => {
    expect(suggest('Fee', 5, { type: 'starting balance' })).toBe('opening_balance');
    expect(suggest('Fee', 5, { type: 'balance adjustment' })).toBe('balance_adjustment');
    expect(suggest('whatever', 5, { pairedWithInvestment: false })).toBe('contribution');
    expect(suggest('whatever', -5, { pairedWithInvestment: false })).toBe('withdrawal');
    expect(suggest('whatever', -5, { pairedWithInvestment: true })).toBe('transfer');
    expect(suggest('MADE-UP FUND', 5, { dividend: 'dividend' })).toBe('dividend');
    expect(suggest('MADE-UP FUND', -5, { dividend: 'reinvestment' })).toBe('dividend_reinvestment');
  });
});

describe('activity kinds', () => {
  it('each belong to one group, and every group has some', () => {
    expect(new Set(ACTIVITY_KINDS.map(activityGroupOf))).toEqual(new Set(ACTIVITY_GROUPS));
    expect(new Set(ACTIVITY_KINDS.map((kind) => ACTIVITY_KIND_INFO[kind].label)).size).toBe(ACTIVITY_KINDS.length);
  });

  it('call a contribution from the employer an employer match, unless the household named it', () => {
    expect(activityName('contribution', null, ['employer_match', 'roth_employer_match'])).toBe('Employer match');
    expect(activityName('contribution', null, ['employer_match', 'roth'])).toBe('Contribution');
    expect(activityName('contribution', null, [null])).toBe('Contribution');
    expect(activityName('contribution', 'Savings', ['employer_match'])).toBe('Savings');
  });

  it('go one way, or either', () => {
    expect(activitySignUnusual('contribution', -1)).toBe(true);
    expect(activitySignUnusual('contribution', 1)).toBe(false);
    expect(activitySignUnusual('exchange', -1)).toBe(false);
    expect(activitySignUnusual('fee', 0)).toBe(false);
    expect(activitySignUnusual(null, -1)).toBe(false);
  });

  it('are remembered by the wording without its numbers', () => {
    expect(activityWordingKey('Buy 1.52 VTI @ $210.10')).toBe('BUY VTI');
    expect(activityWordingKey('No. 12-34')).toBe('NO');
    expect(activityWordingKey('123 45')).toBe('');
  });
});

describe('parseFidelityActivity', () => {
  const header = 'Date,Plan Name,Transaction Type,Transaction Description,Investment,Source,Shares/Units,Amount';
  const parse = (...lines: string[]) => parseFidelityActivity(['\uFEFF' + header, ...lines].join('\r\n'));

  it('reads each type and source, with the money signed', () => {
    const { rows, problems, plans } = parse(
      '6/5/2026,MADE-UP PLAN,CONTRIBUTION,CONTRIBUTION,"MADE-UP TARGET, 2050",COMPANY MATCH,"1,000.500","$1,234.50"',
      '6/5/2026,MADE-UP PLAN,Exchange Out,Exchange Out,MADE-UP TARGET,PRE-TAX,-3.1,(31.00)',
      '6/6/2026,MADE-UP PLAN,Fees,RTT SEC FEES,MADE-UP TARGET,PRE-TAX,-.01,-0.10',
      '6/6/2026,MADE-UP PLAN,Realized Gain/Loss,Realized Gain/Loss,MADE-UP TARGET,PRE-TAX,0,12.00',
      '6/6/2026,MADE-UP PLAN,Balance Forward,Balance Forward,MADE-UP TARGET,ROLLOVER,5,50'
    );
    expect(problems).toEqual([]);
    expect(plans).toEqual(['MADE-UP PLAN']);
    expect(rows[0]).toEqual({ date: '2026-06-05', kind: 'contribution', source: 'employer_match', investment: 'MADE-UP TARGET, 2050', shares: '1000.5', amount: '1234.5', description: 'CONTRIBUTION · COMPANY MATCH · MADE-UP TARGET, 2050' });
    expect(rows.slice(1).map((row) => [row.kind, row.source, row.amount, row.shares])).toEqual([
      ['exchange', 'pre_tax', '-31', '-3.1'],
      ['regulatory_fee', 'pre_tax', '-0.1', '-.01'],
      ['realized_gain', 'pre_tax', '12', null],
      ['opening_balance', 'rollover', '50', '5'],
    ]);
    // Zeros after the cents are no more places; what a column can't hold is a line to look at.
    expect(parse('6/5/2026,MADE-UP PLAN,CONTRIBUTION,,FUND,ROTH,1,5.230').rows[0]?.amount).toBe('5.23');
    expect(parse('6/5/2026,MADE-UP PLAN,CONTRIBUTION,,FUND,ROTH,1,12345678901.00').problems).toHaveLength(1);
    // What it reads is what the import takes.
    expect(activityImportSchema.safeParse({ account_uuid: '01a00000-0000-7000-8000-000000000000', rows }).success).toBe(true);
  });

  it('knows a conversion by its Roth side, and a split by its shares for no money', () => {
    const { rows } = parse(
      '7/1/2026,P,Transfer,Transfer,FUND,AFTER-TAX,-1,-10',
      '7/1/2026,P,Transfer,Transfer,FUND,ROTH IN-PLAN CONVERSION,1,10',
      '7/2/2026,P,Transfer,Transfer,FUND,PRE-TAX,1,10',
      '7/3/2026,P,Dividend,Dividend,STOCK,PRE-TAX,19,0.00',
      '7/3/2026,P,Dividend,Dividend,STOCK,PRE-TAX,0.1,2.00'
    );
    expect(rows.map((row) => row.kind)).toEqual(['roth_conversion', 'roth_conversion', 'transfer', 'stock_split', 'dividend']);
  });

  it('names the line it can’t read, and passes over the notes at the end', () => {
    const { rows, problems } = parse('7/1/2026,P,Loan,Loan,FUND,PRE-TAX,1,10', '13/13/2026,P,Fees,Fees,FUND,PRE-TAX,1,10', '7/1/2026,P,Fees,Fees,FUND,PETTY CASH,1,10', '7/1/2026,P,Fees,Fees,FUND,PRE-TAX,1,ten', '', '"Data as of 7/1/2026, for reference"');
    expect(rows).toEqual([]);
    expect(problems.map((problem) => problem.line)).toEqual([2, 3, 4, 5]);
    expect(problems[0]!.message).toBe('Line 2 is left out: Nuggets doesn’t know the type “Loan”.');
    expect(parseFidelityActivity('a,b\n1,2').problems).toEqual([{ line: 1, message: expect.stringContaining('isn’t a Fidelity transaction history') }]);
    expect(parseFidelityActivity('').rows).toEqual([]);
  });

  const good = '6/5/2026,MADE-UP PLAN,Contribution,Contribution,MADE-UP TARGET,ROTH,1,10';
  it.each([
    ['a type and a date it doesn’t know', '2026-06-05,MADE-UP PLAN,LOAN REPAYMENT,x,MADE-UP TARGET,ROTH,1,250', 'date isn’t'],
    ['no amount', '6/5/2026,MADE-UP PLAN,Contribution,x,MADE-UP TARGET,ROTH,1,', 'no amount'],
    ['a comma for the decimals', '6/5/2026,MADE-UP PLAN,Contribution,x,MADE-UP TARGET,ROTH,1,"12,34"', 'amount isn’t'],
    ['shares with one', '6/5/2026,MADE-UP PLAN,Contribution,x,MADE-UP TARGET,ROTH,"1,5",12', 'shares aren’t'],
    ['a thousands comma without quotes', '6/5/2026,MADE-UP PLAN,Contribution,x,MADE-UP TARGET,ROTH,1,1,234.50', 'more values'],
    ['a quote over two lines', '6/5/2026,MADE-UP PLAN,Contribution,"x\ny",MADE-UP TARGET,ROTH,1,12', 'Lines 3 to 4 are left out'],
    ['a name too long to keep', `6/5/2026,MADE-UP PLAN,Contribution,x,${'A'.repeat(201)},ROTH,1,12`, 'longer than 200'],
  ])('leaves out a line with %s, and says so', (_, line, why) => {
    const { rows, problems } = parse(good, line);
    expect(rows).toHaveLength(1);
    expect(problems).toEqual([{ line: 3, message: expect.stringContaining(why) }]);
  });

  it('refuses a file it would misread', () => {
    expect(parse(good, '6/5/2026,"MADE-UP PLAN,Contribution,x,MADE-UP TARGET,ROTH,1,12', good)).toMatchObject({ rows: [], problems: [{ line: 3, message: expect.stringContaining('never closed') }] });
    expect(parse(good, good.replace('6/5', '13/6'))).toMatchObject({ rows: [], problems: [{ line: 3, message: expect.stringContaining('day before its month') }] });
    expect(parseFidelityActivity(`${header},More\r${good},x\r${good},x`).rows).toHaveLength(2);
    expect(parseFidelityActivity(`${header},\n${good.slice(0, -2)}1,234.50`)).toMatchObject({ rows: [], problems: [{ line: 2 }] });
  });
});
