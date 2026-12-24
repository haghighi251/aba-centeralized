import {
  DependencyEcosystem,
  NetworkZone,
  ServiceCriticality,
  TriagePriority,
  Vulnerability,
} from '@aba/database';
import {
  clampAiPriority,
  triageByRules,
  triageContextHash,
  TriageServiceContext,
} from './triage';

const { P1, P2, P3, P4 } = TriagePriority;

const vuln = (over: Partial<Vulnerability> = {}): Vulnerability => ({
  id: 'uuid-1',
  ecosystem: DependencyEcosystem.NPM,
  packageName: 'thing',
  vulnerabilityId: 'GHSA-1',
  summary: null,
  severity: 'HIGH',
  affectedRange: null,
  fixedVersion: '1.2.4',
  fixedVersions: ['1.2.4'],
  cveIds: [],
  details: null,
  cvssScore: 8.8,
  cvssVector: null,
  epssScore: 0.3,
  epssPercentile: 0.9,
  knownExploited: false,
  kevDateAdded: null,
  enrichedAt: new Date(),
  publishedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...over,
});

const publicApi: TriageServiceContext = {
  networkZone: NetworkZone.PUBLIC,
  criticality: ServiceCriticality.CRITICAL,
  isProduction: true,
};
const privateBatch: TriageServiceContext = {
  networkZone: NetworkZone.PRIVATE,
  criticality: ServiceCriticality.LOW,
  isProduction: true,
};
const devSandbox: TriageServiceContext = {
  ...privateBatch,
  isProduction: false,
};
const installed = [{ packageName: 'thing', packageVersion: '1.2.3' }];

describe('triageByRules', () => {
  it('ranks the same flaw differently on a public API and a private batch job', () => {
    expect(triageByRules(vuln(), installed, publicApi).priority).toBe(P1);
    expect(triageByRules(vuln(), installed, privateBatch).priority).toBe(P3);
  });

  it('makes the score the sum of its factors, each with a source', () => {
    const result = triageByRules(vuln(), installed, publicApi);
    expect(result.factors.reduce((s, f) => s + f.points, 0)).toBe(result.score);
    expect(result.factors.every((f) => f.source.length > 0)).toBe(true);
  });

  it('never puts an exploited flaw below P2, and makes it P1 when exposed', () => {
    const exploited = vuln({
      knownExploited: true,
      cvssScore: 4,
      severity: 'MEDIUM',
    });
    expect(triageByRules(exploited, installed, devSandbox)).toMatchObject({
      priority: P2,
      floorReason: expect.stringContaining('never below P2'),
    });
    expect(triageByRules(exploited, installed, privateBatch).priority).toBe(P1);
  });

  it('makes malicious packages P1 everywhere and says to remove them', () => {
    const result = triageByRules(
      vuln({ vulnerabilityId: 'MAL-1' }),
      installed,
      devSandbox,
    );
    expect(result.priority).toBe(P1);
    expect(result.action).toContain('Remove thing now');
  });

  it('says so when severity or exploitation data is missing', () => {
    const labels = triageByRules(
      vuln({
        severity: null,
        cvssScore: null,
        epssScore: null,
        knownExploited: null,
      }),
      installed,
      publicApi,
    ).factors.map((f) => f.label);
    expect(labels).toEqual(
      expect.arrayContaining([
        'Severity not published',
        'No exploitation data available',
      ]),
    );
  });

  it('keeps the score between 0 and 100', () => {
    const worst = vuln({ cvssScore: 10, knownExploited: true });
    const least = vuln({ cvssScore: 0.1, epssScore: 0, severity: 'LOW' });
    expect(triageByRules(worst, installed, publicApi).score).toBe(100);
    expect(triageByRules(least, installed, devSandbox).score).toBe(0);
  });

  it('names the upgrade, warns about major versions, and handles no fix', () => {
    expect(triageByRules(vuln(), installed, publicApi).action).toBe(
      'Upgrade thing from 1.2.3 to 1.2.4.',
    );
    expect(
      triageByRules(vuln({ fixedVersions: ['2.0.0'] }), installed, publicApi)
        .action,
    ).toContain('major version change');
    expect(
      triageByRules(vuln({ fixedVersions: [] }), installed, publicApi).action,
    ).toContain('No patched version');
  });
});

describe('upgrade advice', () => {
  const plan = (fix: string, all: string[]) =>
    triageByRules(
      vuln({ fixedVersions: [fix] }),
      installed,
      publicApi,
      new Map([['thing@1.2.3', all]]),
    );

  it('names the version that clears the other findings too', () => {
    const { upgrades, action } = plan('1.2.4', ['1.2.4', '1.3.0', '1.2.9']);
    expect(upgrades[0]).toMatchObject({
      to: '1.3.0',
      fixesThis: '1.2.4',
      alsoFixes: 2,
    });
    expect(action).toBe(
      'Upgrade thing from 1.2.3 to 1.3.0, which also fixes 2 other known issues.',
    );
  });

  it('does not force a major upgrade that this finding does not need', () => {
    expect(plan('1.2.4', ['1.2.4', '2.0.0']).upgrades[0]).toMatchObject({
      to: '1.2.4',
      alsoFixes: 0,
      major: false,
    });
    expect(plan('2.0.0', ['1.2.4', '2.0.0']).upgrades[0]).toMatchObject({
      to: '2.0.0',
      alsoFixes: 1,
      major: true,
    });
  });
});

describe('clampAiPriority', () => {
  it.each([
    // proposed, rule, floor, expected
    [P2, P2, null, P2],
    [P1, P2, null, P1],
    [P4, P2, null, P3],
    [P1, P4, null, P3],
    [P2, P1, P1, P1],
    [P4, P2, P2, P2],
  ])(
    'proposed %s with rule %s and floor %s gives %s',
    (proposed, rule, floor, expected) => {
      expect(clampAiPriority(proposed, rule, floor)).toBe(expected);
    },
  );
});

describe('triageContextHash', () => {
  const hash = (v: Vulnerability, c: TriageServiceContext) =>
    triageContextHash(v, triageByRules(v, installed, c));

  it('changes with service settings and available fixes', () => {
    const base = hash(vuln(), publicApi);
    expect(hash(vuln(), privateBatch)).not.toBe(base);
    expect(hash(vuln({ fixedVersions: ['1.2.5'] }), publicApi)).not.toBe(base);
  });

  it('ignores small daily EPSS movements', () => {
    expect(hash(vuln({ epssScore: 0.31 }), publicApi)).toBe(
      hash(vuln(), publicApi),
    );
  });
});
