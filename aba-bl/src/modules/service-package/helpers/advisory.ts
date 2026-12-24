import { DependencyEcosystem } from '@aba/database';
import { OSV_ECOSYSTEM, OsvVuln } from '@/modules/service-package/types/osv';

/**
 * Pure helpers that turn an OSV advisory record into the fields we store.
 * No I/O here, so every rule is unit-testable on its own.
 */

export type SeverityLabel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

const CVSS3 = {
  AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
  AC: { L: 0.77, H: 0.44 },
  UI: { N: 0.85, R: 0.62 },
  CIA: { H: 0.56, L: 0.22, N: 0 },
  PR_UNCHANGED: { N: 0.85, L: 0.62, H: 0.27 },
  PR_CHANGED: { N: 0.85, L: 0.68, H: 0.5 },
} as const;

/** CVSS "round up to one decimal", as defined in the v3.1 specification. */
function roundUp(value: number): number {
  const scaled = Math.round(value * 100_000);
  return scaled % 10_000 === 0
    ? scaled / 100_000
    : (Math.floor(scaled / 10_000) + 1) / 10;
}

/**
 * Base score of a CVSS v3.0/v3.1 vector string, or null if it isn't one.
 * OSV publishes the vector, not the number. CVSS v4 needs a large lookup
 * table, so v4-only advisories rely on the published severity label instead.
 */
export function cvss3BaseScore(vector: string): number | null {
  if (!/^CVSS:3\.[01]\//.test(vector)) return null;
  const m = Object.fromEntries(
    vector
      .split('/')
      .slice(1)
      .map((part) => part.split(':')),
  );
  const pick = (table: Record<string, number>, key: string) =>
    table[m[key] as string];

  const changed = m.S === 'C';
  const av = pick(CVSS3.AV, 'AV');
  const ac = pick(CVSS3.AC, 'AC');
  const pr = pick(changed ? CVSS3.PR_CHANGED : CVSS3.PR_UNCHANGED, 'PR');
  const ui = pick(CVSS3.UI, 'UI');
  const c = pick(CVSS3.CIA, 'C');
  const i = pick(CVSS3.CIA, 'I');
  const a = pick(CVSS3.CIA, 'A');
  if (
    [av, ac, pr, ui, c, i, a].some((v) => v === undefined) ||
    !['U', 'C'].includes(m.S)
  ) {
    return null;
  }

  const iss = 1 - (1 - c) * (1 - i) * (1 - a);
  const impact = changed
    ? 7.52 * (iss - 0.029) - 3.25 * Math.pow(iss - 0.02, 15)
    : 6.42 * iss;
  if (impact <= 0) return 0;
  const exploitability = 8.22 * av * ac * pr * ui;
  return roundUp(
    Math.min((changed ? 1.08 : 1) * (impact + exploitability), 10),
  );
}

export function severityFromScore(score: number): SeverityLabel {
  if (score >= 9) return 'CRITICAL';
  if (score >= 7) return 'HIGH';
  if (score >= 4) return 'MEDIUM';
  return 'LOW';
}

/** OSV ids starting with MAL- mark packages that are themselves malware. */
export function isMaliciousPackage(vulnerabilityId: string): boolean {
  return vulnerabilityId.startsWith('MAL-');
}

/**
 * Drops copies of an advisory that is already in the list. PyPI flaws come back
 * twice, as GHSA and as PYSEC; the GHSA record is the one with a severity.
 */
export function withoutAliasCopies<T extends { id: string }>(
  vulns: T[],
  recordOf: (id: string) => OsvVuln | null | undefined,
): T[] {
  const ids = new Set(vulns.map((v) => v.id));
  return vulns.filter(
    (v) =>
      v.id.startsWith('GHSA-') ||
      isMaliciousPackage(v.id) ||
      !recordOf(v.id)?.aliases?.some(
        (alias) => alias.startsWith('GHSA-') && ids.has(alias),
      ),
  );
}

export function parseSeverity(vuln: OsvVuln): {
  severity: SeverityLabel | null;
  cvssScore: number | null;
  cvssVector: string | null;
} {
  const entries = vuln.severity ?? [];
  const v3 = entries.find((s) => cvss3BaseScore(s.score) !== null);
  const cvssVector = (v3 ?? entries[0])?.score ?? null;
  const cvssScore = v3 ? cvss3BaseScore(v3.score) : null;

  if (isMaliciousPackage(vuln.id)) {
    return { severity: 'CRITICAL', cvssScore, cvssVector };
  }

  // The advisory's own label is the reviewed judgement, so it wins.
  const published = vuln.database_specific?.severity;
  const label = typeof published === 'string' ? published.toUpperCase() : '';
  const normalised = label === 'MODERATE' ? 'MEDIUM' : label;
  if (['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(normalised)) {
    return { severity: normalised as SeverityLabel, cvssScore, cvssVector };
  }
  return {
    severity: cvssScore === null ? null : severityFromScore(cvssScore),
    cvssScore,
    cvssVector,
  };
}

/** CVE ids of an advisory: EPSS and KEV only know CVEs, not GHSA ids. */
export function cveIdsOf(vuln: OsvVuln): string[] {
  return [
    ...new Set(
      [vuln.id, ...(vuln.aliases ?? [])].filter((id) =>
        /^CVE-\d{4}-\d+$/.test(id),
      ),
    ),
  ];
}

/**
 * Affected ranges and patched versions for one package. An advisory often
 * covers several packages, so entries for other packages must be ignored.
 */
export function parseAffected(
  vuln: OsvVuln,
  ecosystem: DependencyEcosystem,
  packageName: string,
): { affectedRange: string | null; fixedVersions: string[] } {
  const ranges = (vuln.affected ?? [])
    .filter(
      (a) =>
        a.package?.ecosystem === OSV_ECOSYSTEM[ecosystem] &&
        a.package.name.toLowerCase() === packageName.toLowerCase(),
    )
    .flatMap((a) => a.ranges ?? [])
    // GIT ranges hold commit hashes, which mean nothing to a customer.
    .filter((r) => r.type !== 'GIT');

  const described: string[] = [];
  const fixedVersions = new Set<string>();
  for (const range of ranges) {
    let introduced: string | undefined;
    for (const event of range.events) {
      if (event.introduced !== undefined) introduced = event.introduced;
      const end = event.fixed
        ? ` <${event.fixed}`
        : event.last_affected
          ? ` <=${event.last_affected}`
          : null;
      if (event.fixed) fixedVersions.add(event.fixed);
      if (end !== null) {
        described.push(`>=${introduced ?? '0'}${end}`);
        introduced = undefined;
      }
    }
    if (introduced !== undefined) described.push(`>=${introduced}`);
  }

  return {
    affectedRange: described.length
      ? [...new Set(described)].join(' || ')
      : null,
    fixedVersions: [...fixedVersions].sort(compareVersions),
  };
}

/**
 * Orders dotted versions numerically; a pre-release sorts before its release.
 * Good enough across the ecosystems we support without one parser for each.
 */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [main, ...pre] = v
      .replace(/^[v=\s]+/, '')
      .split('+')[0]
      .split('-');
    return { parts: main.split('.'), pre: pre.join('-') };
  };
  const x = split(a);
  const y = split(b);
  const length = Math.max(x.parts.length, y.parts.length);
  for (let i = 0; i < length; i++) {
    const p = x.parts[i] ?? '0';
    const q = y.parts[i] ?? '0';
    const diff =
      /^\d+$/.test(p) && /^\d+$/.test(q)
        ? Number(p) - Number(q)
        : p.localeCompare(q, 'en', { numeric: true });
    if (diff !== 0) return Math.sign(diff);
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return Math.sign(x.pre.localeCompare(y.pre, 'en', { numeric: true }));
}

/** The smallest patched version above the installed one, i.e. the least disruptive upgrade. */
export function nearestFix(
  installedVersion: string,
  fixedVersions: string[],
): string | null {
  return (
    [...fixedVersions]
      .sort(compareVersions)
      .find((fixed) => compareVersions(fixed, installedVersion) > 0) ?? null
  );
}

/** True when upgrading crosses a major version, so it may contain breaking changes. */
export function isMajorUpgrade(from: string, to: string): boolean {
  const major = (v: string) => Number(/\d+/.exec(v)?.[0] ?? NaN);
  const minor = (v: string) => Number(/\d+\.(\d+)/.exec(v)?.[1] ?? NaN);
  if (major(from) !== major(to)) return true;
  // Under semver, 0.x minor releases may break compatibility too.
  return major(from) === 0 && minor(from) !== minor(to);
}
