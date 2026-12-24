import { NotFoundException } from '@nestjs/common';
import { err, ok } from 'neverthrow';
import { TriageVulnerabilitiesUseCase } from './triageVulnerabilities.usecase';

describe('TriageVulnerabilitiesUseCase', () => {
  const service = { triage: jest.fn() };
  const useCase = new TriageVulnerabilitiesUseCase(service as any);
  const request = { companyId: 1, environmentId: 2, serviceId: 3, userId: 9 };

  it('returns the value on success', async () => {
    const value = { overview: null, reviewed: 0, remaining: 0, usage: null };
    service.triage.mockResolvedValue(ok(value));
    await expect(useCase.execute(request)).resolves.toBe(value);
    expect(service.triage).toHaveBeenCalledWith(1, 2, 3, 9);
  });

  it('throws the error on failure', async () => {
    service.triage.mockResolvedValue(err(new NotFoundException()));
    await expect(useCase.execute(request)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
