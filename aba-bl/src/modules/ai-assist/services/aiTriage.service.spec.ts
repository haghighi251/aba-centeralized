import { BadGatewayException, NotFoundException } from '@nestjs/common';
import { AiTriageService, TRIAGE_BATCH_SIZE } from './aiTriage.service';

// The real client needs the SDK; only its interface matters here.
jest.mock('@/modules/ai-assist/services/anthropicClient.service', () => ({
  AnthropicClientService: class {},
}));

const environment = {
  id: 2,
  companyId: 1,
  type: 'PRODUCTION',
  isProduction: true,
};
const service = {
  id: 3,
  environmentId: 2,
  name: 'API',
  type: 'MICROSERVICE',
  description: null,
  networkZone: 'PUBLIC',
  criticality: 'MEDIUM',
};
const finding = (id: string, over: any = {}, triage: any = {}) => ({
  id,
  vulnerabilityId: `GHSA-${id}`,
  packageName: 'thing',
  cveIds: [],
  details: null,
  knownExploited: false,
  ...over,
  triage: {
    score: 40,
    priority: 'P3',
    rulePriority: 'P3',
    factors: [],
    upgrades: [],
    floorReason: null,
    ai: null,
    ...triage,
  },
});
const answer = (ref: number, priority = 'P3') => ({
  ref,
  priority,
  reason: 'why',
  action: 'do',
});

describe('AiTriageService', () => {
  const environments = { findById: jest.fn() };
  const services = { findById: jest.fn() };
  const triage = { getTriaged: jest.fn() };
  const triages = { saveMany: jest.fn() };
  const anthropic = { complete: jest.fn() };
  const metering = {
    estimatePromptTokens: jest.fn(),
    reserve: jest.fn(),
    settle: jest.fn(),
    getStatus: jest.fn(),
  };
  const activity = { create: jest.fn() };
  const ai = new AiTriageService(
    environments as any,
    services as any,
    triage as any,
    triages as any,
    anthropic as any,
    metering as any,
    activity as any,
  );
  const reply = (findings: unknown[], stopReason = 'end_turn') =>
    anthropic.complete.mockResolvedValue({
      model: 'claude-opus-5-6',
      text: JSON.stringify({ overview: 'Start here', findings }),
      inputTokens: 100,
      outputTokens: 50,
      stopReason,
    });
  const run = () => ai.triage(1, 2, 3, 9);

  beforeEach(() => {
    jest.spyOn((ai as any).logger, 'warn').mockImplementation(() => undefined);
    environments.findById.mockResolvedValue(environment);
    services.findById.mockResolvedValue(service);
    metering.estimatePromptTokens.mockReturnValue(500);
    metering.getStatus.mockResolvedValue({ remaining: 1000 });
  });

  it('stores reviews and reports what is left', async () => {
    triage.getTriaged.mockResolvedValue({ data: [finding('a'), finding('b')] });
    reply([answer(0, 'P2')]);
    const result = await run();
    expect(result._unsafeUnwrap()).toMatchObject({
      overview: 'Start here',
      reviewed: 1,
      remaining: 1,
      usage: { remaining: 1000 },
    });
    expect(triages.saveMany).toHaveBeenCalledWith([
      expect.objectContaining({
        vulnerabilityId: 'a',
        rulePriority: 'P3',
        priority: 'P2',
      }),
    ]);
    expect(activity.create).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'VULNERABILITIES_TRIAGED',
        metadata: expect.objectContaining({
          changed: [{ advisory: 'GHSA-a', from: 'P3', to: 'P2' }],
        }),
      }),
    );
  });

  it('never lets the AI bury an exploited finding', async () => {
    triage.getTriaged.mockResolvedValue({
      data: [
        finding(
          'a',
          { knownExploited: true },
          { priority: 'P1', rulePriority: 'P1' },
        ),
      ],
    });
    reply([answer(0, 'P4')]);
    await run();
    expect(triages.saveMany).toHaveBeenCalledWith([
      expect.objectContaining({ priority: 'P1' }),
    ]);
  });

  it('ignores findings the model made up', async () => {
    triage.getTriaged.mockResolvedValue({ data: [finding('a')] });
    reply([answer(0), answer(7)]);
    await run();
    expect(triages.saveMany.mock.calls[0][0]).toHaveLength(1);
  });

  it('sends only findings without a current review, capped per call', async () => {
    const pending = Array.from({ length: TRIAGE_BATCH_SIZE + 3 }, (_, i) =>
      finding(`n${i}`),
    );
    triage.getTriaged.mockResolvedValue({
      data: [finding('done', {}, { ai: { reason: 'x' } }), ...pending],
    });
    reply(pending.slice(0, TRIAGE_BATCH_SIZE).map((_, i) => answer(i)));
    expect((await run())._unsafeUnwrap().remaining).toBe(3);
    const sent = JSON.parse(anthropic.complete.mock.calls[0][0].user).findings;
    expect(sent).toHaveLength(TRIAGE_BATCH_SIZE);
    expect(sent[0].advisory).toBe('GHSA-n0');
  });

  it('makes no paid call when everything is reviewed', async () => {
    triage.getTriaged.mockResolvedValue({
      data: [finding('a', {}, { ai: {} })],
    });
    expect((await run())._unsafeUnwrap()).toEqual({
      overview: null,
      reviewed: 0,
      remaining: 0,
      usage: null,
    });
    expect(metering.reserve).not.toHaveBeenCalled();
    expect(anthropic.complete).not.toHaveBeenCalled();
  });

  it('does not call the AI when the allowance is exhausted', async () => {
    triage.getTriaged.mockResolvedValue({ data: [finding('a')] });
    metering.reserve.mockRejectedValueOnce(new Error('402'));
    await expect(run()).rejects.toThrow('402');
    expect(anthropic.complete).not.toHaveBeenCalled();
  });

  it.each([
    ['a refusal', [answer(0)], 'refusal'],
    ['a cut-off answer', [answer(0)], 'max_tokens'],
    ['a schema failure', [answer(0)], 'schema_enforcement_failed'],
    ['the wrong shape', [{ ref: 0 }], 'end_turn'],
  ])(
    'stores nothing but still records the cost after %s',
    async (_n, findings, stop) => {
      triage.getTriaged.mockResolvedValue({ data: [finding('a')] });
      reply(findings, stop);
      expect((await run())._unsafeUnwrapErr()).toBeInstanceOf(
        BadGatewayException,
      );
      expect(metering.settle).toHaveBeenCalledTimes(1);
      expect(triages.saveMany).not.toHaveBeenCalled();
    },
  );

  it('hides services of other companies', async () => {
    environments.findById.mockResolvedValue({ ...environment, companyId: 99 });
    expect((await run())._unsafeUnwrapErr()).toBeInstanceOf(NotFoundException);
    environments.findById.mockResolvedValue(environment);
    services.findById.mockResolvedValue({ ...service, environmentId: 99 });
    expect((await run())._unsafeUnwrapErr()).toBeInstanceOf(NotFoundException);
  });
});
