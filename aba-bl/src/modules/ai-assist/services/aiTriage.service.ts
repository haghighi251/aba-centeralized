import {
  BadGatewayException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { err, ok, Result } from 'neverthrow';
import { ActivityEventType, AiAssistFeature } from '@aba/database';
import { EnvironmentRepository } from '@/modules/environment/repositories/environment.repository';
import { ServiceRepository } from '@/modules/service/repositories/service.repository';
import { TriageService } from '@/modules/service-package/services/triage.service';
import { VulnerabilityTriageRepository } from '@/modules/service-package/repositories/vulnerabilityTriage.repository';
import {
  clampAiPriority,
  priorityFloor,
  triageContextHash,
} from '@/modules/service-package/helpers/triage';
import { AnthropicClientService } from '@/modules/ai-assist/services/anthropicClient.service';
import { AiMeteringService } from '@/modules/ai-assist/services/aiMetering.service';
import { FEATURE_MODELS } from '@/modules/ai-assist/config/aiPricing';
import {
  buildTriagePrompt,
  nameRefs,
  TRIAGE_JSON_SCHEMA,
  TriageReply,
  TriageReplySchema,
} from '@/modules/ai-assist/prompts/triagePrompt';
import { extractJson } from '@/modules/ai-assist/prompts/prompts';
import { TriageVulnerabilitiesResult } from '@/modules/ai-assist/types/aiResults';
import { ActivityLogRepository } from '@/shared/repositories/activityLog.repository';

/** Findings per call: enough to see shared fixes, small enough to stay sharp. */
export const TRIAGE_BATCH_SIZE = 15;

/**
 * AI review on top of the rule-based triage. The model explains and may adjust
 * within limits; the evidence shown to customers always comes from our own
 * data, never from the model.
 */
@Injectable()
export class AiTriageService {
  private readonly logger = new Logger(AiTriageService.name);

  constructor(
    private readonly environmentRepository: EnvironmentRepository,
    private readonly serviceRepository: ServiceRepository,
    private readonly triageService: TriageService,
    private readonly triageRepository: VulnerabilityTriageRepository,
    private readonly anthropic: AnthropicClientService,
    private readonly metering: AiMeteringService,
    private readonly activityLog: ActivityLogRepository,
  ) {}

  async triage(
    companyId: number,
    environmentId: number,
    serviceId: number,
    userId: number | null,
  ): Promise<Result<TriageVulnerabilitiesResult, Error>> {
    const environment =
      await this.environmentRepository.findById(environmentId);
    if (!environment || environment.companyId !== companyId) {
      return err(new NotFoundException('Service not found.'));
    }
    const service = await this.serviceRepository.findById(serviceId);
    if (!service || service.environmentId !== environmentId) {
      return err(new NotFoundException('Service not found.'));
    }

    const { data } = await this.triageService.getTriaged(
      service,
      environment.isProduction,
      {},
      { waitForEnrichment: true },
    );
    const pending = data.filter((v) => v.triage.ai === null);
    const batch = pending.slice(0, TRIAGE_BATCH_SIZE);
    if (!batch.length) {
      return ok({ overview: null, reviewed: 0, remaining: 0, usage: null });
    }

    const { system, user } = buildTriagePrompt(service, environment, batch);
    const cfg = FEATURE_MODELS[AiAssistFeature.TRIAGE_VULNERABILITIES];
    await this.metering.reserve(
      companyId,
      this.metering.estimatePromptTokens(system, user) + cfg.maxOutputTokens,
    );

    const completion = await this.anthropic.complete({
      model: cfg.model,
      system,
      user,
      maxTokens: cfg.maxOutputTokens,
      effort: 'medium',
      jsonSchema: TRIAGE_JSON_SCHEMA,
      allowModelFallback: true,
    });
    // The tokens are spent whether or not the answer turns out usable.
    await this.metering.settle(
      companyId,
      AiAssistFeature.TRIAGE_VULNERABILITIES,
      completion.model,
      completion.inputTokens,
      completion.outputTokens,
      userId,
    );

    const reply = this.parseReply(completion.text, completion.stopReason);
    if (!reply) {
      return err(
        new BadGatewayException(
          'The AI review gave no usable answer. The rule-based priorities still apply; please try again.',
        ),
      );
    }

    const context = {
      networkZone: service.networkZone,
      criticality: service.criticality,
      isProduction: environment.isProduction,
    };
    const answers = new Map(reply.findings.map((f) => [f.ref, f]));
    const reviews = batch.flatMap((vuln, ref) => {
      const answer = answers.get(ref);
      if (!answer) return [];
      const rule = { ...vuln.triage, priority: vuln.triage.rulePriority };
      return [
        {
          serviceId,
          vulnerabilityId: vuln.id,
          rulePriority: rule.priority,
          priority: clampAiPriority(
            answer.priority,
            rule.priority,
            priorityFloor(vuln, context)?.priority ?? null,
          ),
          reason: nameRefs(answer.reason, batch),
          action: nameRefs(answer.action, batch),
          model: completion.model,
          contextHash: triageContextHash(vuln, rule),
        },
      ];
    });
    await this.triageRepository.saveMany(reviews);
    await this.activityLog.create({
      eventType: ActivityEventType.VULNERABILITIES_TRIAGED,
      actorUserId: userId,
      companyId,
      environmentId,
      serviceId,
      metadata: {
        model: completion.model,
        reviewed: reviews.length,
        changed: batch.flatMap((v) => {
          const review = reviews.find((r) => r.vulnerabilityId === v.id);
          return review && review.priority !== review.rulePriority
            ? [
                {
                  advisory: v.vulnerabilityId,
                  from: review.rulePriority,
                  to: review.priority,
                },
              ]
            : [];
        }),
      },
    });

    const status = await this.metering.getStatus(companyId);
    return ok({
      overview: nameRefs(reply.overview, batch),
      reviewed: reviews.length,
      remaining: pending.length - reviews.length,
      usage: {
        model: completion.model,
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
        remaining: status.remaining,
      },
    });
  }

  private parseReply(
    text: string,
    stopReason: string | null,
  ): TriageReply | null {
    if (stopReason !== 'end_turn') {
      this.logger.warn(`AI triage stopped with "${stopReason}"`);
      return null;
    }
    const parsed = TriageReplySchema.safeParse(extractJson(text));
    if (!parsed.success) {
      this.logger.warn('AI triage reply did not match the expected shape');
      return null;
    }
    return parsed.data;
  }
}
