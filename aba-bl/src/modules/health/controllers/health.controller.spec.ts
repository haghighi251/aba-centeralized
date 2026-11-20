import { Test, TestingModule } from '@nestjs/testing';
import { ServiceUnavailableException } from '@nestjs/common';
import { HealthController } from './health.controller';
import { HealthService } from '../services/health.service';

const mockHealthService = {
  getLiveness: jest.fn(),
  isDatabaseReachable: jest.fn(),
};

describe('HealthController', () => {
  let controller: HealthController;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [{ provide: HealthService, useValue: mockHealthService }],
    }).compile();

    controller = module.get<HealthController>(HealthController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('getHealth (liveness)', () => {
    it('returns a success envelope wrapping the liveness payload', () => {
      const liveness = { status: 'ok', uptime: 12, timestamp: '2026-01-01T00:00:00.000Z' };
      mockHealthService.getLiveness.mockReturnValue(liveness);

      const result = controller.getHealth();

      expect(mockHealthService.getLiveness).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ success: true, error: null, data: liveness });
    });

    it('does not check the database for liveness', () => {
      mockHealthService.getLiveness.mockReturnValue({ status: 'ok', uptime: 1, timestamp: 't' });

      controller.getHealth();

      expect(mockHealthService.isDatabaseReachable).not.toHaveBeenCalled();
    });
  });

  describe('getReadiness', () => {
    it('returns a success envelope when the database is reachable', async () => {
      mockHealthService.isDatabaseReachable.mockResolvedValue(true);

      const result = await controller.getReadiness();

      expect(result).toEqual({ success: true, error: null, data: { database: 'up' } });
    });

    it('throws ServiceUnavailableException when the database is unreachable', async () => {
      mockHealthService.isDatabaseReachable.mockResolvedValue(false);

      await expect(controller.getReadiness()).rejects.toThrow(ServiceUnavailableException);
      await expect(controller.getReadiness()).rejects.toThrow('database unreachable');
    });
  });
});
