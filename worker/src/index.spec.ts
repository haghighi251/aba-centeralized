import request from 'supertest';

// Importing the app starts it, so every outside connection is mocked.
jest.mock('dotenv', () => ({ __esModule: true, default: { config: jest.fn() } }));
jest.mock('@/infrastructure/database/prisma', () => ({
  prisma: {
    // Never resolves: the HTTP app is testable without opening a port.
    $connect: jest.fn(() => new Promise(() => undefined)),
    $disconnect: jest.fn(),
  },
}));
jest.mock('@/infrastructure/kafka/kafkaClient', () => ({ disconnectKafkaProducer: jest.fn() }));
jest.mock('@/infrastructure/kafka/consumers/packageScanConsumer', () => ({}));
jest.mock('@/infrastructure/kafka/consumers/vulnerabilityNotificationPendingConsumer', () => ({}));
jest.mock('@/infrastructure/kafka/consumers/testScheduledConsumer', () => ({}));
jest.mock('@/infrastructure/scheduler/notificationDigestScheduler', () => ({}));
jest.mock('@/infrastructure/http/routes/company', () => ({
  __esModule: true,
  default: (_req: unknown, _res: unknown, next: (e: Error) => void) =>
    next(Object.assign(new Error('Test error'), { status: 400 })),
}));
jest.mock('@/infrastructure/http/routes/notificationSweep', () => ({
  __esModule: true,
  default: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
// Request logging stays real: a missing logging module must fail this suite.
jest.mock('morgan', () => () => (_req: unknown, _res: unknown, next: () => void) => next());

import app from './index';

describe('Worker HTTP app', () => {
  it('reports healthy', async () => {
    const response = await request(app).get('/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, service: 'worker', status: 'ok' });
  });

  it('points callers of / to a valid endpoint', async () => {
    const response = await request(app).get('/');
    expect(response.body).toEqual({ success: false, error: 'Please use a valid endpoint.' });
  });

  it('returns 404 for unknown URLs', async () => {
    expect((await request(app).get('/v1/wrong/url')).status).toBe(404);
  });

  it('turns route errors into the standard response', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await request(app).get('/company');
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ success: false, error: 'Test error' });
    log.mockRestore();
  });
});
