/**
 * Simple in-memory sliding window rate limiter.
 * Not shared across serverless instances — good enough for basic abuse prevention.
 */

const windows = new Map<string, Map<string, number[]>>();

export function rateLimit(
  key: string,
  identifier: string,
  maxRequests: number,
  windowMs: number,
): { blocked: boolean; remaining: number } {
  if (!windows.has(key)) {
    windows.set(key, new Map());
  }
  const bucket = windows.get(key)!;

  const now = Date.now();
  const cutoff = now - windowMs;

  const timestamps = (bucket.get(identifier) || []).filter(t => t > cutoff);
  timestamps.push(now);
  bucket.set(identifier, timestamps);

  // Periodic cleanup: if bucket is large, prune stale entries
  if (bucket.size > 10000) {
    for (const [id, ts] of bucket) {
      const fresh = ts.filter(t => t > cutoff);
      if (fresh.length === 0) bucket.delete(id);
      else bucket.set(id, fresh);
    }
  }

  const blocked = timestamps.length > maxRequests;
  return { blocked, remaining: Math.max(0, maxRequests - timestamps.length) };
}
