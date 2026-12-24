import { DependencyEcosystem } from '@aba/database';
import {
  compareVersions,
  cveIdsOf,
  cvss3BaseScore,
  isMajorUpgrade,
  nearestFix,
  parseAffected,
  parseSeverity,
  withoutAliasCopies,
} from './advisory';

describe('cvss3BaseScore', () => {
  // Expected values are the published scores for these real vectors.
  it.each([
    ['CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H', 10], // CVE-2021-44228
    ['CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H', 9.8],
    ['CVSS:3.1/AV:N/AC:L/PR:H/UI:N/S:U/C:H/I:H/A:H', 7.2], // CVE-2021-23337
    ['CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H', 7.5],
    ['CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N', 6.1],
    ['CVSS:3.0/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:L', 5.3],
    ['CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N', 0],
  ])('scores %s as %s', (vector, expected) => {
    expect(cvss3BaseScore(vector)).toBe(expected);
  });

  it.each(['CVSS:4.0/AV:N/AC:L', 'HIGH', '', 'CVSS:3.1/AV:N/AC:L'])(
    'returns null for %p',
    (vector) => {
      expect(cvss3BaseScore(vector)).toBeNull();
    },
  );
});

describe('parseSeverity', () => {
  const vector = 'CVSS:3.1/AV:N/AC:L/PR:H/UI:N/S:U/C:H/I:H/A:H';

  it('reads the score from the vector, not from parseFloat', () => {
    expect(
      parseSeverity({
        id: 'X',
        severity: [{ type: 'CVSS_V3', score: vector }],
      }),
    ).toEqual({ severity: 'HIGH', cvssScore: 7.2, cvssVector: vector });
  });

  it("prefers the advisory's own label and maps MODERATE to MEDIUM", () => {
    expect(
      parseSeverity({
        id: 'X',
        severity: [{ type: 'CVSS_V3', score: vector }],
        database_specific: { severity: 'MODERATE' },
      }).severity,
    ).toBe('MEDIUM');
  });

  it('uses the v3 vector when a v4 one comes first', () => {
    expect(
      parseSeverity({
        id: 'X',
        severity: [
          { type: 'CVSS_V4', score: 'CVSS:4.0/AV:N' },
          { type: 'CVSS_V3', score: vector },
        ],
      }).cvssScore,
    ).toBe(7.2);
  });

  it('stays unknown, rather than LOW, when nothing is published', () => {
    expect(parseSeverity({ id: 'GHSA-1' }).severity).toBeNull();
  });

  it('treats malicious packages as CRITICAL', () => {
    expect(parseSeverity({ id: 'MAL-2025-1' }).severity).toBe('CRITICAL');
  });
});

describe('withoutAliasCopies', () => {
  const list = (...ids: string[]) => ids.map((id) => ({ id }));
  const records: Record<string, string[]> = {
    'PYSEC-1': ['CVE-1', 'GHSA-1'],
    'PYSEC-2': ['CVE-2'],
    'GHSA-1': ['PYSEC-1', 'GHSA-2'],
  };
  const recordOf = (id: string) => ({ id, aliases: records[id] });

  it('keeps the GHSA record when the same flaw is listed twice', () => {
    expect(withoutAliasCopies(list('PYSEC-1', 'GHSA-1'), recordOf)).toEqual(
      list('GHSA-1'),
    );
  });

  it('never drops the only record of a flaw', () => {
    const only = list('PYSEC-1', 'PYSEC-2', 'GHSA-9');
    expect(withoutAliasCopies(only, recordOf)).toEqual(only);
    expect(withoutAliasCopies(list('GHSA-1', 'GHSA-2'), recordOf)).toHaveLength(
      2,
    );
    expect(
      withoutAliasCopies(list('PYSEC-1', 'GHSA-1'), () => null),
    ).toHaveLength(2);
  });
});

describe('cveIdsOf', () => {
  it('collects CVEs from the id and aliases without duplicates', () => {
    expect(
      cveIdsOf({
        id: 'CVE-2021-1234',
        aliases: ['CVE-2021-1234', 'GHSA-aaaa', 'CVE-2022-99999'],
      }),
    ).toEqual(['CVE-2021-1234', 'CVE-2022-99999']);
  });
});

describe('parseAffected', () => {
  const vuln = {
    id: 'GHSA-1',
    affected: [
      {
        package: { name: 'other', ecosystem: 'npm' },
        ranges: [
          { type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '9.9.9' }] },
        ],
      },
      {
        package: { name: 'thing', ecosystem: 'npm' },
        ranges: [
          {
            type: 'SEMVER',
            events: [
              { introduced: '0' },
              { fixed: '3.5.0' },
              { introduced: '4.0.0' },
              { fixed: '4.2.1' },
            ],
          },
          { type: 'GIT', events: [{ introduced: '0' }, { fixed: 'abc123' }] },
        ],
      },
    ],
  };

  it('ignores other packages and git ranges, and keeps every fix', () => {
    expect(parseAffected(vuln, DependencyEcosystem.NPM, 'thing')).toEqual({
      affectedRange: '>=0 <3.5.0 || >=4.0.0 <4.2.1',
      fixedVersions: ['3.5.0', '4.2.1'],
    });
  });

  it('returns nothing for the same name in another ecosystem', () => {
    expect(parseAffected(vuln, DependencyEcosystem.PYPI, 'thing')).toEqual({
      affectedRange: null,
      fixedVersions: [],
    });
  });

  it('describes last_affected and open-ended ranges', () => {
    const range = (events: { introduced?: string; last_affected?: string }[]) =>
      parseAffected(
        {
          id: 'X',
          affected: [
            {
              package: { name: 'thing', ecosystem: 'npm' },
              ranges: [{ type: 'SEMVER', events }],
            },
          ],
        },
        DependencyEcosystem.NPM,
        'thing',
      ).affectedRange;

    expect(range([{ introduced: '0' }, { last_affected: '1.2.0' }])).toBe(
      '>=0 <=1.2.0',
    );
    expect(range([{ introduced: '2.0.0' }])).toBe('>=2.0.0');
  });
});

describe('version helpers', () => {
  it.each([
    ['1.10.0', '1.9.0', 1],
    ['1.0.0-rc.1', '1.0.0', -1],
    ['v2.0', '2.0.0', 0],
    ['1.0.0+build', '1.0.0', 0],
  ])('compares %s with %s', (a, b, expected) => {
    expect(compareVersions(a, b)).toBe(expected);
  });

  it('picks the closest fix on the installed release line', () => {
    expect(nearestFix('3.4.0', ['4.2.1', '3.5.0'])).toBe('3.5.0');
    expect(nearestFix('4.1.0', ['3.5.0', '4.2.1'])).toBe('4.2.1');
    expect(nearestFix('5.0.0', ['3.5.0'])).toBeNull();
  });

  it('flags major upgrades, including 0.x minors', () => {
    expect(isMajorUpgrade('1.2.0', '2.0.0')).toBe(true);
    expect(isMajorUpgrade('1.2.0', '1.9.0')).toBe(false);
    expect(isMajorUpgrade('0.21.0', '0.28.0')).toBe(true);
  });
});
