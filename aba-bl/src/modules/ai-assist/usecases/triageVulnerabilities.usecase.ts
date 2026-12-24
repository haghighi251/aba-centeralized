import { Injectable } from '@nestjs/common';
import { UseCase } from '@/modules/shared/types/useCase';
import { AiTriageService } from '@/modules/ai-assist/services/aiTriage.service';
import { TriageVulnerabilitiesResult } from '@/modules/ai-assist/types/aiResults';

export interface TriageVulnerabilitiesRequest {
  companyId: number;
  environmentId: number;
  serviceId: number;
  userId: number | null;
}

@Injectable()
export class TriageVulnerabilitiesUseCase implements UseCase<
  TriageVulnerabilitiesRequest,
  TriageVulnerabilitiesResult
> {
  constructor(private readonly aiTriageService: AiTriageService) {}

  async execute(
    request: TriageVulnerabilitiesRequest,
  ): Promise<TriageVulnerabilitiesResult> {
    const result = await this.aiTriageService.triage(
      request.companyId,
      request.environmentId,
      request.serviceId,
      request.userId,
    );
    if (result.isErr()) throw result.error;
    return result.value;
  }
}
