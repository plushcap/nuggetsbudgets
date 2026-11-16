import { describe, expect, it } from 'vitest';
import { ruleTextFromMerchantName } from '@nuggets/shared';
import { nameWords, normalisePayee, proposedMethod, resemblingRun } from '../payeeText.js';

// Made-up payees, shaped as banks write them.
describe('normalisePayee', () => {
  it.each([
    ['HOME DEPOT ' + '#' + '4821 SPRINGFIELD IL', 'HOME DEPOT SPRINGFIELD'],
    ['THE HOME DEPOT 0456 DECATUR', 'THE HOME DEPOT DECATUR'],
    ['SQ *BLUE KETTLE CAFE', 'BLUE KETTLE CAFE'],
    ['TST* Sample Grill - Northside', 'SAMPLE GRILL NORTHSIDE'],
    ['PAYPAL *GADGETSHOP', 'GADGETSHOP'],
    ['POS PURCHASE CORNER MARKET 11/02', 'CORNER MARKET'],
    ['CHECKCARD 1102 FRESHWAY FOODS XXXX1234', 'FRESHWAY FOODS'],
    ['AMZN MKTP US*2K3AB1CD0', 'AMZN MKTP'],
    ["LOWE'S " + '#' + "1234", "LOWE'S"],
    ['WAL-MART SUPERCENTER 555-123-4567 TX', 'WAL-MART SUPERCENTER'],
    ['SAMPLEMART.COM/BILL', 'SAMPLEMART COM BILL'],
    ['NY', 'NY'], // a lone word is kept even when it is a state code
    ['1234 5678', ''],
    ['', ''],
  ])('%j → %j', (raw, expected) => {
    expect(normalisePayee(raw)).toBe(expected);
  });
});

describe('ruleTextFromMerchantName', () => {
  it.each([
    ['Home Depot', 'Home Depot'],
    ['The Home Depot', 'Home Depot'],
    ["Lowe's", 'Lowes'],
    ['Sample Widgets, Inc.', 'Sample Widgets'],
    ['Acme Co', 'Acme'],
    ['Acme Holdings LLC', 'Acme Holdings'],
    ['  Blue   Kettle  ', 'Blue Kettle'],
    ['Samplemart.com', 'Samplemart.com'],
    ['AB', null],
    ['The Co', null],
    ['', null],
  ])('%j → %j', (name, expected) => {
    expect(ruleTextFromMerchantName(name)).toBe(expected);
  });

  it('caps the text at the longest rule text', () => {
    expect(ruleTextFromMerchantName('x'.repeat(300))?.length).toBe(200);
  });

  // A legal form counts only after a space or comma, with at most one dot after it.
  it.each([
    ['Acme L.L.C.', 'Acme'],
    ['Acme,Inc', 'Acme'],
    ['Acme Corp Inc', 'Acme'],
    ['Acme Inc..', 'Acme Inc'],
    ['Acme Inc .', 'Acme Inc'],
    ['Acme.inc', 'Acme.inc'],
    ['Acme Incorporated', 'Acme Incorporated'],
    ['Acme Company,', 'Acme Company'], // the comma after it: not a legal form at the end
  ])('legal form: %j → %j', (name, expected) => {
    expect(ruleTextFromMerchantName(name)).toBe(expected);
  });

  // A name is typed text: a long run of spaces and commas takes no longer than a short name.
  it.each([
    ['a' + ', '.repeat(50_000) + 'x'],
    ['Acme' + ','.repeat(100_000) + '.'],
    ['Acme' + ' ,'.repeat(50_000) + 'inc!'],
  ])('reads a long run of spaces and commas at once (%#)', (name) => {
    const started = performance.now();
    ruleTextFromMerchantName(name);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('resemblingRun', () => {
  const homeDepot = nameWords('The Home Depot');

  it('finds the name’s words as the bank wrote them, without numbers or the town', () => {
    expect(resemblingRun('HOME DEPOT ' + '#' + '4821 SPRINGFIELD IL', homeDepot)).toEqual({ text: 'HOME DEPOT', key: 'HOME DEPOT' });
    expect(resemblingRun('THE HOME DEPOT 0456 DECATUR', homeDepot)).toEqual({ text: 'HOME DEPOT', key: 'HOME DEPOT' });
    // The words are cut from the payee as written, so the rule text is in it.
    expect(resemblingRun('home depot 12', homeDepot)).toEqual({ text: 'home depot', key: 'HOME DEPOT' });
  });

  it('takes the name written as one word, and an abbreviation of a name word', () => {
    expect(resemblingRun('HOMEDEPOT.COM 800-555-0100', homeDepot)).toEqual({ text: 'HOMEDEPOT', key: 'HOMEDEPOT' });
    expect(resemblingRun('AMZN MKTP US*2K3AB1CD0', nameWords('Amazon'))).toEqual({ text: 'AMZN', key: 'AMZN' });
  });

  it('compares words without apostrophes or hyphens', () => {
    expect(resemblingRun("LOWE'S " + '#' + "1234 SPRINGFIELD", nameWords('Lowes'))).toEqual({ text: "LOWE'S", key: 'LOWES' });
    expect(resemblingRun('WAL-MART SUPERCENTER ' + '#' + '12', nameWords('Walmart'))).toEqual({ text: 'WAL-MART', key: 'WALMART' });
  });

  it('reads a merchant’s rule texts as more words of its name', () => {
    const withRule = nameWords('Sample Mart', ['SMPL MKT']);
    expect(resemblingRun('SMPL MKT 0042', withRule)).toEqual({ text: 'SMPL MKT', key: 'SMPL MKT' });
  });

  it('leaves a store number out of the text: a word with a digit ends the run', () => {
    expect(resemblingRun('SAMPLE GROCER ' + '#' + '512 FUEL', nameWords('Sample Grocer Fuel'))).toEqual({ text: 'SAMPLE GROCER', key: 'SAMPLE GROCER' });
    expect(resemblingRun('BLUE KETTLE 0042 CAFE', nameWords('Blue Kettle Cafe'))).toEqual({ text: 'BLUE KETTLE', key: 'BLUE KETTLE' });
  });

  it('takes one word alone only when it is the name’s first, or the whole name', () => {
    expect(resemblingRun('IN N OUT BURGER 12', nameWords('In-N-Out Burger'))).toBeNull();
    expect(resemblingRun('SAMPLEMART 12', nameWords('Sample Mart'))).toEqual({ text: 'SAMPLEMART', key: 'SAMPLEMART' });
    expect(resemblingRun('DEPOT SUPPLY', homeDepot)).toBeNull();
  });

  it('reads an abbreviation as consonants only', () => {
    expect(resemblingRun('TARGET 0001 TART', nameWords('Target'))).toEqual({ text: 'TARGET', key: 'TARGET' });
    expect(resemblingRun('TART SHOP', nameWords('Target'))).toBeNull();
    expect(resemblingRun('WLMRT 22', nameWords('Walmart'))).toEqual({ text: 'WLMRT', key: 'WLMRT' });
  });

  it('reads letters of any script', () => {
    expect(resemblingRun('ÖLMÜHLE CAFÉ 12', nameWords('Ölmühle Café'))).toEqual({ text: 'ÖLMÜHLE CAFÉ', key: 'ÖLMÜHLE CAFÉ' });
    expect(normalisePayee('ドトール 123')).toBe('ドトール');
  });

  it('suggests no text longer than a rule may be', () => {
    expect(resemblingRun(Array(60).fill('SAMPLE').join(' '), nameWords('Sample'))).toBeNull();
  });

  it('finds nothing in text that doesn’t resemble the name', () => {
    expect(resemblingRun('CORNER MARKET 11/02', homeDepot)).toBeNull();
    expect(resemblingRun('', homeDepot)).toBeNull();
    // Filler words of a name aren't words of the business.
    expect(resemblingRun('THE CO-OP STORE', homeDepot)).toBeNull();
    // An abbreviation is at least three letters and half the word.
    expect(resemblingRun('HD SUPPLY', homeDepot)).toBeNull();
    expect(resemblingRun('HOT DOG STAND', homeDepot)).toBeNull();
  });
});

describe('proposedMethod', () => {
  it('is exact when every payee is the text, ignoring case', () => {
    expect(proposedMethod('Blue Kettle', ['BLUE KETTLE', 'blue kettle', ' BLUE KETTLE '])).toBe('exact');
  });
  it('is starts-with for a short text every payee starts with', () => {
    expect(proposedMethod('AMZN', ['AMZN MKTP US', 'AMZN DIGITAL'])).toBe('starts_with');
  });
  it('is contains otherwise', () => {
    expect(proposedMethod('AMZN', ['AMZN MKTP US', 'PAYPAL AMZN'])).toBe('contains');
    expect(proposedMethod('HOME DEPOT', ['HOME DEPOT 12', 'HOME DEPOT 13'])).toBe('contains');
    expect(proposedMethod('HOME DEPOT', [])).toBe('contains');
  });
});
