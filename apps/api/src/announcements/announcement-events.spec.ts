import { ConfigService } from '@nestjs/config';
import { RedisService } from '../redis/redis.service';
import { AnnouncementEvents } from './announcement-events.service';

const suite = process.env.TEST_ANNOUNCEMENTS_REDIS_PORT
  ? describe
  : describe.skip;
suite('announcement invalidations across API replicas on Redis', () => {
  it('broadcasts publishing, isolates reads by user ID and cleans up subscribers', async () => {
    const config = new ConfigService({
      REDIS_HOST: '127.0.0.1',
      REDIS_PORT: Number(process.env.TEST_ANNOUNCEMENTS_REDIS_PORT),
    });
    const redis1 = new RedisService(config),
      redis2 = new RedisService(config);
    const first = new AnnouncementEvents(redis1),
      second = new AnnouncementEvents(redis2);
    await Promise.all([first.onModuleInit(), second.onModuleInit()]);
    const a = jest.fn(),
      b = jest.fn();
    const stopA = second.watch('alice', a),
      stopB = second.watch('bob', b);
    const received = new Promise<void>((resolve) => {
      const off = second.watch('alice', () => {
        off();
        resolve();
      });
    });
    await first.notify('alice');
    await received;
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    const broadcast = new Promise<void>((resolve) => {
      const off = second.watch('bob', () => {
        off();
        resolve();
      });
    });
    await first.notify();
    await broadcast;
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(1);
    stopA();
    stopB();
    await Promise.all([first.onModuleDestroy(), second.onModuleDestroy()]);
    await Promise.all([redis1.quit(), redis2.quit()]);
  });
});

describe('announcement push degradation', () => {
  it('does not block durable reads when Redis is disconnected', async () => {
    const redis = { status: 'end', publish: jest.fn() };
    await expect(new AnnouncementEvents(redis as never).notify('user')).resolves.toBeUndefined();
    expect(redis.publish).not.toHaveBeenCalled();
  });
  it('bounds a stalled publish rather than hanging a saved read indefinitely', async () => {
    jest.useFakeTimers();
    try {
      const redis = { status: 'ready', publish: jest.fn(() => new Promise(() => undefined)) };
      const pending = new AnnouncementEvents(redis as never).notify('user');
      await jest.advanceTimersByTimeAsync(1501);
      await expect(pending).resolves.toBeUndefined();
    } finally { jest.useRealTimers(); }
  });
});
