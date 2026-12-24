import axios from 'axios';
import { AdvisoryEnrichmentService } from './advisoryEnrichment.service';

jest.mock('axios');
const get = axios.get as jest.Mock;

const record = { id: 'GHSA-1', aliases: ['CVE-2021-1'], summary: 'bad' };

/** Routes each fake response by host; an Error value rejects. */
function respond(routes: { osv?: unknown; epss?: unknown; kev?: unknown }) {
  get.mockImplementation(async (url: string) => {
    const value = url.includes('osv.dev')
      ? routes.osv
      : url.includes('first.org')
        ? routes.epss
        : routes.kev;
    if (value instanceof Error) throw value;
    return { data: value };
  });
}
const epss = {
  data: [{ cve: 'CVE-2021-1', epss: '0.42', percentile: '0.97' }],
};
const kev = {
  vulnerabilities: [{ cveID: 'CVE-2021-1', dateAdded: '2024-05-01' }],
};

describe('AdvisoryEnrichmentService', () => {
  let service: AdvisoryEnrichmentService;
  beforeEach(() => {
    service = new AdvisoryEnrichmentService();
    jest
      .spyOn((service as any).logger, 'warn')
      .mockImplementation(() => undefined);
  });

  it('combines the OSV record, EPSS and KEV', async () => {
    respond({ osv: record, epss, kev });
    expect((await service.enrich(['GHSA-1'])).get('GHSA-1')).toEqual({
      id: 'GHSA-1',
      record,
      signals: {
        epssScore: 0.42,
        epssPercentile: 0.97,
        knownExploited: true,
        kevDateAdded: new Date('2024-05-01'),
      },
    });
  });

  it('reports "not exploited" only when the catalog was really checked', async () => {
    respond({ osv: record, epss, kev: { vulnerabilities: [] } });
    expect(
      (await service.enrich(['GHSA-1'])).get('GHSA-1')?.signals?.knownExploited,
    ).toBe(false);

    const offline = new AdvisoryEnrichmentService();
    jest
      .spyOn((offline as any).logger, 'warn')
      .mockImplementation(() => undefined);
    respond({ osv: record, epss, kev: new Error('down') });
    expect(
      (await offline.enrich(['GHSA-1'])).get('GHSA-1')?.signals?.knownExploited,
    ).toBeNull();
  });

  it('returns nulls instead of throwing when every source is down', async () => {
    const down = new Error('down');
    respond({ osv: down, epss: down, kev: down });
    expect((await service.enrich(['GHSA-1'])).get('GHSA-1')).toEqual({
      id: 'GHSA-1',
      record: null,
      signals: null,
    });
  });

  it('skips EPSS and KEV for advisories without a CVE', async () => {
    respond({ osv: { id: 'MAL-1' } });
    expect((await service.enrich(['MAL-1'])).get('MAL-1')?.signals).toBeNull();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('fetches each advisory and the catalog once, then uses the cache', async () => {
    respond({ osv: record, epss, kev });
    await service.enrich(['GHSA-1', 'GHSA-1']);
    await service.enrich(['GHSA-1']);
    const urls = get.mock.calls.map(([url]) => url as string);
    expect(urls.filter((u) => u.includes('osv.dev'))).toHaveLength(1);
    expect(urls.filter((u) => u.includes('cisa.gov'))).toHaveLength(1);
  });

  it('makes no requests when there is nothing to look up', async () => {
    expect((await service.enrich([])).size).toBe(0);
    expect(get).not.toHaveBeenCalled();
  });
});
