export function getApiUrl() {
  if (typeof window === "undefined") {
    // Server side: Force 127.0.0.1 to avoid Node.js 18+ IPv6 (::1) 3-second DNS connection fallback timeout
    let serverUrl =
      process.env.INTERNAL_API_URL ||
      process.env.NEXT_PUBLIC_API_URL ||
      "http://127.0.0.1:5000/api";
    serverUrl = serverUrl.replace("localhost", "127.0.0.1").trim().replace(/\/+$/, "");
    if (!serverUrl.endsWith("/api")) {
      serverUrl += "/api";
    }
    return serverUrl;
  }

  // Client side (browser)
  if (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") {
    return "http://localhost:5000/api";
  }

  let clientUrl = process.env.NEXT_PUBLIC_API_URL;

  // If in production browser but NEXT_PUBLIC_API_URL was set to localhost, ignore localhost!
  if (!clientUrl || clientUrl.includes("localhost") || clientUrl.includes("127.0.0.1")) {
    clientUrl = window.location.origin + "/api";
  }

  clientUrl = clientUrl.trim().replace(/\/+$/, "");

  if (!clientUrl.endsWith("/api")) {
    clientUrl += "/api";
  }

  return clientUrl;
}

/**
 * Returns the public browser-facing API URL even when called during SSR (e.g. generateMetadata).
 * Never returns 127.0.0.1 or localhost in production.
 */
export function getPublicApiUrl() {
  if (typeof window !== "undefined") {
    return getApiUrl();
  }

  let publicUrl = (process.env.NEXT_PUBLIC_API_URL || "").trim();
  if (!publicUrl || publicUrl.includes("localhost") || publicUrl.includes("127.0.0.1")) {
    if (process.env.NODE_ENV === "production") {
      const siteOrigin = (process.env.NEXT_PUBLIC_SITE_URL || "https://zayanclassic.com").trim().replace(/\/+$/, "");
      return `${siteOrigin}/api`;
    }
    return "http://localhost:5000/api";
  }

  publicUrl = publicUrl.replace(/\/+$/, "");
  if (!publicUrl.endsWith("/api")) {
    publicUrl += "/api";
  }
  return publicUrl;
}
