import { describe, it, expect, vi, afterEach } from 'vitest';
import { QueryStringError } from '@nuggets/shared';
import { getSankeyReport, type SankeyParams } from '../reports';
import { API_BASE_URL } from '../base';

const ROOT = '0190a000-0000-7000-8000-000000000001';
const PERIOD = '0190a000-0000-7000-8000-000000000002';

// The Sankey report's request: its query string, the fields in one order whatever order the
// caller gave them, and nothing for a field left out or empty.
describe('getSankeyReport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** The URL the report asks for with `params` (the answer itself is a 500 here). */
  const requested = async (params: SankeyParams): Promise<string> => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: 'Internal error' }), { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(getSankeyReport(ROOT, params)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    return url.slice(API_BASE_URL.length);
  };

  it('asks for a budget period with its two switches', async () => {
    expect(await requested({ budget_period_uuid: PERIOD, include_untagged: true, include_transfers: false })).toBe(
      `/reports/sankey/${ROOT}?budget_period_uuid=${PERIOD}&include_untagged=true&include_transfers=false`,
    );
  });

  it('writes every field in one order, whatever order they were given in', async () => {
    const all = `/reports/sankey/${ROOT}?start_date=2026-01-01&end_date=2026-01-31&budget_period_uuid=${PERIOD}&include_untagged=false&include_transfers=true&flow_measure_override=allocated`;
    expect(
      await requested({
        start_date: '2026-01-01',
        end_date: '2026-01-31',
        budget_period_uuid: PERIOD,
        include_untagged: false,
        include_transfers: true,
        flow_measure_override: 'allocated',
      }),
    ).toBe(all);
    expect(
      await requested({
        flow_measure_override: 'allocated',
        include_transfers: true,
        include_untagged: false,
        budget_period_uuid: PERIOD,
        end_date: '2026-01-31',
        start_date: '2026-01-01',
      }),
    ).toBe(all);
  });

  it('leaves out a field that is missing or empty', async () => {
    expect(await requested({ start_date: '', end_date: '2026-01-31', budget_period_uuid: '' })).toBe(`/reports/sankey/${ROOT}?end_date=2026-01-31`);
    expect(await requested({ start_date: '2026-01-01', end_date: undefined, include_untagged: undefined })).toBe(
      `/reports/sankey/${ROOT}?start_date=2026-01-01`,
    );
  });

  it('refuses a query the route would refuse, before any request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(getSankeyReport(ROOT, { include_untagged: true })).rejects.toThrow(QueryStringError);
    await expect(getSankeyReport(ROOT, { start_date: '2026-13-45' })).rejects.toThrow(QueryStringError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
