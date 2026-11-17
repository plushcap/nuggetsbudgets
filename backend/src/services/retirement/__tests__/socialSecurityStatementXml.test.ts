import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getDirname } from '../../../utils/esm-compat.js';
import { parseSocialSecurityStatement, StatementParseError } from '../socialSecurityStatementXml.js';

/**
 * The Statement data XML reader: SSA's layout (a made-up statement with its structure), the
 * variants (sections missing, too few credits for estimates, ages with months, unposted years),
 * and what it refuses: not XML, not SSA's, a DTD of any kind (external entities, entity
 * expansion), processing instructions, a document too large or too deep.
 */

const FIXTURE = readFileSync(join(getDirname(import.meta.url), '../../../test/fixtures/ssa-statement-made-up.xml'), 'utf8');

const NS = 'http://ssa.gov/osss/schemas/2.0';
const doc = (inner: string, root = `osss:OnlineSocialSecurityStatementData xmlns:osss="${NS}"`) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<${root}>${inner}</${root.split(' ')[0]}>`;
const created = '<osss:FileCreationDate>2026-03-04T10:00:00.000-05:00</osss:FileCreationDate>';

const refusal = (xml: string): string => {
  try {
    parseSocialSecurityStatement(xml);
  } catch (err) {
    if (err instanceof StatementParseError) return err.reason;
    throw err;
  }
  throw new Error('not refused');
};

describe('parseSocialSecurityStatement', () => {
  it('reads the made-up statement: date, birth date, estimates and earnings', () => {
    const s = parseSocialSecurityStatement(FIXTURE);
    expect(s.statement_date).toBe('2026-06-01');
    expect(s.birth_date).toBe('1975-06-15');
    expect(s.full).toEqual({ age_months: 804, monthly_cents: 218_600 });
    expect(s.early?.age_months).toBe(744);
    expect(s.delayed?.age_months).toBe(840);
    expect(s.by_age.map((e) => e.age_months / 12)).toEqual([62, 63, 64, 65, 66, 67, 68, 69, 70]);
    expect(s.by_age.find((e) => e.age_months === 804)?.monthly_cents).toBe(218_600);
    expect(s.disability_cents).toBe(185_000);
    expect(s.death_benefit_cents).toBe(25_500);
    expect(s.survivors).toEqual({ child_cents: 130_000, family_cents: 340_000, retired_spouse_cents: 175_000, spouse_with_child_cents: 130_000 });
    expect(s.earnings).toHaveLength(29);
    expect(s.earnings[0]).toEqual({ year: 1997, fica_cents: 1_425_000, medicare_cents: 1_425_000 });
  });

  it('keeps nothing of the name', () => {
    expect(JSON.stringify(parseSocialSecurityStatement(FIXTURE))).not.toContain('Morgan');
  });

  it('reads a statement with too few credits for estimates', () => {
    const s = parseSocialSecurityStatement(
      doc(`${created}<osss:UserInformation><osss:DateOfBirth>2004-09-30</osss:DateOfBirth></osss:UserInformation>
        <osss:EstimatedBenefits></osss:EstimatedBenefits>
        <osss:EarningsRecord><osss:Earnings startYear="2024" endYear="2024"><osss:FicaEarnings>3100</osss:FicaEarnings><osss:MedicareEarnings>3100</osss:MedicareEarnings></osss:Earnings></osss:EarningsRecord>`),
    );
    expect(s).toMatchObject({ statement_date: '2026-03-04', birth_date: '2004-09-30', full: null, early: null, by_age: [], disability_cents: null });
    expect(s.earnings).toEqual([{ year: 2024, fica_cents: 310_000, medicare_cents: 310_000 }]);
  });

  it('reads ages with months, unposted years (-1 or missing), and sections left out', () => {
    const s = parseSocialSecurityStatement(
      doc(`${created}
        <osss:EstimatedBenefits>
          <osss:FullRetirementEstimate><osss:RetirementAge><osss:Years>66</osss:Years><osss:Months>8</osss:Months></osss:RetirementAge><osss:Estimate>2,410</osss:Estimate></osss:FullRetirementEstimate>
        </osss:EstimatedBenefits>
        <osss:EarningsRecord>
          <osss:Earnings startYear="2024" endYear="2024"><osss:FicaEarnings>-1</osss:FicaEarnings><osss:MedicareEarnings>-1</osss:MedicareEarnings></osss:Earnings>
          <osss:Earnings startYear="2025" endYear="2025"></osss:Earnings>
          <osss:Earnings startYear="2023" endYear="2023"><osss:FicaEarnings>48210.50</osss:FicaEarnings></osss:Earnings>
          <osss:Earnings startYear="1937" endYear="1950"><osss:FicaEarnings>900</osss:FicaEarnings></osss:Earnings>
        </osss:EarningsRecord>`),
    );
    expect(s.birth_date).toBeNull();
    expect(s.full).toEqual({ age_months: 800, monthly_cents: 241_000 });
    expect(s.earnings).toEqual([
      { year: 2023, fica_cents: 4_821_050, medicare_cents: null },
      { year: 2024, fica_cents: null, medicare_cents: null },
      { year: 2025, fica_cents: null, medicare_cents: null },
    ]);
  });

  it('leaves out a full retirement age no law gives, and years after the statement’s', () => {
    const fra = (years: number) =>
      parseSocialSecurityStatement(
        doc(`${created}<osss:EstimatedBenefits><osss:FullRetirementEstimate><osss:RetirementAge><osss:Years>${years}</osss:Years></osss:RetirementAge><osss:Estimate>2000</osss:Estimate></osss:FullRetirementEstimate></osss:EstimatedBenefits>
          <osss:EarningsRecord><osss:Earnings startYear="2027" endYear="2027"><osss:FicaEarnings>5000</osss:FicaEarnings></osss:Earnings><osss:Earnings startYear="2199" endYear="2199"><osss:FicaEarnings>5000</osss:FicaEarnings></osss:Earnings></osss:EarningsRecord>`),
      );
    expect(fra(55).full).toBeNull();
    expect(fra(75).full).toBeNull();
    expect(fra(67).full?.age_months).toBe(804);
    expect(fra(67).earnings).toEqual([]);
  });

  it('reads a CDATA value, and indentation of any length isn’t a value', () => {
    const s = parseSocialSecurityStatement(
      doc(`${created}<osss:EarningsRecord>${' '.repeat(5000)}<osss:Earnings startYear="2020" endYear="2020"><osss:FicaEarnings><![CDATA[5000]]></osss:FicaEarnings></osss:Earnings>${'\n  '.repeat(2000)}</osss:EarningsRecord>`),
    );
    expect(s.earnings).toEqual([{ year: 2020, fica_cents: 500_000, medicare_cents: null }]);
  });

  it('reads only the statement’s own namespace: an element of another is left out', () => {
    const s = parseSocialSecurityStatement(
      doc(`${created}<osss:EarningsRecord xmlns:x="http://example.com/x">
        <x:Earnings startYear="2020" endYear="2020"><x:FicaEarnings>9000</x:FicaEarnings></x:Earnings>
        <osss:Earnings startYear="2021" endYear="2021"><x:FicaEarnings>9000</x:FicaEarnings><osss:FicaEarnings>4000</osss:FicaEarnings></osss:Earnings>
        <Earnings startYear="2022" endYear="2022"><FicaEarnings>9000</FicaEarnings></Earnings>
      </osss:EarningsRecord>`),
    );
    expect(s.earnings).toEqual([{ year: 2021, fica_cents: 400_000, medicare_cents: null }]);
  });

  it('sums a year given twice, as the computation does', () => {
    const s = parseSocialSecurityStatement(
      doc(`${created}<osss:EarningsRecord>
        <osss:Earnings startYear="2021" endYear="2021"><osss:FicaEarnings>4000</osss:FicaEarnings><osss:MedicareEarnings>4000</osss:MedicareEarnings></osss:Earnings>
        <osss:Earnings startYear="2021" endYear="2021"><osss:FicaEarnings>1500</osss:FicaEarnings></osss:Earnings>
        <osss:Earnings startYear="2022" endYear="2022"><osss:FicaEarnings>-1</osss:FicaEarnings></osss:Earnings>
        <osss:Earnings startYear="2022" endYear="2022"><osss:FicaEarnings>-1</osss:FicaEarnings></osss:Earnings>
      </osss:EarningsRecord>`),
    );
    expect(s.earnings).toEqual([
      { year: 2021, fica_cents: 550_000, medicare_cents: 400_000 },
      { year: 2022, fica_cents: null, medicare_cents: null },
    ]);
  });

  it('reads years and ages as plain whole numbers only', () => {
    const s = parseSocialSecurityStatement(
      doc(`${created}<osss:EstimatedBenefits><osss:FullRetirementEstimate><osss:RetirementAge><osss:Years>6.7e1</osss:Years></osss:RetirementAge><osss:Estimate>2000</osss:Estimate></osss:FullRetirementEstimate>
          <osss:Age62RetirementEstimate><osss:RetirementAge><osss:Years>0x3E</osss:Years></osss:RetirementAge><osss:Estimate>1500</osss:Estimate></osss:Age62RetirementEstimate></osss:EstimatedBenefits>
        <osss:EarningsRecord><osss:Earnings startYear="0x7E4" endYear="0x7E4"><osss:FicaEarnings>5000</osss:FicaEarnings></osss:Earnings>
          <osss:Earnings startYear="2.02e3" endYear="2.02e3"><osss:FicaEarnings>5000</osss:FicaEarnings></osss:Earnings>
          <osss:Earnings startYear=" 2019" endYear="2019"><osss:FicaEarnings>5000</osss:FicaEarnings></osss:Earnings></osss:EarningsRecord>`),
    );
    expect(s.full).toBeNull();
    expect(s.by_age).toEqual([]);
    expect(s.earnings).toEqual([]);
  });

  it('reads another version of the schema and a byte-order mark', () => {
    const s = parseSocialSecurityStatement(`\uFEFF${doc(`${created}<osss:EarningsRecord/>`, 'osss:OnlineSocialSecurityStatementData xmlns:osss="http://ssa.gov/osss/schemas/2.1"')}`);
    expect(s.statement_date).toBe('2026-03-04');
  });

  it.each([
    ['', 'it is empty'],
    ['   ', 'it is empty'],
    ['%PDF-1.7 not xml', 'it isn’t well-formed XML'],
    [doc(`${created}<osss:A><osss:B></osss:A>`), 'it isn’t well-formed XML'],
    ['<html><body>Your Statement</body></html>', 'it isn’t SSA’s Statement data'],
    [doc(created, 'OnlineSocialSecurityStatementData xmlns="http://example.com/other"'), 'it isn’t SSA’s Statement data'],
    [doc(created, 'OnlineSocialSecurityStatementData xmlns="http://ssa.gov/osss/schemas/evil.example"'), 'it isn’t SSA’s Statement data'],
    [doc('<osss:EarningsRecord/>'), 'it has no file creation date'],
    [doc('<osss:FileCreationDate>2026-02-30T10:00:00Z</osss:FileCreationDate><osss:EarningsRecord/>'), 'it has no file creation date'],
    [doc(created), 'it has neither estimates nor an earnings record'],
  ])('refuses %j', (xml, reason) => {
    expect(refusal(xml)).toBe(reason);
  });

  it('refuses an external entity (XXE) without reading it', () => {
    const xxe = `<?xml version="1.0"?>
<!DOCTYPE osss:OnlineSocialSecurityStatementData [<!ENTITY secret SYSTEM "file:///etc/passwd">]>
<osss:OnlineSocialSecurityStatementData xmlns:osss="${NS}">${created}<osss:UserInformation><osss:Name>&secret;</osss:Name></osss:UserInformation><osss:EarningsRecord/></osss:OnlineSocialSecurityStatementData>`;
    expect(refusal(xxe)).toBe('it has a document type declaration');
  });

  it('refuses entity expansion (billion laughs)', () => {
    const lol = `<?xml version="1.0"?>
<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]>
<osss:OnlineSocialSecurityStatementData xmlns:osss="${NS}">${created}<osss:EarningsRecord><osss:Earnings startYear="2020" endYear="2020"><osss:FicaEarnings>&lol3;</osss:FicaEarnings></osss:Earnings></osss:EarningsRecord></osss:OnlineSocialSecurityStatementData>`;
    expect(refusal(lol)).toBe('it has a document type declaration');
  });

  it('refuses an entity it doesn’t know, with no DTD', () => {
    expect(refusal(doc(`${created}<osss:EarningsRecord><osss:Earnings startYear="2020" endYear="2020"><osss:FicaEarnings>&big;</osss:FicaEarnings></osss:Earnings></osss:EarningsRecord>`))).toBe(
      'it isn’t well-formed XML',
    );
  });

  it('refuses a processing instruction', () => {
    expect(refusal(doc(`<?xml-stylesheet href="x"?>${created}<osss:EarningsRecord/>`))).toBe('it has a processing instruction');
  });

  it('refuses a document too deep, too many elements, or a value too long', () => {
    const deep = `${'<osss:X>'.repeat(10)}${'</osss:X>'.repeat(10)}`;
    expect(refusal(doc(`${created}<osss:EarningsRecord>${deep}</osss:EarningsRecord>`))).toBe('it is nested too deeply');
    const many = '<osss:Earnings startYear="2020" endYear="2020"/>'.repeat(5001);
    expect(refusal(doc(`${created}<osss:EarningsRecord>${many}</osss:EarningsRecord>`))).toBe('it has too many elements');
    expect(refusal(doc(`${created}<osss:EarningsRecord><osss:Earnings startYear="2020" endYear="2020"><osss:FicaEarnings>${'9'.repeat(1001)}</osss:FicaEarnings></osss:Earnings></osss:EarningsRecord>`))).toBe(
      'a value is too long',
    );
  });

  it('reads character references and the predefined entities as text', () => {
    const s = parseSocialSecurityStatement(doc(`${created}<osss:UserInformation><osss:Name>A &amp; B &#x41;</osss:Name></osss:UserInformation><osss:EarningsRecord/>`));
    expect(s.statement_date).toBe('2026-03-04');
  });
});
