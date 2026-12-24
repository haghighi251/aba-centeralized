import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import {
  EnrichedVuln,
  ExploitSignals,
  OsvVuln,
} from '@/modules/service-package/types/osv';
import { cveIdsOf } from '@/modules/service-package/helpers/advisory';

const OSV_VULN_URL = 'https://api.osv.dev/v1/vulns';
const EPSS_URL = 'https://api.first.org/data/v1/epss';
const KEV_URL =
  'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';

const OSV_CONCURRENCY = 8;
const EPSS_CHUNK = 50;
const RECORD_TTL_MS = 6 * 60 * 60 * 1000;
const KEV_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_CACHED_RECORDS = 5_000;

/**
 * Adds what OSV's batch query leaves out: the full advisory record, how likely
 * exploitation is (FIRST EPSS), and whether it is already happening (CISA KEV).
 *
 * All three are free public sources that need no key; only public advisory and
 * CVE ids are sent, never anything about the customer. Every source fails open:
 * an outage yields nulls ("unknown"), never a lost scan or a false "safe".
 */
@Injectable()
export class AdvisoryEnrichmentService {
  private readonly logger = new Logger(AdvisoryEnrichmentService.name);
  private readonly records = new Map<string, { at: number; record: OsvVuln }>();
  private kev: { at: number; dateAddedByCve: Map<string, string> } | null =
    null;

  async enrich(ids: string[]): Promise<Map<string, EnrichedVuln>> {
    const unique = [...new Set(ids)];
    const records = await this.fetchRecords(unique);

    const cvesById = new Map(
      unique.map((id) => [id, cveIdsOf(records.get(id) ?? { id })]),
    );
    const allCves = [...new Set([...cvesById.values()].flat())];
    const [epss, kev] = allCves.length
      ? await Promise.all([this.fetchEpss(allCves), this.fetchKev()])
      : [new Map<string, { score: number; percentile: number }>(), null];

    return new Map(
      unique.map((id) => [
        id,
        {
          id,
          record: records.get(id) ?? null,
          signals: this.signalsFor(cvesById.get(id)!, epss, kev),
        },
      ]),
    );
  }

  private signalsFor(
    cves: string[],
    epss: Map<string, { score: number; percentile: number }> | null,
    kev: Map<string, string> | null,
  ): ExploitSignals | null {
    if (!cves.length || (!epss && !kev)) return null;
    // Several CVEs can share one advisory; the most exploitable one decides.
    const best = cves
      .map((cve) => epss?.get(cve))
      .filter((e): e is { score: number; percentile: number } => Boolean(e))
      .sort((a, b) => b.score - a.score)[0];
    const kevDate = cves.map((cve) => kev?.get(cve)).find(Boolean);
    return {
      epssScore: best?.score ?? null,
      epssPercentile: best?.percentile ?? null,
      knownExploited: kev ? Boolean(kevDate) : null,
      kevDateAdded: kevDate ? new Date(kevDate) : null,
    };
  }

  private async fetchRecords(ids: string[]): Promise<Map<string, OsvVuln>> {
    const found = new Map<string, OsvVuln>();
    const queue: string[] = [];
    for (const id of ids) {
      const cached = this.records.get(id);
      if (cached && Date.now() - cached.at < RECORD_TTL_MS) {
        found.set(id, cached.record);
      } else {
        queue.push(id);
      }
    }

    let failed = 0;
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        try {
          const { data } = await axios.get<OsvVuln>(
            `${OSV_VULN_URL}/${encodeURIComponent(id)}`,
            { timeout: 15_000 },
          );
          found.set(id, data);
          this.remember(id, data);
        } catch {
          failed++;
        }
      }
    };
    await Promise.all(Array.from({ length: OSV_CONCURRENCY }, worker));
    if (failed) {
      this.logger.warn(`Could not fetch ${failed} OSV advisory record(s)`);
    }
    return found;
  }

  private remember(id: string, record: OsvVuln): void {
    this.records.delete(id);
    if (this.records.size >= MAX_CACHED_RECORDS) {
      this.records.delete(this.records.keys().next().value as string);
    }
    this.records.set(id, { at: Date.now(), record });
  }

  /** null = the source could not be reached at all. */
  private async fetchEpss(
    cves: string[],
  ): Promise<Map<string, { score: number; percentile: number }> | null> {
    const scores = new Map<string, { score: number; percentile: number }>();
    try {
      for (let i = 0; i < cves.length; i += EPSS_CHUNK) {
        const { data } = await axios.get<{
          data: { cve: string; epss: string; percentile: string }[];
        }>(EPSS_URL, {
          params: { cve: cves.slice(i, i + EPSS_CHUNK).join(',') },
          timeout: 15_000,
        });
        for (const row of data.data) {
          scores.set(row.cve, {
            score: Number(row.epss),
            percentile: Number(row.percentile),
          });
        }
      }
      return scores;
    } catch (error) {
      this.logger.warn(`EPSS lookup failed: ${(error as Error)?.message}`);
      return scores.size ? scores : null;
    }
  }

  private async fetchKev(): Promise<Map<string, string> | null> {
    if (this.kev && Date.now() - this.kev.at < KEV_TTL_MS) {
      return this.kev.dateAddedByCve;
    }
    try {
      const { data } = await axios.get<{
        vulnerabilities: { cveID: string; dateAdded: string }[];
      }>(KEV_URL, { timeout: 30_000 });
      this.kev = {
        at: Date.now(),
        dateAddedByCve: new Map(
          data.vulnerabilities.map((v) => [v.cveID, v.dateAdded]),
        ),
      };
    } catch (error) {
      this.logger.warn(
        `CISA KEV download failed: ${(error as Error)?.message}`,
      );
    }
    // After a failed refresh, an older catalog still beats "unknown".
    return this.kev?.dateAddedByCve ?? null;
  }
}
