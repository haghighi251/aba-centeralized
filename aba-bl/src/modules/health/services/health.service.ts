import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/modules/shared/services/prisma/prisma.service';

/**
 * Health is an infrastructure concern (used by the container orchestrator /
 * reverse proxy), not a domain operation, so it intentionally stays lightweight
 * and does NOT go through the usecase + neverthrow-Result layering used for
 * business logic.
 */
@Injectable()
export class HealthService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Liveness: the process is up and able to answer HTTP. Deliberately checks no
   * external dependency — a transient DB outage must not make the orchestrator
   * kill and restart an otherwise-healthy process.
   */
  getLiveness(): { status: string; uptime: number; timestamp: string } {
    return {
      status: 'ok',
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Readiness: can the service actually serve traffic right now? Pings Postgres
   * with a trivial query. Returns false (never throws) so the controller decides
   * the HTTP status.
   */
  async isDatabaseReachable(): Promise<boolean> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }
}
