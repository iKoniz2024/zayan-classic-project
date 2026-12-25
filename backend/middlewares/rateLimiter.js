/**
 * Bounded per-IP in-memory rate limiter relying on Express `req.ip`
 * (secured by `app.set("trust proxy", "loopback")`).
 * Uses Map insertion-order eviction of expired or oldest entries when saturated
 * so rotating abusive IPs cannot DoS new legitimate visitors.
 */
function createRateLimiter({
  windowMs = 60 * 1000,
  maxRequests = 60,
  maxBuckets = 2000,
  message = "Too many requests, please try again later",
} = {}) {
  const buckets = new Map();

  const cleanupExpired = () => {
    const now = Date.now();
    for (const [ip, bucket] of buckets.entries()) {
      if (!bucket || bucket.resetAt <= now) {
        buckets.delete(ip);
      }
    }
  };

  const timer = setInterval(cleanupExpired, windowMs);
  if (typeof timer.unref === "function") {
    timer.unref();
  }

  const middleware = (req, res, next) => {
    const clientIp = req.ip || req.socket?.remoteAddress || "unknown";
    const now = Date.now();
    let bucket = buckets.get(clientIp);

    if (!bucket || bucket.resetAt <= now) {
      if (!bucket && buckets.size >= maxBuckets) {
        cleanupExpired();
      }
      if (!bucket && buckets.size >= maxBuckets) {
        // Evict the oldest bucket in insertion order so new legitimate visitors are not globally blocked
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) {
          buckets.delete(oldestKey);
        }
      }
      bucket = { count: 1, resetAt: now + windowMs };
      buckets.set(clientIp, bucket);
      return next();
    }

    // Refresh insertion order on active bucket
    buckets.delete(clientIp);
    bucket.count += 1;
    buckets.set(clientIp, bucket);

    if (bucket.count > maxRequests) {
      return res.status(429).json({ message });
    }

    return next();
  };

  middleware._buckets = buckets;
  return middleware;
}

module.exports = { createRateLimiter };
