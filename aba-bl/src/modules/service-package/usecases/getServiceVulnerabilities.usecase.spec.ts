import { NotFoundException } from '@nestjs/common';
import { GetServiceVulnerabilitiesUseCase } from './getServiceVulnerabilities.usecase';

describe('GetServiceVulnerabilitiesUseCase', () => {
  const triage = { getTriaged: jest.fn() };
  const environments = { findById: jest.fn() };
  const services = { findById: jest.fn() };
  const useCase = new GetServiceVulnerabilitiesUseCase(
    triage as any,
    environments as any,
    services as any,
  );
  const request = { companyId: 1, environmentId: 2, serviceId: 3, search: 'x' };

  it('triages with the environment’s production flag', async () => {
    const service = { id: 3, environmentId: 2 };
    environments.findById.mockResolvedValue({
      companyId: 1,
      isProduction: true,
    });
    services.findById.mockResolvedValue(service);
    triage.getTriaged.mockResolvedValue({ data: [], total: 0 });
    await expect(useCase.execute(request)).resolves.toEqual({
      data: [],
      total: 0,
    });
    expect(triage.getTriaged).toHaveBeenCalledWith(service, true, {
      severity: undefined,
      search: 'x',
    });
  });

  it.each([
    ['another company’s environment', { companyId: 9 }, { environmentId: 2 }],
    [
      'a service of another environment',
      { companyId: 1 },
      { environmentId: 9 },
    ],
    ['a missing service', { companyId: 1 }, null],
  ])('hides %s', async (_name, environment, service) => {
    environments.findById.mockResolvedValue(environment);
    services.findById.mockResolvedValue(service);
    await expect(useCase.execute(request)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(triage.getTriaged).not.toHaveBeenCalled();
  });
});
