const PRIVATE_PREFIXES = [
  "/api/auth",
  "/api/users",
  "/api/cart",
  "/api/orders",
  "/api/tracking",
];

/**
 * Sets appropriate Cache-Control headers:
 * - Never caches admin, auth, cart, checkout, order, tracking, or authenticated responses.
 * - Configures short browser + CDN SWR caching for public GET catalog/settings endpoints.
 */
const cacheControlMiddleware = (req, res, next) => {
  const path = req.path || "";

  // Never cache mutations, private routes, or authenticated requests
  const isPrivateRoute = PRIVATE_PREFIXES.some((prefix) => path.startsWith(prefix));
  const isAuthenticated = Boolean(req.cookies?.accessToken || req.headers?.authorization);

  if (req.method !== "GET" || isPrivateRoute || isAuthenticated) {
    res.setHeader("Cache-Control", "no-store, private");
    return next();
  }

  if (path.startsWith("/api/products")) {
    res.setHeader("Cache-Control", "public, max-age=60, s-maxage=300, stale-while-revalidate=600");
  } else if (path.startsWith("/api/categories") || path.startsWith("/api/banners")) {
    res.setHeader("Cache-Control", "public, max-age=120, s-maxage=300, stale-while-revalidate=600");
  } else {
    // Do not cache /api/settings or any other uncategorized endpoint
    res.setHeader("Cache-Control", "no-store, private");
  }

  return next();
};

module.exports = { cacheControlMiddleware };
