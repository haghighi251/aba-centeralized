import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { createResponse } from '@/shared/utils/createResponse';
import { HealthService } from '../services/health.service';

@ApiTags('Health')
@Controller('api/health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  /**
   * Liveness probe — target of the Docker/compose healthcheck. Always 200 while
   * the process is up; does not touch the DB on purpose (see HealthService).
   */
  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Liveness probe — the process is up and serving' })
  getHealth() {
    return createResponse(true, null, this.healthService.getLiveness());
  }

  /**
   * Readiness probe — 200 when dependencies (Postgres) are reachable, 503
   * otherwise. The thrown HttpException is formatted into the standard
   * { success, error, data } envelope by GlobalExceptionFilter.
   */
  @Get('ready')
  @ApiOperation({ summary: 'Readiness probe — dependencies are reachable' })
  async getReadiness() {
    const databaseReachable = await this.healthService.isDatabaseReachable();
    if (!databaseReachable) {
      throw new ServiceUnavailableException('database unreachable');
    }
    return createResponse(true, null, { database: 'up' });
  }
}
