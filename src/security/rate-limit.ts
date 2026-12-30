import { FlashError } from '../utils/errors.js';

export class RateLimiter {
  private timestamps: number[] = [];

  constructor(private getLimitPerMinute: () => number) {}

  check(): void {
    const limit = this.getLimitPerMinute();
    if (limit <= 0) return;
    const now = Date.now();
    const cutoff = now - 60_000;
    while (this.timestamps.length > 0 && this.timestamps[0] < cutoff) {
      this.timestamps.shift();
    }
    if (this.timestamps.length >= limit) {
      throw new FlashError('RATE_LIMITED', `Rate limit exceeded (${limit} tool calls/min)`, {
        recoverable: true,
        hint: 'Retry shortly or increase security.rateLimitPerMinute.',
      });
    }
    this.timestamps.push(now);
  }
}

export class Semaphore {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(private getMaxConcurrency: () => number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < Math.max(1, this.getMaxConcurrency())) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }
}
