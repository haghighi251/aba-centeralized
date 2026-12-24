import Anthropic from '@anthropic-ai/sdk';
import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

export interface AiCompletionRequest {
  model: string;
  system: string;
  user: string;
  maxTokens: number;
  /** Thinking/token-spend depth. Lower = cheaper, less thinking overhead. */
  effort?: 'low' | 'medium' | 'high';
  /** Constrains the reply to JSON matching this schema. */
  jsonSchema?: Record<string, unknown>;
  /**
   * Security content can trip a model's safety filters even for defensive
   * work. When set, the API retries a declined request on a fallback model.
   */
  allowModelFallback?: boolean;
}

export interface AiCompletionResult {
  /** The model that actually answered (differs after a fallback). */
  model: string;
  text: string;
  inputTokens: number;
  outputTokens: number;
  stopReason: string | null;
}

/**
 * Thin wrapper over the official Anthropic SDK. Lazily constructs the client so
 * the module loads fine when `ANTHROPIC_API_KEY` is unset (AI simply reports
 * disabled). The SDK resolves the key from the environment on construction.
 */
@Injectable()
export class AnthropicClientService {
  private readonly logger = new Logger(AnthropicClientService.name);
  private client: Anthropic | null = null;

  isConfigured(): boolean {
    return Boolean(process.env.ANTHROPIC_API_KEY);
  }

  private getClient(): Anthropic {
    if (!this.client) {
      // Reads ANTHROPIC_API_KEY from the environment.
      this.client = new Anthropic();
    }
    return this.client;
  }

  async complete(req: AiCompletionRequest): Promise<AiCompletionResult> {
    const body: Anthropic.MessageCreateParamsNonStreaming = {
      model: req.model,
      max_tokens: req.maxTokens,
      system: req.system,
      messages: [{ role: 'user', content: req.user }],
    };
    if (req.effort || req.jsonSchema) {
      body.output_config = {
        ...(req.effort && { effort: req.effort }),
        ...(req.jsonSchema && {
          format: { type: 'json_schema' as const, schema: req.jsonSchema },
        }),
      };
    }

    const response = await this.send(body, req.allowModelFallback);

    let text = '';
    for (const block of response.content) {
      if (block.type === 'text') text += block.text;
    }

    return {
      model: response.model ?? req.model,
      text,
      inputTokens: response.usage?.input_tokens ?? 0,
      outputTokens: response.usage?.output_tokens ?? 0,
      stopReason: response.stop_reason ?? null,
    };
  }

  /**
   * A rejected key, missing credit or an outage is ours to fix, so customers
   * get a clear "unavailable" and the real reason goes to the server log.
   */
  private async send(
    body: Anthropic.MessageCreateParamsNonStreaming,
    allowModelFallback?: boolean,
  ) {
    try {
      return allowModelFallback
        ? await this.getClient().beta.messages.create({
            ...body,
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
          })
        : await this.getClient().messages.create(body);
    } catch (error) {
      this.logger.error(`Claude request failed: ${(error as Error).message}`);
      throw new ServiceUnavailableException(
        'AI assist is temporarily unavailable. Please try again later.',
      );
    }
  }
}
