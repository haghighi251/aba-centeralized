import {
  NetworkZone,
  ServiceCriticality,
  TriagePriority,
  Vulnerability,
} from '@aba/database';
import { createHash } from 'crypto';
import {
  compareVersions,
  isMajorUpgrade,
  isMaliciousPackage,
  nearestFix,
} from '@/modules/service-package/helpers/advisory';

/**
 * Rule-based vulnerability triage. Deterministic and explainable: every point
 * is listed as a factor with the source it came from. It needs no AI and no
 * API key, and it is the baseline the AI review may only adjust within limits.
 */

export interface TriageServiceContext {
  networkZone: NetworkZone;
  criticality: ServiceCriticality;
  isProduction: boolean;
}

export interface TriageFactor {
  label: string;
  points: number;
  source: string;
}

export interface TriageUpgrade {
  packageName: string;
  from: string;
  /** Version to move to; clears the package's other findings where possible. */
  to: string | null;
  /** The lowest version that fixes this finding on its own. */
  fixesThis: string | null;
  /** How many other findings of the package `to` fixes as well. */
  alsoFixes: number;
  major: boolean;
}

/** The nearest fix of every finding, per installed package (see installedKey). */
export type PackageFixes = Map<string, string[]>;

export const installedKey = (packageName: string, version: string): string =>
  `${packageName}@${version}`;

export interface RuleTriage {
  score: number;
  priority: TriagePriority;
  factors: TriageFactor[];
  /** Set when a hard rule raised the priority above what the score gives. */
  floorReason: string | null;
  upgrades: TriageUpgrade[];
  action: string;
}

const PRIORITIES: TriagePriority[] = [
  TriagePriority.P1,
  TriagePriority.P2,
  TriagePriority.P3,
  TriagePriority.P4,
];

const SEVERITY_POINTS: Record<string, number> = {
  CRITICAL: 38,
  HIGH: 32,
  MEDIUM: 22,
  LOW: 10,
};

const ZONE_FACTOR: Record<NetworkZone, [string, number]> = {
  PUBLIC: ['Service is reachable from the internet', 10],
  HYBRID: ['Service is partly reachable from the internet', 8],
  PRIVATE: ['Service is on a private network', -5],
  UNKNOWN: ['Network zone not set for this service', 0],
};

const CRITICALITY_FACTOR: Record<ServiceCriticality, [string, number]> = {
  CRITICAL: ['Service is business-critical', 10],
  HIGH: ['Service has high business importance', 5],
  MEDIUM: ['Service has medium business importance', 0],
  LOW: ['Service has low business importance', -5],
};

const SERVICE_SETTINGS = 'Your service settings';

function percent(value: number): string {
  const p = value * 100;
  return `${p < 1 ? p.toFixed(2) : p.toFixed(0)}%`;
}

function severityFactor(vuln: Vulnerability): TriageFactor {
  if (isMaliciousPackage(vuln.vulnerabilityId)) {
    return {
      label: 'The package itself is reported as malware',
      points: 40,
      source: 'OSV.dev',
    };
  }
  if (vuln.cvssScore !== null) {
    return {
      label: `CVSS base score ${vuln.cvssScore.toFixed(1)}`,
      points: Math.round(vuln.cvssScore * 4),
      source: 'OSV.dev',
    };
  }
  if (vuln.severity) {
    return {
      label: `Advisory severity ${vuln.severity}`,
      points: SEVERITY_POINTS[vuln.severity] ?? 18,
      source: 'OSV.dev',
    };
  }
  return { label: 'Severity not published', points: 18, source: 'OSV.dev' };
}

function exploitationFactor(vuln: Vulnerability): TriageFactor {
  if (vuln.knownExploited) {
    const since = vuln.kevDateAdded
      ? ` (listed ${vuln.kevDateAdded.toISOString().slice(0, 10)})`
      : '';
    return {
      label: `Attackers are known to be exploiting this${since}`,
      points: 30,
      source: 'CISA KEV',
    };
  }
  if (vuln.epssScore !== null) {
    const e = vuln.epssScore;
    return {
      label: `${percent(e)} estimated chance of exploitation in the next 30 days`,
      points: e >= 0.5 ? 20 : e >= 0.1 ? 12 : e >= 0.01 ? 5 : 0,
      source: 'FIRST EPSS',
    };
  }
  return {
    label: 'No exploitation data available',
    points: 0,
    source: 'FIRST EPSS',
  };
}

function priorityFromScore(score: number): TriagePriority {
  if (score >= 75) return TriagePriority.P1;
  if (score >= 55) return TriagePriority.P2;
  if (score >= 25) return TriagePriority.P3;
  return TriagePriority.P4;
}

/** Hard rules the score can't talk its way out of, and the AI can't either. */
export function priorityFloor(
  vuln: Pick<Vulnerability, 'vulnerabilityId' | 'knownExploited'>,
  context: TriageServiceContext,
): { priority: TriagePriority; reason: string } | null {
  if (isMaliciousPackage(vuln.vulnerabilityId)) {
    return {
      priority: TriagePriority.P1,
      reason: 'Malicious packages are always P1.',
    };
  }
  if (vuln.knownExploited) {
    const exposed =
      context.isProduction ||
      context.networkZone === NetworkZone.PUBLIC ||
      context.networkZone === NetworkZone.HYBRID;
    return exposed
      ? {
          priority: TriagePriority.P1,
          reason:
            'Actively exploited, on a production or internet-facing service.',
        }
      : {
          priority: TriagePriority.P2,
          reason: 'Actively exploited vulnerabilities are never below P2.',
        };
  }
  return null;
}

export function moreUrgent(
  a: TriagePriority,
  b: TriagePriority,
): TriagePriority {
  return PRIORITIES.indexOf(a) <= PRIORITIES.indexOf(b) ? a : b;
}

/**
 * Limits what an AI review may decide: at most one level away from the rules,
 * and never below a hard floor. A wrong or manipulated answer therefore can't
 * bury an urgent finding.
 */
export function clampAiPriority(
  proposed: TriagePriority,
  rule: TriagePriority,
  floor: TriagePriority | null,
): TriagePriority {
  const at = PRIORITIES.indexOf(rule);
  const index = Math.min(
    Math.max(PRIORITIES.indexOf(proposed), at - 1),
    at + 1,
  );
  const clamped = PRIORITIES[Math.min(Math.max(index, 0), 3)];
  return floor ? moreUrgent(clamped, floor) : clamped;
}

function describeAction(
  vuln: Vulnerability,
  upgrades: TriageUpgrade[],
): string {
  if (isMaliciousPackage(vuln.vulnerabilityId)) {
    return `Remove ${vuln.packageName} now, then rotate any secrets the service could read.`;
  }
  const fixable = upgrades.filter((u) => u.to !== null);
  if (!fixable.length) {
    return `No patched version is published yet. Check whether you use the affected feature of ${vuln.packageName}, and consider replacing the package.`;
  }
  const steps = fixable
    .map((u) => {
      const others =
        u.alsoFixes > 0
          ? `, which also fixes ${u.alsoFixes} other known issue${u.alsoFixes === 1 ? '' : 's'}`
          : '';
      return `${u.packageName} from ${u.from} to ${u.to}${others}`;
    })
    .join('; ');
  return `Upgrade ${steps}.${
    fixable.some((u) => u.major)
      ? ' This is a major version change, so check for breaking changes.'
      : ''
  }`;
}

/**
 * Fixing one finding often lands on a version with the next hole (log4j 2.15.0
 * after Log4Shell). So this aims for the version that clears the package's
 * other findings too, but never forces a major upgrade this one doesn't need.
 */
function planUpgrade(
  packageName: string,
  from: string,
  vuln: Vulnerability,
  packageFixes: PackageFixes,
): TriageUpgrade {
  const own = nearestFix(from, vuln.fixedVersions);
  if (own === null) {
    return {
      packageName,
      from,
      to: null,
      fixesThis: null,
      alsoFixes: 0,
      major: false,
    };
  }
  const fixes = packageFixes.get(installedKey(packageName, from)) ?? [own];
  const major = isMajorUpgrade(from, own);
  const to = fixes
    .filter((fix) => major || !isMajorUpgrade(from, fix))
    .reduce((best, fix) => (compareVersions(fix, best) > 0 ? fix : best), own);
  return {
    packageName,
    from,
    to,
    fixesThis: own,
    alsoFixes: fixes.filter((fix) => compareVersions(fix, to) <= 0).length - 1,
    major,
  };
}

export function triageByRules(
  vuln: Vulnerability,
  installed: { packageName: string; packageVersion: string }[],
  context: TriageServiceContext,
  packageFixes: PackageFixes = new Map(),
): RuleTriage {
  const [zoneLabel, zonePoints] = ZONE_FACTOR[context.networkZone];
  const [critLabel, critPoints] = CRITICALITY_FACTOR[context.criticality];
  const factors: TriageFactor[] = [
    severityFactor(vuln),
    exploitationFactor(vuln),
    { label: zoneLabel, points: zonePoints, source: SERVICE_SETTINGS },
    {
      label: context.isProduction
        ? 'Runs in a production environment'
        : 'Not a production environment',
      points: context.isProduction ? 10 : -8,
      source: SERVICE_SETTINGS,
    },
    { label: critLabel, points: critPoints, source: SERVICE_SETTINGS },
  ];

  const score = Math.min(
    100,
    Math.max(
      0,
      factors.reduce((sum, f) => sum + f.points, 0),
    ),
  );
  const scored = priorityFromScore(score);
  const floor = priorityFloor(vuln, context);
  const priority = floor ? moreUrgent(scored, floor.priority) : scored;

  const upgrades = installed.map(({ packageName, packageVersion }) =>
    planUpgrade(packageName, packageVersion, vuln, packageFixes),
  );

  return {
    score,
    priority,
    factors,
    floorReason: floor && priority !== scored ? floor.reason : null,
    upgrades,
    action: describeAction(vuln, upgrades),
  };
}

/** Changes whenever anything the review was based on changes. */
export function triageContextHash(
  vuln: Vulnerability,
  rule: RuleTriage,
): string {
  // Labels carry EPSS decimals that move daily; points only move when it matters.
  return createHash('sha256')
    .update(
      JSON.stringify([
        vuln.vulnerabilityId,
        rule.priority,
        rule.factors.map((f) => [f.source, f.points]),
        rule.upgrades.map((u) => [u.packageName, u.from, u.to]),
      ]),
    )
    .digest('hex')
    .slice(0, 32);
}
