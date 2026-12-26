import { describe, expect, it } from 'vitest';
import { findDividends, fundNameKey, namesPayer, securityNamed, type DividendCandidate, type DividendSecurity } from '@nuggets/shared';

const STOCKS: DividendSecurity = { id: 1, ticker: 'AAAX', name: 'Vanguard Total Stock Market ETF', isFund: true };
const LARGE: DividendSecurity = { id: 2, ticker: 'BBBX', name: 'Schwab Fundamental U.S. Large Company ETF', isFund: true };
const TIPS: DividendSecurity = { id: 3, ticker: 'CCCX', name: 'Schwab U.S. TIPS ETF', isFund: true };
const COMPANY: DividendSecurity = { id: 4, ticker: 'ACME', name: 'Acme.com, Inc.', isFund: false };
const HELD = [STOCKS, LARGE, TIPS, COMPANY];

let nextId = 1;
const row = (date: string, cents: number, text: string, choice: boolean | null = null): DividendCandidate => ({ id: nextId++, date, cents, text, choice });

describe('securityNamed', () => {
  it.each([
    ['VANGUARD TOTAL STOCK MARKET ETF', 1],
    ['VANGUARD TOTAL STOCK MARKET INDEX FUND ETF SHARES', 1],
    ['VANGUARD TOTAL STK MKT ETF', 1],
    ['SCHWAB FUNDMNTL US LARGECOM ETF', 2],
    ['SCHWAB US TIPS ETF', 3],
    ['cccx', 3],
    ['ACME.COM INC', 4],
  ])('reads %s', (text, id) => {
    expect(securityNamed(text, HELD)).toBe(id);
  });

  it.each(['', 'ETF', 'VANGUARD ETF', 'VANGUARD MORNINGSTAR TOTAL STOCK MARKET ETF', 'FIDELITY TOTAL STOCK MARKET ETF', 'Transfer'])('settles nothing for "%s"', (text) => {
    expect(securityNamed(text, HELD)).toBeNull();
  });

  it('settles nothing when two funds fit, but takes an exact name before a shortened one', () => {
    const bonds = { id: 8, ticker: 'B1', name: 'Vanguard Total Bond ETF', isFund: true };
    const bondMarket = { id: 9, ticker: 'B2', name: 'Vanguard Total Bond Market ETF', isFund: true };
    expect(securityNamed('VANGUARD TOTAL BND ETF', [bonds, bondMarket])).toBeNull();
    expect(securityNamed('VANGUARD TOTAL BOND ETF', [bonds, bondMarket])).toBe(8);
  });
});

describe('findDividends', () => {
  it('pairs a dividend with the same amount out, the same day, under the same name', () => {
    const paid = row('2026-03-02', 5000, 'VANGUARD TOTAL STOCK MARKET ETF');
    const bought = row('2026-03-02', -5000, 'VANGUARD TOTAL STOCK MARKET ETF');
    // Alone it may be a purchase the bank took back.
    expect(findDividends([bought, paid], HELD)).toEqual({ dividends: [], possible: [{ transactionId: paid.id, securityId: 1 }], otherPurchases: [] });
    const settled = [{ transactionId: paid.id, reason: 'purchase', purchaseId: bought.id, securityId: 1 }];
    // Another payment of the fund's, or of the account's, is what it is compared with.
    for (const name of ['VANGUARD TOTAL STOCK MARKET ETF', 'CASH DIVIDEND CCCX']) {
      const other = [row('2026-06-02', 5200, name), row('2026-06-02', -5200, 'VANGUARD TOTAL STOCK MARKET ETF')];
      const found = findDividends([bought, paid, ...other], HELD);
      expect(found.dividends).toEqual(expect.arrayContaining(settled));
      expect([found.dividends.length, found.possible]).toEqual([2, []]);
    }
  });

  it('pairs a fund whose name fits none held, and leaves which one open', () => {
    const paid = row('2026-03-02', 5000, 'SOME OTHER TOTAL MARKET ETF');
    const bought = row('2026-03-02', -5000, 'SOME OTHER TOTAL MARKET ETF');
    const other = [row('2026-06-02', 4000, 'SOME OTHER TOTAL MARKET ETF'), row('2026-06-02', -4000, 'SOME OTHER TOTAL MARKET ETF')];
    expect(findDividends([paid, bought, ...other], HELD).dividends[0]).toEqual({ transactionId: paid.id, reason: 'purchase', purchaseId: bought.id, securityId: null });
    expect(findDividends([paid, bought, ...other], HELD, new Map([[fundNameKey(paid.text), 1]])).dividends[0]?.securityId).toBe(1);
  });

  it('gives each purchase to one dividend', () => {
    const rows = [row('2026-03-02', 5000, 'SCHWAB US TIPS ETF'), row('2026-03-02', 5000, 'SCHWAB US TIPS ETF'), row('2026-03-02', -5000, 'SCHWAB US TIPS ETF')];
    const { dividends } = findDividends(rows, HELD);
    expect(dividends.map((dividend) => [dividend.reason, dividend.purchaseId])).toEqual([['purchase', rows[2]!.id], ['fund', null]]);
  });

  it('asks about a purchase taken back the same day, far above what the fund pays', () => {
    const name = 'VANGUARD TOTAL STOCK MARKET ETF';
    const [paid, yearEnd, cancelled] = [row('2026-03-02', 5000, name), row('2026-12-20', 20_000, name), row('2026-06-02', 500_000, name)];
    const rows = [paid, yearEnd, cancelled].flatMap((one) => [one, row(one.date, -one.cents, name)]);
    const found = findDividends(rows, HELD);
    expect(found.dividends.map((dividend) => dividend.transactionId)).toEqual([paid.id, yearEnd.id]);
    expect(found.possible).toEqual([{ transactionId: cancelled.id, securityId: 1 }]);
    expect(findDividends(rows.map((one) => (one === cancelled ? { ...one, choice: true } : one)), HELD).dividends).toHaveLength(3);
  });

  it('drops a dividend the bank took back, and never pairs it as a purchase', () => {
    const text = 'DIVIDEND RECEIVED AAAX';
    const [first, second, back] = [row('2026-03-02', 5000, text), row('2026-06-02', 5000, text), row('2026-06-04', -5000, text)];
    const kept = [{ transactionId: first.id, reason: 'text', purchaseId: null, securityId: 1 }];
    // With no word for it, a later purchase may be called a dividend too: asked about.
    expect(findDividends([first, second, back], HELD)).toEqual({ dividends: kept, possible: [{ transactionId: second.id, securityId: 1 }], otherPurchases: [] });
    expect(findDividends([first, second, { ...back, text: `${text} REVERSED` }], HELD)).toEqual({ dividends: kept, possible: [], otherPurchases: [] });
    const reinvested = [row('2026-03-02', 5000, 'REINVESTED DIVIDEND AAAX'), row('2026-03-02', -5000, 'REINVESTED DIVIDEND AAAX')];
    expect(findDividends(reinvested, HELD).dividends).toMatchObject([{ purchaseId: reinvested[1]!.id }]);
  });

  it('knows a dividend taken back in other words, and asks about one paid and bought back alike', () => {
    const paid = row('2026-03-02', 5000, 'DIVIDEND RECEIVED AAAX');
    for (const text of ['DIVIDEND REVERSAL AAAX', 'DIVIDEND REVERSAL']) expect(findDividends([row('2026-03-02', -5000, text), paid], HELD)).toEqual({ dividends: [], possible: [], otherPurchases: [] });
    // The payment, or what takes it back, may only name the fund.
    const plain = row('2026-02-02', 4000, 'VANGUARD TOTAL STOCK MARKET ETF');
    expect(findDividends([plain, row('2026-02-04', -4000, 'DIVIDEND REVERSAL AAAX')], HELD)).toEqual({ dividends: [], possible: [], otherPurchases: [] });
    expect(findDividends([paid, row('2026-03-04', -5000, 'REVERSAL AAAX')], HELD)).toEqual({ dividends: [], possible: [], otherPurchases: [] });
    // Taking back a reinvestment pays no second dividend.
    const cancel = row('2026-03-03', 5000, 'CANCEL DIVIDEND REINVESTMENT AAAX');
    expect(findDividends([paid, row('2026-03-02', -5000, 'DIVIDEND REINVESTMENT AAAX'), cancel], HELD)).toMatchObject({ dividends: [{ transactionId: paid.id }], possible: [{ transactionId: cancel.id }] });
    // Another fund's, or another amount, takes nothing back.
    for (const back of [row('2026-03-05', -5000, 'DIVIDEND REVERSAL CCCX'), row('2026-03-05', -4000, 'DIVIDEND REVERSAL AAAX')]) expect(findDividends([paid, back], HELD).dividends).toHaveLength(1);
    // A person's answer stands, and the reversal takes back that payment, not an earlier one.
    const earlier = row('2026-01-02', 5000, 'DIVIDEND RECEIVED AAAX');
    const refused = { ...paid, choice: false };
    expect(findDividends([earlier, refused, row('2026-03-03', -5000, 'DIVIDEND REVERSAL AAAX')], HELD).dividends.map((one) => one.transactionId)).toEqual([earlier.id]);
    const alike = [row('2026-05-02', 5000, 'DIVIDEND AAAX'), row('2026-05-02', -5000, 'DIVIDEND AAAX')];
    expect(findDividends(alike, HELD)).toEqual({ dividends: [], possible: [{ transactionId: alike[0]!.id, securityId: 1 }], otherPurchases: [] });
    expect(findDividends([{ ...alike[0]!, choice: true }, alike[1]!], HELD).dividends).toMatchObject([{ purchaseId: alike[1]!.id }]);
    const short = [row('2026-05-02', 5000, 'DIVIDEND REINV AAAX'), row('2026-05-02', -5000, 'DIVIDEND REINV AAAX')];
    expect(findDividends(short, HELD).dividends).toMatchObject([{ purchaseId: short[1]!.id }]);
  });

  it('asks where the word dividend may be in a fund’s name, or beside another reason', () => {
    for (const text of ['VANGUARD HIGH DIVIDEND YIELD', 'SCHWAB US DIVIDEND EQUITY', 'DIVIDEND PAYMENT TRANSFER FROM CHECKING']) {
      const sale = row('2026-03-02', 2_500_000, text);
      expect(findDividends([sale], HELD)).toEqual({ dividends: [], possible: [{ transactionId: sale.id, securityId: null }], otherPurchases: [] });
    }
    const highYield = { id: 10, ticker: 'FFFX', name: 'Vanguard High-Yield Corporate Fund', isFund: true };
    expect(findDividends([row('2026-03-02', 2_500_000, 'VANGUARD HIGH DIVIDEND YIELD ETF')], [highYield]).dividends).toEqual([]);
    const growth = { id: 9, ticker: 'EEEX', name: 'Dividend Growth Fund', isFund: true };
    expect(findDividends([row('2026-03-02', 2_500_000, 'DIVIDEND GROWTH FUND SOLD')], [growth]).dividends).toEqual([]);
    // A company's stock that has paid one isn't assumed to pay another when only its name is there.
    const stock = [row('2026-03-02', 5000, 'ACME.COM INC DIVIDEND'), row('2026-06-02', 15_000, 'ACME.COM INC')];
    expect(findDividends(stock, HELD)).toMatchObject({ dividends: [{ reason: 'text' }], possible: [{ transactionId: stock[1]!.id }] });
  });

  it('settles a fund’s other pairs from one yes, where both rows say dividend', () => {
    const pair = (date: string, cents: number) => [row(date, cents, 'DIVIDEND AAAX'), row(date, -cents, 'DIVIDEND AAAX')];
    const [first, second, large] = [pair('2026-03-02', 5000), pair('2026-06-02', 6000), pair('2026-09-02', 500_000)];
    const rows = [{ ...first[0]!, choice: true }, first[1]!, ...second, ...large];
    expect(findDividends(rows, HELD)).toMatchObject({
      dividends: [{ transactionId: first[0]!.id, purchaseId: first[1]!.id }, { transactionId: second[0]!.id, reason: 'fund', purchaseId: second[1]!.id }],
      possible: [{ transactionId: large[0]!.id }],
    });
  });

  it('asks about one whose purchase, called a dividend, came the next day, and settles the later ones', () => {
    const rows = [row('2026-03-02', 5000, 'DIVIDEND AAAX'), row('2026-03-03', -5000, 'DIVIDEND AAAX'), row('2026-06-02', 5200, 'DIVIDEND AAAX'), row('2026-06-03', -5200, 'DIVIDEND AAAX')];
    const paid = [rows[0]!.id, rows[2]!.id];
    expect(findDividends(rows, HELD)).toEqual({ dividends: [], possible: paid.map((transactionId) => ({ transactionId, securityId: 1 })), otherPurchases: [] });
    const found = findDividends([{ ...rows[0]!, choice: true }, ...rows.slice(1)], HELD);
    expect([found.dividends.map((one) => one.transactionId), found.possible]).toEqual([paid, []]);
  });

  it('asks about a long-term gain or returned capital: neither is an ordinary dividend', () => {
    const known = row('2026-01-02', 5000, 'DIVIDEND RECEIVED AAAX');
    for (const text of ['SOME OTHER FUND LONG-TERM CAPITAL GAIN', 'VANGUARD TOTAL STOCK MARKET ETF LT CAP GAIN', 'CAPITAL GAIN DISTRIBUTION AAAX', 'RETURN OF CAPITAL AAAX', 'DIVIDEND RECEIVED LONG TERM CAPITAL GAINS']) {
      const paid = [row('2026-12-20', 5000, text), row('2026-12-20', -5000, text)];
      const found = findDividends([known, ...paid], HELD);
      expect([text, found.dividends.map((one) => one.transactionId), found.possible.map((one) => one.transactionId)]).toEqual([text, [known.id], [paid[0]!.id]]);
    }
    // A fund's short-term gains are ordinary dividends (box 1a).
    const short = [row('2026-12-20', 5000, 'SOME OTHER FUND SHORT-TERM CAPITAL GAIN'), row('2026-12-20', -5000, 'SOME OTHER FUND SHORT-TERM CAPITAL GAIN')];
    expect(findDividends([known, ...short], HELD).dividends).toHaveLength(2);
  });

  it('takes a payment back by a later row that says so, though its purchase is called a dividend too', () => {
    const [known, bought] = [row('2026-03-02', 5000, 'DIVIDEND AAAX', true), row('2026-03-02', -5000, 'DIVIDEND AAAX')];
    const [wrong, alsoBought] = [row('2026-06-02', 5200, 'DIVIDEND AAAX'), row('2026-06-02', -5200, 'DIVIDEND AAAX')];
    const back = row('2026-06-04', -5200, 'DIVIDEND AAAX REVERSED');
    const found = findDividends([known, bought, wrong, alsoBought, back], HELD);
    expect([found.dividends.map((one) => one.transactionId), found.possible]).toEqual([[known.id], []]);
    // Sent on the same day, before or after the purchase.
    for (const day of [[{ ...back, date: '2026-06-02' }, wrong, alsoBought], [wrong, { ...back, date: '2026-06-02', id: wrong.id + 0.5 }, alsoBought]]) {
      expect(findDividends([known, bought, ...day], HELD)).toMatchObject({ dividends: [{ transactionId: known.id }], possible: [] });
    }
  });

  it('takes a yes about text that names no fund for that payment only', () => {
    const pair = (date: string, cents: number) => [row(date, cents, 'DIVIDEND RECEIVED'), row(date, -cents, 'DIVIDEND RECEIVED')];
    const [first, second] = [pair('2026-03-02', 5000), pair('2026-06-02', 5000)];
    const found = findDividends([{ ...first[0]!, choice: true }, first[1]!, ...second], HELD);
    expect([found.dividends.map((one) => one.transactionId), found.possible]).toEqual([[first[0]!.id], [{ transactionId: second[0]!.id, securityId: null }]]);
  });

  it('reads a gain’s term beside the word, not in the fund’s name', () => {
    const known = row('2026-01-02', 5000, 'DIVIDEND RECEIVED AAAX');
    const settles = (text: string) => findDividends([known, row('2026-12-20', 5000, text), row('2026-12-20', -5000, text)], HELD).dividends.length === 2;
    const ordinary = ['SHORT-TERM BOND ETF SHORT-TERM CAPITAL GAIN', 'LONG-TERM BOND ETF ST CAP GAIN', 'OTHER FUND CAPITAL GAINS (SHORT TERM)', 'OTHER FUND CAP GAIN DISTRIBUTION - ST'];
    const not = ['SHORT-TERM BOND ETF CAPITAL GAIN DISTRIBUTION', 'CAPITAL GAIN SHORT-TERM BOND ETF', 'SHORT-TERM BOND ETF LONG-TERM CAPITAL GAIN', 'OTHER FUND LT GAIN', 'OTHER FUND CAPITAL GAIN DISTRIBUTION LT', 'OTHER FUND LONG-TERM AND SHORT-TERM CAPITAL GAINS'];
    expect(ordinary.filter((text) => !settles(text))).toEqual([]);
    expect(not.filter(settles)).toEqual([]);
  });

  it('names the purchase a long-term gain was reinvested in, asked about or answered no', () => {
    const text = 'OTHER FUND LONG-TERM CAPITAL GAIN';
    const [paid, bought] = [row('2026-12-20', 5000, text), row('2026-12-20', -5000, text)];
    expect(findDividends([paid, bought], HELD)).toEqual({ dividends: [], possible: [{ transactionId: paid.id, securityId: null }], otherPurchases: [bought.id] });
    expect(findDividends([{ ...paid, choice: false }, bought], HELD)).toEqual({ dividends: [], possible: [], otherPurchases: [bought.id] });
    // Called a dividend it is that dividend's own purchase.
    expect(findDividends([{ ...paid, choice: true }, bought], HELD)).toMatchObject({ dividends: [{ purchaseId: bought.id }], otherPurchases: [] });
  });

  it('settles the same name’s payments from one yes, with no fund known', () => {
    const rows = [row('2026-03-02', 900, 'ODD WORDS ETF', true), row('2026-06-02', 800, 'ODD WORDS ETF')];
    expect(findDividends(rows, HELD).dividends).toHaveLength(2);
  });

  it('knows text that names no one fund', () => {
    for (const text of ['Dividend Received', 'QUALIFIED DIVIDEND 03/02', 'Dividend Allocation', '']) expect(namesPayer(text)).toBe(false);
    for (const text of ['DIVIDEND RECEIVED AAAX', 'SCHWAB US TIPS ETF']) expect(namesPayer(text)).toBe(true);
  });

  it('takes the word dividend, with no fund named', () => {
    const paid = row('2026-03-02', 1234, 'Dividend Allocation');
    expect(findDividends([paid], []).dividends).toEqual([{ transactionId: paid.id, reason: 'text', purchaseId: null, securityId: null }]);
  });

  it('asks about a fund with no purchase and no dividend yet, then follows the answer', () => {
    const first = row('2026-01-05', 800, 'SCHWAB US TIPS ETF');
    const later = row('2026-02-05', 1700, 'SCHWAB US TIPS ETF');
    expect(findDividends([first, later], HELD)).toEqual({ dividends: [], possible: [{ transactionId: first.id, securityId: 3 }, { transactionId: later.id, securityId: 3 }], otherPurchases: [] });
    // An answer about either one settles both.
    for (const answered of [first, later]) {
      const rows = [first, later].map((one) => (one === answered ? { ...one, choice: true } : one));
      expect(findDividends(rows, HELD).dividends.map((dividend) => dividend.reason).sort()).toEqual(['fund', 'person']);
    }
  });

  it('asks about an amount out of line with what the fund has paid: it may be a sale', () => {
    const paid = row('2026-01-05', 800, 'SCHWAB US TIPS ETF', true);
    const inLine = row('2026-02-05', 2400, 'SCHWAB US TIPS ETF');
    const sale = row('2026-03-05', 2401, 'SCHWAB US TIPS ETF');
    const found = findDividends([paid, inLine, sale], HELD);
    expect(found.dividends.map((dividend) => dividend.transactionId)).toEqual([paid.id, inLine.id]);
    expect(found.possible).toEqual([{ transactionId: sale.id, securityId: 3 }]);
  });

  it("leaves alone a company's stock, a transfer in and out, interest, a sale and money out", () => {
    const rows = [
      row('2026-03-02', 5322610, 'ACME.COM INC'),
      row('2026-03-02', 10000, 'Transfer'),
      row('2026-03-02', -10000, 'Transfer'),
      row('2026-03-02', 78, 'INTEREST EARNED CASH FUND'),
      row('2026-03-02', -78, 'INTEREST EARNED CASH FUND'),
      row('2026-03-02', 9000, 'YOU SOLD VANGUARD TOTAL STOCK MARKET ETF'),
      row('2026-03-02', -9000, 'VANGUARD TOTAL STOCK MARKET ETF'),
      row('2026-03-02', 0, 'VANGUARD TOTAL STOCK MARKET ETF'),
    ];
    expect(findDividends(rows, HELD)).toEqual({ dividends: [], possible: [], otherPurchases: [] });
  });

  it("follows a person's answer before anything else", () => {
    const no = row('2026-03-02', 5000, 'Dividend', false);
    const yes = row('2026-03-02', 5000, 'ACME.COM INC', true);
    expect(findDividends([no, yes], HELD)).toEqual({ dividends: [{ transactionId: yes.id, reason: 'person', purchaseId: null, securityId: 4 }], possible: [], otherPurchases: [] });
  });

  it('tells a fund with "dividend" in its name from a payment called one', () => {
    const equity = { id: 7, ticker: 'DDDX', name: 'Made-up US Dividend Equity ETF', isFund: true };
    // A sale of the fund names it as its dividend does: only a purchase, or a person, settles it.
    const [sale, paid, bought] = [row('2026-01-05', 500_000, 'MADE-UP US DIVIDEND EQUITY ETF'), row('2026-03-20', 4000, 'MADE-UP US DIVIDEND EQUITY ETF'), row('2026-03-20', -4000, 'MADE-UP US DIVIDEND EQUITY ETF')];
    const known = row('2026-06-20', 1000, 'Dividend received', true);
    expect(findDividends([sale, paid, bought, known], [equity])).toEqual({
      dividends: [
        { transactionId: known.id, reason: 'person', purchaseId: null, securityId: null },
        { transactionId: paid.id, reason: 'purchase', purchaseId: bought.id, securityId: 7 },
      ],
      possible: [{ transactionId: sale.id, securityId: 7 }],
      otherPurchases: [],
    });
    // The same of one not held any more.
    expect(findDividends([sale], []).dividends).toEqual([]);
    const called = ['QUALIFIED DIVIDEND MADE-UP US DIVIDEND EQUITY ETF', 'Dividend Received', 'Cash dividend: DDDX'].map((text) => row('2026-06-20', 100, text));
    expect(findDividends([row('2026-01-05', 2_500_000, 'YOU SOLD MADE-UP HIGH DIVIDEND YIELD')], [])).toEqual({ dividends: [], possible: [], otherPurchases: [] });
    expect(findDividends(called, [equity]).dividends.map((found) => [found.reason, found.securityId])).toEqual([['text', 7], ['text', null], ['text', 7]]);
  });
});
