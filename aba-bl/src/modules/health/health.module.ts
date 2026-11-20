import { Module } from '@nestjs/common';
import { HealthController } from './controllers/health.controller';
import { HealthService } from './services/health.service';

/**
 * Exposes GET /api/health (liveness) and GET /api/health/ready (readiness).
 * PrismaService is provided globally by PrismaModule (@Global), so it needs no
 * explicit import here.
 */
@Module({
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}
