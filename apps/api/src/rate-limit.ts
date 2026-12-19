import { AppError } from '@product-name/shared';
import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  timestamps: number[];
}

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly maxRequests: number;
  private readonly windowMs: number;

  public constructor(maxRequests: number, windowMs: number) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  public check(key: string, nowMs = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const cutoff = nowMs - this.windowMs;
    const bucket = this.buckets.get(key) ?? { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);

    if (bucket.timestamps.length >= this.maxRequests) {
      const oldest = bucket.timestamps[0] ?? nowMs;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      this.buckets.set(key, bucket);
      return { allowed: false, retryAfterSec };
    }

    bucket.timestamps.push(nowMs);
    this.buckets.set(key, bucket);
    return { allowed: true, retryAfterSec: 0 };
  }

  public reset(): void {
    this.buckets.clear();
  }
}

export function rateLimitMiddleware(
  limiter: RateLimiter,
  keyFn: (req: Request) => string,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    const result = limiter.check(keyFn(req));
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
      next(new AppError('RATE_LIMITED', 'Too many requests. Please try again later.'));
      return;
    }
    next();
  };
}
