import { NetworkZone, ServiceCriticality, TriagePriority } from '@aba/database';
import { TriageService } from './triage.service';
import { triageByRules, triageContextHash } from '../helpers/triage';

const service = {
  id: 5,
  networkZone: NetworkZone.PUBLIC,
  criticality: ServiceCriticality.MEDIUM,
};
const finding = (id: string, over = {}) =>
  ({
    id,
    vulnerabilityId: `GHSA-${id}`,
    packageName: 'thing',
    severity: 'HIGH',
    cvssScore: 7.5,
    epssScore: 0,
    knownExploited: false,
    kevDateAdded: null,
    fixedVersions: ['1.2.4'],
    enrichedAt: new Date(),
    affectedPackages: [{ packageName: 'thing', packageVersion: '1.2.3' }],
    ...over,
  }) as any;
const hashOf = (v: any) =>
  triageContextHash(
    v,
    triageByRules(v, v.affectedPackages, { ...service, isProduction: true }),
  );

describe('TriageService', () => {
  let vulnerabilities: { findByService: jest.Mock; applyEnrichment: jest.Mock };
  let triages: { findByService: jest.Mock };
  let enrichment: { enrich: jest.Mock };
  let triage: TriageService;

  beforeEach(() => {
    vulnerabilities = { findByService: jest.fn(), applyEnrichment: jest.fn() };
    triages = { findByService: jest.fn().mockResolvedValue([]) };
    enrichment = { enrich: jest.fn().mockResolvedValue(new Map()) };
    triage = new TriageService(
      vulnerabilities as any,
      triages as any,
      enrichment as any,
    );
  });
  const found = (...data: any[]) =>
    vulnerabilities.findByService.mockResolvedValue({
      data,
      total: data.length,
    });

  it('sorts by priority, then score', async () => {
    found(
      finding('low', { cvssScore: 2 }),
      finding('exploited', { knownExploited: true }),
      finding('high'),
      finding('higher', { cvssScore: 8 }),
    );
    const { data } = await triage.getTriaged(service, true);
    expect(data.map((v) => v.id)).toEqual([
      'exploited',
      'higher',
      'high',
      'low',
    ]);
  });

  it('applies a review that still matches the finding', async () => {
    const v = finding('a');
    found(v);
    triages.findByService.mockResolvedValue([
      {
        vulnerabilityId: 'a',
        contextHash: hashOf(v),
        priority: TriagePriority.P2,
        reason: 'why',
        action: 'do',
        model: 'm',
        updatedAt: new Date(),
      },
    ]);
    const [result] = (await triage.getTriaged(service, true)).data;
    expect(result.triage).toMatchObject({
      priority: 'P2',
      rulePriority: 'P3',
      ai: { reason: 'why' },
      aiOutdated: false,
    });
  });

  it('ignores a review made under other circumstances and says so', async () => {
    found(finding('a'));
    triages.findByService.mockResolvedValue([
      { vulnerabilityId: 'a', contextHash: 'old', priority: TriagePriority.P4 },
    ]);
    const [result] = (await triage.getTriaged(service, true)).data;
    expect(result.triage).toMatchObject({
      priority: 'P3',
      ai: null,
      aiOutdated: true,
    });
  });

  it('gives the same upgrade advice whatever the page filter is', async () => {
    const withFix = (id: string, fixedVersion: string) =>
      finding(id, {
        fixedVersions: [fixedVersion],
        affectedPackages: [
          { packageName: 'thing', packageVersion: '1.2.3', fixedVersion },
        ],
      });
    const [a, b] = [withFix('a', '1.2.4'), withFix('b', '1.2.9')];
    vulnerabilities.findByService.mockImplementation(async (_id, filter) => ({
      data: filter ? [a] : [a, b],
    }));
    const [result] = (await triage.getTriaged(service, true, { search: 'a' }))
      .data;
    expect(result.triage.action).toContain(
      'to 1.2.9, which also fixes 1 other known issue',
    );
  });

  it('fills in id-only rows, without delaying a normal read', async () => {
    found(finding('a', { enrichedAt: null }));
    let finish!: (m: Map<string, unknown>) => void;
    enrichment.enrich.mockReturnValue(
      new Promise((resolve) => (finish = resolve)),
    );

    expect((await triage.getTriaged(service, true)).total).toBe(1);
    expect(vulnerabilities.applyEnrichment).not.toHaveBeenCalled();

    finish(
      new Map([
        ['GHSA-a', { id: 'GHSA-a', record: { id: 'GHSA-a' }, signals: null }],
      ]),
    );
    await new Promise(setImmediate);
    expect(vulnerabilities.applyEnrichment).toHaveBeenCalledTimes(1);
  });

  it('waits for enrichment and reloads when asked to', async () => {
    vulnerabilities.findByService
      .mockResolvedValueOnce({
        data: [finding('a', { enrichedAt: null, cvssScore: null })],
      })
      .mockResolvedValueOnce({ data: [finding('a')] });
    const { data } = await triage.getTriaged(
      service,
      true,
      {},
      { waitForEnrichment: true },
    );
    expect(enrichment.enrich).toHaveBeenCalledWith(['GHSA-a']);
    expect(data[0].cvssScore).toBe(7.5);
  });
});
