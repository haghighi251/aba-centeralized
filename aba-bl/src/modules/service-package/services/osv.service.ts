import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { Package } from '@aba/database';
import { OSV_ECOSYSTEM, OsvVuln } from '@/modules/service-package/types/osv';

export type { OsvVuln };

export interface PackageScanResult {
  package: Package;
  vulns: OsvVuln[];
}

@Injectable()
export class OsvService {
  private readonly logger = new Logger(OsvService.name);
  private readonly OSV_URL = 'https://api.osv.dev/v1/querybatch';

  /**
   * Which advisories affect these packages. OSV's batch endpoint returns ids
   * only; AdvisoryEnrichmentService fetches the details.
   */
  async queryBatch(packages: Package[]): Promise<PackageScanResult[]> {
    if (!packages.length) return [];

    const queries = packages.map((pkg) => ({
      package: {
        name: pkg.name,
        ecosystem: OSV_ECOSYSTEM[pkg.ecosystem] ?? 'other',
      },
      version: pkg.version,
    }));

    try {
      const { data } = await axios.post<{ results: { vulns?: OsvVuln[] }[] }>(
        this.OSV_URL,
        { queries },
        { timeout: 15_000 },
      );

      return packages.map((pkg, i) => ({
        package: pkg,
        vulns: data.results[i]?.vulns ?? [],
      }));
    } catch (error) {
      this.logger.error('OSV batch query failed', error?.message);
      // Return empty results so the upload still succeeds even if OSV is down
      return packages.map((pkg) => ({ package: pkg, vulns: [] }));
    }
  }
}
