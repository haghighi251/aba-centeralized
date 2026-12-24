import { Injectable, NotFoundException } from '@nestjs/common';
import { UseCase } from '@/modules/shared/types/useCase';
import {
  TriagedVulnerability,
  TriageService,
} from '@/modules/service-package/services/triage.service';
import { EnvironmentRepository } from '@/modules/environment/repositories/environment.repository';
import { ServiceRepository } from '@/modules/service/repositories/service.repository';

interface Request {
  companyId: number;
  environmentId: number;
  serviceId: number;
  severity?: string;
  search?: string;
}

@Injectable()
export class GetServiceVulnerabilitiesUseCase implements UseCase<
  Request,
  { data: TriagedVulnerability[]; total: number }
> {
  constructor(
    private readonly triageService: TriageService,
    private readonly environmentRepository: EnvironmentRepository,
    private readonly serviceRepository: ServiceRepository,
  ) {}

  async execute(
    request: Request,
  ): Promise<{ data: TriagedVulnerability[]; total: number }> {
    const { companyId, environmentId, serviceId, severity, search } = request;

    const environment =
      await this.environmentRepository.findById(environmentId);
    if (!environment || environment.companyId !== companyId) {
      throw new NotFoundException('Service or environment not found.');
    }
    const service = await this.serviceRepository.findById(serviceId);
    if (!service || service.environmentId !== environmentId) {
      throw new NotFoundException('Service or environment not found.');
    }

    return this.triageService.getTriaged(service, environment.isProduction, {
      severity,
      search,
    });
  }
}
