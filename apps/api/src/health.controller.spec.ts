import { Test } from '@nestjs/testing';
import { HealthController } from './health.controller';
import { PrismaService } from './prisma/prisma.service';
import { RedisService } from './redis/redis.service';

function makeReply() {
  const reply = { statusCode: 200, status: jest.fn() };
  reply.status.mockImplementation((code: number) => {
    reply.statusCode = code;
    return reply;
  });
  return reply as unknown as { statusCode: number; status: jest.Mock };
}

async function buildController(
  prismaOverride?: any,
  redisOverride?: any,
) {
  const prisma = prismaOverride ?? { $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]) };
  const redis = redisOverride ?? { ping: jest.fn().mockResolvedValue('PONG') };

  const m = await Test.createTestingModule({
    controllers: [HealthController],
    providers: [
      { provide: PrismaService, useValue: prisma },
      { provide: RedisService, useValue: redis },
    ],
  }).compile();
  return { controller: m.get(HealthController), prisma, redis };
}

describe('HealthController.live', () => {
  it('returns alive with uptime — never touches downstream', async () => {
    const { controller, prisma, redis } = await buildController();
    const result = controller.live();

    expect(result.code).toBe(0);
    expect(result.data.status).toBe('alive');
    expect(result.data.uptimeMs).toBeGreaterThanOrEqual(0);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(redis.ping).not.toHaveBeenCalled();
  });
});

describe('HealthController.ready', () => {
  it('returns 200 + ok when DB and Redis both respond', async () => {
    const { controller } = await buildController();
    const reply = makeReply();

    const result = await controller.ready(reply as any);

    expect(reply.status).not.toHaveBeenCalled();
    expect(result.code).toBe(0);
    expect(result.data.status).toBe('ok');
    expect(result.data.checks.db.status).toBe('ok');
    expect(result.data.checks.redis.status).toBe('ok');
    expect(result.data.checks.db.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('returns 503 + degraded when DB check throws', async () => {
    const { controller } = await buildController(
      { $queryRaw: jest.fn().mockRejectedValue(new Error('connection refused')) },
    );
    const reply = makeReply();

    const result = await controller.ready(reply as any);

    expect(reply.status).toHaveBeenCalledWith(503);
    expect(result.code).toBe(1);
    expect(result.data.status).toBe('degraded');
    expect(result.data.checks.db.status).toBe('down');
    expect(result.data.checks.db.error).toContain('connection refused');
    expect(result.data.checks.redis.status).toBe('ok');
  });

  it('returns 503 when Redis is down', async () => {
    const { controller } = await buildController(undefined, {
      ping: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    });
    const reply = makeReply();

    const result = await controller.ready(reply as any);

    expect(reply.status).toHaveBeenCalledWith(503);
    expect(result.data.checks.redis.status).toBe('down');
  });

  it('returns 503 when both are down (checks run in parallel)', async () => {
    const { controller } = await buildController(
      { $queryRaw: jest.fn().mockRejectedValue(new Error('db gone')) },
      { ping: jest.fn().mockRejectedValue(new Error('redis gone')) },
    );
    const reply = makeReply();

    const result = await controller.ready(reply as any);

    expect(reply.status).toHaveBeenCalledWith(503);
    expect(result.data.checks.db.status).toBe('down');
    expect(result.data.checks.redis.status).toBe('down');
  });

  it('times out a hanging DB query instead of blocking forever', async () => {
    jest.useFakeTimers();
    let rejectHang: ((err: Error) => void) | undefined;
    const hang = new Promise((_, reject) => {
      rejectHang = reject;
    });
    const { controller } = await buildController({ $queryRaw: jest.fn(() => hang) });
    const reply = makeReply();

    const pending = controller.ready(reply as any);
    // Advance past the 1500ms timeout
    jest.advanceTimersByTime(2000);
    const result = await pending;

    expect(result.data.checks.db.status).toBe('down');
    expect(result.data.checks.db.error).toContain('timed out');
    // Clean up the dangling promise so jest doesn't keep an open handle.
    rejectHang?.(new Error('teardown'));
    jest.useRealTimers();
  });
});

describe('HealthController.check (legacy /health)', () => {
  it('delegates to readiness so old callers get real status', async () => {
    const { controller } = await buildController();
    const reply = makeReply();

    const result = await controller.check(reply as any);

    expect(result.data.checks.db.status).toBe('ok');
    expect(result.data.checks.redis.status).toBe('ok');
  });

  it('legacy route returns 503 when downstream down', async () => {
    const { controller } = await buildController(
      { $queryRaw: jest.fn().mockRejectedValue(new Error('x')) },
    );
    const reply = makeReply();

    await controller.check(reply as any);

    expect(reply.status).toHaveBeenCalledWith(503);
  });
});
