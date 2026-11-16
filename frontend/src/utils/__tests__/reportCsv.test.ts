import { describe, it, expect } from 'vitest';
import { csvAmount, csvOf, everyPage, fileNamePart } from '../reportCsv';

describe('csvAmount', () => {
  it('writes plain, pre-signed decimals from whole cents', () => {
    expect(csvAmount(-1234.5)).toBe('-1234.50');
    expect(csvAmount(0.1 + 0.2)).toBe('0.30');
    expect(csvAmount(-0)).toBe('0.00');
    expect(csvAmount(-0.004)).toBe('0.00');
    expect(csvAmount(99999999.99)).toBe('99999999.99');
    expect(csvAmount(null)).toBe('');
    expect(csvAmount(undefined)).toBe('');
  });
});

describe('csvOf', () => {
  it('writes the columns by name and escapes each cell as the server exports do', () => {
    const csv = csvOf(
      [
        { name: 'name', value: (row: { name: string; net: number }) => row.name },
        { name: 'net', value: (row: { name: string; net: number }) => csvAmount(row.net) },
      ],
      [
        { name: '=HYPERLINK("http://x")', net: -12.5 },
        { name: 'Comma, Inc', net: 3 },
        { name: '+1 line\nbreak', net: 0 },
        { name: '-plain', net: -0.01 },
      ],
    );
    expect(csv).toBe(['name,net', `"'=HYPERLINK(""http://x"")",-12.50`, '"Comma, Inc",3.00', `"'+1 line\nbreak",0.00`, "'-plain,-0.01"].join('\n'));
  });
});

describe('everyPage', () => {
  it('asks page after page until it has every row', async () => {
    const rows = Array.from({ length: 5 }, (_, at) => at);
    const asked: number[] = [];
    const got = await everyPage(async (page, limit) => {
      asked.push(page);
      return { rows: rows.slice((page - 1) * limit, page * limit), total: rows.length };
    }, 2);
    expect(got).toEqual(rows);
    expect(asked).toEqual([1, 2, 3]);
  });

  it('stops at a short page even when the total said more', async () => {
    const got = await everyPage(async (page) => ({ rows: page === 1 ? [1, 2] : [3], total: 10 }), 2);
    expect(got).toEqual([1, 2, 3]);
  });
});

describe('fileNamePart', () => {
  it('makes a name safe for a file name', () => {
    expect(fileNamePart('Work A / Travel')).toBe('work-a-travel');
    expect(fileNamePart('***')).toBe('report');
  });
});
