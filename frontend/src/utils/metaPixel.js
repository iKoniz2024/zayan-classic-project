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

export const normalizeMetaPhone = (phone) => {
  if (!phone || typeof phone !== "string") return "";
  let cleaned = phone.replace(/\D/g, "");
  if (!cleaned) return "";
  if (/^01\d{9}$/.test(cleaned)) {
    cleaned = `88${cleaned}`;
  } else if (/^1\d{9}$/.test(cleaned)) {
    cleaned = `880${cleaned}`;
  }
  return cleaned;
};

export const normalizeMetaCity = (city) => {
  if (!city || typeof city !== "string") return "";
  return city.trim().toLowerCase().replace(/[\s\-'.]+/g, "");
};

/**
 * Builds Meta Pixel Advanced Matching parameters using only permitted identifiers
 * when valid tracking consent is granted. Never logs or exposes raw PII.
 */
export const buildMetaAdvancedMatching = (user) => {
  if (typeof window === "undefined" || !hasTrackingConsent() || !user || typeof user !== "object") {
    return null;
  }

  const am = {};
  const email = typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  if (email && email.includes("@")) {
    am.em = email;
  }

  const phone = normalizeMetaPhone(user.phone || "");
  if (phone) {
    am.ph = phone;
  }

  const fullName = typeof (user.fullName || user.name) === "string" ? (user.fullName || user.name).trim().toLowerCase() : "";
  if (fullName) {
    const parts = fullName.split(/\s+/).filter(Boolean);
    if (parts[0]) am.fn = parts[0];
    if (parts.length > 1) am.ln = parts.slice(1).join(" ");
  }

  const city = normalizeMetaCity(user.city || "");
  if (city) {
    am.ct = city;
  }

  const extId = user._id || user.id;
  if (extId) {
    am.external_id = String(extId).trim();
  }

  if (Object.keys(am).length === 0) {
    return null;
  }

  const rawCountry = typeof user.country === "string" ? user.country.trim().toLowerCase() : "";
  am.country = rawCountry === "bangladesh" ? "bd" : (/^[a-z]{2}$/.test(rawCountry) ? rawCountry : "bd");

  return am;
};

let lastGuestAmSig = "";

/**
 * Updates browser Meta Pixel Advanced Matching for guest checkout when consent is granted,
 * without re-firing PageView or creating duplicate Pixel instances.
 */
export const applyMetaGuestAdvancedMatching = (user) => {
  if (typeof window === "undefined" || !hasTrackingConsent() || !window.fbq) return false;
  const pixelIds = Array.isArray(window.__zayanMetaPixelIds) ? window.__zayanMetaPixelIds : [];
  if (pixelIds.length === 0) return false;

  const am = buildMetaAdvancedMatching(user);
  if (!am) return false;

  const sig = `${pixelIds.join(",")}::${JSON.stringify(am)}`;
  if (sig === lastGuestAmSig) return false;
  lastGuestAmSig = sig;

  pixelIds.forEach((id) => {
    try {
      window.fbq("init", id, am);
    } catch {
      // ignore fbq init errors
    }
  });
  return true;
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
