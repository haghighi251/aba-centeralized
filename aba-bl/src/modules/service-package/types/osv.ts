import { DependencyEcosystem } from '@aba/database';

export const OSV_ECOSYSTEM: Record<DependencyEcosystem, string> = {
  NPM: 'npm',
  PYPI: 'PyPI',
  MAVEN: 'Maven',
  RUBYGEMS: 'RubyGems',
  NUGET: 'NuGet',
  GO: 'Go',
  OTHER: 'other',
};

/**
 * An OSV record. POST /v1/querybatch returns only `id` and `modified`;
 * everything else comes from GET /v1/vulns/{id} (see AdvisoryEnrichmentService).
 */
export interface OsvVuln {
  id: string;
  summary?: string;
  details?: string;
  aliases?: string[];
  published?: string;
  /** `score` is a CVSS vector string, not a number. */
  severity?: { type: string; score: string }[];
  database_specific?: { severity?: string };
  affected?: {
    package?: { name: string; ecosystem: string };
    ranges?: {
      type: string;
      events: { introduced?: string; fixed?: string; last_affected?: string }[];
    }[];
  }[];
}

export interface ExploitSignals {
  /** null = EPSS has no score for it, or could not be reached. */
  epssScore: number | null;
  epssPercentile: number | null;
  /** null = the KEV catalog could not be checked. */
  knownExploited: boolean | null;
  kevDateAdded: Date | null;
}

export interface EnrichedVuln {
  id: string;
  /** null when the detail record could not be fetched; stored data is then kept. */
  record: OsvVuln | null;
  /** null when neither source could be checked for this advisory. */
  signals: ExploitSignals | null;
}
