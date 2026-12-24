import { Injectable, Logger } from '@nestjs/common';
import { Service, TriagePriority } from '@aba/database';
import {
  ServiceVulnerabilityResult,
  VulnerabilityRepository,
} from '@/modules/service-package/repositories/vulnerability.repository';
import { VulnerabilityTriageRepository } from '@/modules/service-package/repositories/vulnerabilityTriage.repository';
import { AdvisoryEnrichmentService } from '@/modules/service-package/services/advisoryEnrichment.service';
import {
  installedKey,
  PackageFixes,
  RuleTriage,
  triageByRules,
  triageContextHash,
  TriageServiceContext,
} from '@/modules/service-package/helpers/triage';

export interface AiReview {
  priority: TriagePriority;
  reason: string;
  action: string;
  model: string;
  reviewedAt: Date;
}

export interface TriageResult extends Omit<RuleTriage, 'priority'> {
  /** What to act on: the AI-reviewed priority if current, else the rules'. */
  priority: TriagePriority;
  rulePriority: TriagePriority;
  /** null = not reviewed, or the review is out of date. */
  ai: AiReview | null;
  /** A review exists, but the finding or service settings changed since. */
  aiOutdated: boolean;
}

export interface TriagedVulnerability extends ServiceVulnerabilityResult {
  triage: TriageResult;
}

type TriageableService = Pick<Service, 'id' | 'networkZone' | 'criticality'>;

/** Combines stored findings, current service settings and AI reviews. */
@Injectable()
export class TriageService {
  private readonly logger = new Logger(TriageService.name);

  constructor(
    private readonly vulnerabilityRepository: VulnerabilityRepository,
    private readonly triageRepository: VulnerabilityTriageRepository,
    private readonly enrichment: AdvisoryEnrichmentService,
  ) {}

  /** Findings of a service, most urgent first. */
  async getTriaged(
    service: TriageableService,
    isProduction: boolean,
    filter: { severity?: string; search?: string } = {},
    options: { waitForEnrichment?: boolean } = {},
  ): Promise<{ data: TriagedVulnerability[]; total: number }> {
    const [found, reviews] = await Promise.all([
      this.vulnerabilityRepository.findByService(service.id, filter),
      this.triageRepository.findByService(service.id),
    ]);

    let findings = found.data;
    const missing = findings.filter((v) => v.enrichedAt === null);
    if (missing.length && options.waitForEnrichment) {
      await this.enrichMissing(missing);
      findings = (
        await this.vulnerabilityRepository.findByService(service.id, filter)
      ).data;
    } else if (missing.length) {
      // Rows stored with only an id fill in behind the scenes, so a slow
      // public source never blocks the page. They show up on the next load.
      void this.enrichMissing(missing).catch((error) =>
        this.logger.error('Background enrichment failed', error?.message),
      );
    }

    // Upgrade advice must not change with the page's filters.
    const all =
      filter.severity || filter.search
        ? (await this.vulnerabilityRepository.findByService(service.id)).data
        : findings;
    const packageFixes: PackageFixes = new Map();
    for (const pkg of all.flatMap((v) => v.affectedPackages)) {
      if (!pkg.fixedVersion) continue;
      const key = installedKey(pkg.packageName, pkg.packageVersion);
      packageFixes.set(key, [
        ...(packageFixes.get(key) ?? []),
        pkg.fixedVersion,
      ]);
    }

    const context: TriageServiceContext = {
      networkZone: service.networkZone,
      criticality: service.criticality,
      isProduction,
    };
    const reviewById = new Map(reviews.map((r) => [r.vulnerabilityId, r]));

    const data = findings.map((vuln): TriagedVulnerability => {
      const rule = triageByRules(
        vuln,
        vuln.affectedPackages,
        context,
        packageFixes,
      );
      const review = reviewById.get(vuln.id);
      const current =
        review && review.contextHash === triageContextHash(vuln, rule)
          ? review
          : null;
      return {
        ...vuln,
        triage: {
          ...rule,
          rulePriority: rule.priority,
          priority: current?.priority ?? rule.priority,
          ai: current && {
            priority: current.priority,
            reason: current.reason,
            action: current.action,
            model: current.model,
            reviewedAt: current.updatedAt,
          },
          aiOutdated: Boolean(review) && !current,
        },
      };
    });

    data.sort(
      (a, b) =>
        a.triage.priority.localeCompare(b.triage.priority) ||
        b.triage.score - a.triage.score,
    );
    return { data, total: data.length };
  }

  private async enrichMissing(
    rows: ServiceVulnerabilityResult[],
  ): Promise<void> {
    const enriched = await this.enrichment.enrich(
      rows.map((r) => r.vulnerabilityId),
    );
    for (const row of rows) {
      const result = enriched.get(row.vulnerabilityId);
      if (!result?.record) continue;
      await this.vulnerabilityRepository.applyEnrichment(
        row,
        result,
        row.affectedPackages[0]?.packageVersion ?? '0',
      );
    }
  }
}
