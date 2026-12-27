import { getApiUrl } from "./getApiUrl.js";

const SERVER_RELAY_EVENTS = new Set(["PageView", "ViewContent", "AddToCart", "InitiateCheckout"]);

export const hasTrackingConsent = () => {
  if (typeof window === "undefined") return false;
  try {
    if (window.localStorage?.getItem("tracking_consent") === "denied") return false;
    if (typeof document !== "undefined" && document.cookie.includes("tracking_consent=denied")) return false;
  } catch {
    // ignore storage access errors
  }
  return true;
};

export const generateEventId = (eventName = "evt") => {
  const rand = typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${String(eventName).toLowerCase()}_${Date.now()}_${rand}`;
};

/**
 * Helper to safely track client-side Meta Pixel events with matching eventID
 * and optional server-side CAPI relay for deduplicated tracking.
 */
export const trackMetaPixelEvent = (eventName, data = {}, eventId = undefined, options = {}) => {
  if (typeof window === "undefined" || !hasTrackingConsent()) return null;

  const { sendServer = true } = options;
  const resolvedEventId = eventId || generateEventId(eventName);
  const payload = { ...data };

  if (payload.currency) {
    payload.currency = String(payload.currency).toUpperCase().trim();
  } else if (payload.value !== undefined) {
    payload.currency = "BDT";
  }

  if (payload.value !== undefined) {
    const val = Number(payload.value);
    payload.value = Number.isFinite(val) ? Number(val.toFixed(2)) : 0;
  }

  if (window.fbq) {
    try {
      window.fbq("track", eventName, payload, { eventID: resolvedEventId });
      if (process.env.NODE_ENV !== "production") {
        console.log(`[Meta Pixel Client Event]: ${eventName}`, { ...payload, eventID: resolvedEventId });
      }
    } catch (err) {
      if (process.env.NODE_ENV !== "production") {
        console.warn("[Meta Pixel Client Warning]:", err);
      }
    }
  }

  if (sendServer && SERVER_RELAY_EVENTS.has(eventName)) {
    try {
      fetch(`${getApiUrl()}/tracking/event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        keepalive: true,
        body: JSON.stringify({
          eventName,
          eventId: resolvedEventId,
          eventSourceUrl: window.location.href,
          customData: payload,
        }),
      }).catch(() => {});
    } catch {
      // ignore network errors
    }
  }

  return resolvedEventId;
};
