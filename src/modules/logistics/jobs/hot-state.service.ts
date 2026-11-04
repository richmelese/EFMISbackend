import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import IORedis from 'ioredis';

@Injectable()
export class HotStateService implements OnModuleDestroy {
  private readonly logger = new Logger('HotState');
  private readonly redis: IORedis | null;
  private readonly memory = new Map<string, { value: string; expiresAt: number | null }>();

  constructor(config: ConfigService) {
    const url = config.get<string>('redisUrl');
    this.redis = url ? new IORedis(url, { lazyConnect: false, maxRetriesPerRequest: 2 }) : null;
    this.redis?.on('error', err => this.logger.warn(`Redis unavailable: ${err.message}`));
  }

  async onModuleDestroy() {
    this.redis?.disconnect();
  }

  async setJson(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
    const raw = JSON.stringify(value);
    if (this.redis) {
      try {
        if (ttlSeconds) await this.redis.set(key, raw, 'EX', ttlSeconds);
        else await this.redis.set(key, raw);
        return;
      } catch {  }
    }
    this.memory.set(key, { value: raw, expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : null });
  }

  async getJson<T>(key: string): Promise<T | null> {
    if (this.redis) {
      try {
        const v = await this.redis.get(key);
        return v ? (JSON.parse(v) as T) : null;
      } catch {  }
    }
    const m = this.memory.get(key);
    if (!m) return null;
    if (m.expiresAt && m.expiresAt < Date.now()) { this.memory.delete(key); return null; }
    return JSON.parse(m.value) as T;
  }

  async del(key: string): Promise<void> {
    if (this.redis) { try { await this.redis.del(key); } catch {  } }
    this.memory.delete(key);
  }

  async setOnce(key: string, ttlSeconds: number): Promise<boolean> {
    if (this.redis) {
      try { return (await this.redis.set(key, '1', 'EX', ttlSeconds, 'NX')) === 'OK'; } catch {  }
    }
    const existing = this.memory.get(key);
    if (existing && (!existing.expiresAt || existing.expiresAt > Date.now())) return false;
    this.memory.set(key, { value: '1', expiresAt: Date.now() + ttlSeconds * 1000 });
    return true;
  }

  get backend(): 'redis' | 'memory' {
    return this.redis ? 'redis' : 'memory';
  }
}
