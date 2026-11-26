import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { EventEmitter } from 'node:events';
import type Redis from 'ioredis';
import { RedisService } from '../redis/redis.service';

const CHANNEL = 'portal:announcements:invalidate';

@Injectable()
export class AnnouncementEvents implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AnnouncementEvents.name);
  private readonly local = new EventEmitter();
  private subscriber?: Redis;
  constructor(private readonly redis: RedisService) {
    this.local.setMaxListeners(0);
  }

  async onModuleInit() {
    this.subscriber = this.redis.duplicate();
    this.subscriber.on('error', () =>
      this.logger.warn('公告实时订阅暂不可用，客户端将补偿拉取'),
    );
    this.subscriber.on('message', (_channel, message) => {
      this.local.emit('change', message);
    });
    this.subscriber.on('ready', () => this.local.emit('change', '*'));
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.subscriber.subscribe(CHANNEL).catch(() => undefined),
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, 3000);
          timeout.unref();
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  async notify(userId = '*') {
    let timeout: NodeJS.Timeout | undefined;
    try {
      if (this.redis.status !== 'ready') throw new Error('Redis not ready');
      await Promise.race([
        this.redis.publish(CHANNEL, userId),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Publish timeout')),
            1500,
          );
          timeout.unref();
        }),
      ]);
    } catch {
      this.logger.warn('公告变更已保存，实时通知失败，等待客户端补偿拉取');
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  watch(userId: string, listener: () => void): () => void {
    const handler = (target: string) => {
      if (target === '*' || target === userId) listener();
    };
    this.local.on('change', handler);
    return () => this.local.off('change', handler);
  }

  async onModuleDestroy() {
    this.subscriber?.disconnect();
    this.local.removeAllListeners();
  }
}
