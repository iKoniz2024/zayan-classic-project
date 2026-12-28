const crypto = require("crypto");
const { getDB } = require("../config/db");
const { withCache } = require("../utils/cache");

const parsedTimeout = parseInt(process.env.META_API_TIMEOUT_MS, 10);
const META_API_TIMEOUT_MS = Number.isFinite(parsedTimeout) ? Math.min(Math.max(parsedTimeout, 1000), 30000) : 8000;
const parsedRetries = parseInt(process.env.META_MAX_RETRIES, 10);
const META_MAX_RETRIES = Number.isFinite(parsedRetries) ? Math.min(Math.max(parsedRetries, 0), 5) : 2;
const ALLOWED_CLIENT_CAPI_EVENTS = new Set(["PageView", "ViewContent", "AddToCart", "InitiateCheckout"]);

/**
 * SHA-256 hash helper required by Meta Conversions API
 */
const hashData = (data) => {
  if (!data || typeof data !== "string") return undefined;
  const cleaned = data.trim().toLowerCase();
  if (!cleaned) return undefined;
  return crypto.createHash("sha256").update(cleaned).digest("hex");
};

/**
 * Clean and normalize phone numbers (including Bangladesh local 01XXXXXXXXX -> 8801XXXXXXXXX)
 */
const normalizePhone = (phone) => {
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

const hashPhone = (phone) => {
  const normalized = normalizePhone(phone);
  if (!normalized) return undefined;
  return crypto.createHash("sha256").update(normalized).digest("hex");
};

const normalizeCity = (city) => {
  if (!city || typeof city !== "string") return "";
  return city.trim().toLowerCase().replace(/[\s\-'.]+/g, "");
};

const hashCity = (city) => {
  const normalized = normalizeCity(city);
  return hashData(normalized);
};

const normalizeCountry = (country) => {
  if (!country || typeof country !== "string") return "";
  const cleaned = country.trim().toLowerCase();
  if (cleaned === "bangladesh") return "bd";
  return /^[a-z]{2}$/.test(cleaned) ? cleaned : "";
};

const hashCountry = (country) => {
  const normalized = normalizeCountry(country);
  return hashData(normalized);
};

const hasTrackingConsent = (req) => {
  if (!req) return true;
  if (req.cookies?.tracking_consent === "denied") return false;
  if (req.headers?.["x-tracking-consent"] === "denied") return false;
  if (req.body?.consent === false) return false;
  return true;
};

const getPixelConfigs = async () => {
  const settings = await withCache("siteSettings", 300, async () => {
    const db = getDB();
    if (!db) return null;
    return await db.collection("settings").findOne({});
  });
  if (!settings) return [];

  const pixelConfigs = [];
  if (Array.isArray(settings.metaPixels) && settings.metaPixels.length > 0) {
    settings.metaPixels.forEach((item) => {
      const pid = (item.pixelId || "").trim();
      const token = (item.accessToken || "").trim();
      const testCode = (item.testEventCode || "").trim();
      if (pid && token) {
        pixelConfigs.push({ pixelId: pid, accessToken: token, testEventCode: testCode });
      }
    });
  }

  if (pixelConfigs.length === 0 && settings.metaPixelId && settings.metaAccessToken) {
    const topPids = settings.metaPixelId.split(",").map((id) => id.trim()).filter(Boolean);
    const topToken = settings.metaAccessToken.trim();
    const topTestCode = (settings.metaTestEventCode || "").trim();
    topPids.forEach((pid) => {
      pixelConfigs.push({ pixelId: pid, accessToken: topToken, testEventCode: topTestCode });
    });
  }

  return pixelConfigs;
};

const dispatchToMetaWithRetry = async (metaUrl, payload, pixelId, eventName) => {
  let lastError = null;

  for (let attempt = 0; attempt <= META_MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(metaUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(META_API_TIMEOUT_MS),
      });

      const resData = await res.json().catch(() => ({}));
      if (res.ok) {
        return { ok: true, eventsReceived: resData.events_received };
      }

      lastError = new Error(resData.error?.message || `HTTP ${res.status}`);
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        console.warn(`[Meta CAPI Warning] ${eventName} Pixel (${pixelId}) rejected (${res.status}):`, lastError.message);
        return { ok: false, status: res.status, error: lastError.message };
      }
    } catch (err) {
      lastError = err;
    }

    if (attempt < META_MAX_RETRIES) {
      await new Promise((r) => setTimeout(r, 300 * Math.pow(3, attempt)));
    }
  }

  console.error(`[Meta CAPI Error] ${eventName} Pixel (${pixelId}) failed after retries:`, lastError?.message);
  return { ok: false, error: lastError?.message || "Unknown error" };
};

/**
 * Generic server-side Meta CAPI event sender (PageView, ViewContent, AddToCart, InitiateCheckout, Purchase)
 */
const sendMetaEvent = async (eventName, { eventId, eventSourceUrl, customData = {}, userData = {} } = {}, req = {}) => {
  try {
    if (!hasTrackingConsent(req)) {
      return { skipped: true, reason: "consent_denied" };
    }

    const pixelConfigs = await getPixelConfigs();
    if (pixelConfigs.length === 0) {
      return { skipped: true, reason: "no_pixel_configs" };
    }

    const email = userData.email || req.user?.email || "";
    const phone = userData.phone || req.user?.phone || "";
    const name = userData.fullName || userData.name || "";
    const nameParts = name.trim().split(/\s+/).filter(Boolean);
    const firstName = nameParts[0] || "";
    const lastName = nameParts.slice(1).join(" ") || "";

    const userIp = req.ip || req.socket?.remoteAddress || "";
    const userAgent = req.headers?.["user-agent"] || "";
    const fbp = req.cookies?._fbp || userData.fbp || "";
    const fbc = req.cookies?._fbc || userData.fbc || "";

    const hashedEmail = hashData(email);
    const hashedPhone = hashPhone(phone);
    const hashedFn = hashData(firstName);
    const hashedLn = hashData(lastName);
    const hashedCt = hashCity(userData.city);
    const hashedCountry = hashCountry(userData.country);

    const eventTime = Math.floor(Date.now() / 1000);
    const resolvedEventId = eventId || `${String(eventName).toLowerCase()}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const sourceUrl = eventSourceUrl || req.headers?.referer || req.headers?.origin || "https://zayanclassic.com";
    const allowTestCode = process.env.NODE_ENV !== "production" || process.env.META_ENABLE_TEST_EVENTS === "true";

    const results = await Promise.all(
      pixelConfigs.map((config) => {
        const payload = {
          data: [
            {
              event_name: eventName,
              event_time: eventTime,
              event_id: resolvedEventId,
              action_source: "website",
              event_source_url: sourceUrl,
              user_data: {
                ...(hashedEmail ? { em: [hashedEmail] } : {}),
                ...(hashedPhone ? { ph: [hashedPhone] } : {}),
                ...(hashedFn ? { fn: [hashedFn] } : {}),
                ...(hashedLn ? { ln: [hashedLn] } : {}),
                ...(hashedCt ? { ct: [hashedCt] } : {}),
                ...(hashedCountry ? { country: [hashedCountry] } : {}),
                ...(fbp ? { fbp } : {}),
                ...(fbc ? { fbc } : {}),
                ...(userIp ? { client_ip_address: userIp } : {}),
                ...(userAgent ? { client_user_agent: userAgent } : {}),
              },
              ...(Object.keys(customData).length > 0 ? { custom_data: customData } : {}),
            },
          ],
          ...(allowTestCode && config.testEventCode ? { test_event_code: config.testEventCode } : {}),
          access_token: config.accessToken,
        };

        const metaUrl = `https://graph.facebook.com/v19.0/${config.pixelId}/events`;
        return dispatchToMetaWithRetry(metaUrl, payload, config.pixelId, eventName);
      })
    );

    return { sent: true, eventId: resolvedEventId, results };
  } catch (error) {
    console.error("[Meta CAPI Service Exception]:", error.message);
    return { sent: false, error: error.message };
  }
};

/**
 * Send server-side Purchase event to Meta Graph API
 */
const sendPurchaseEvent = async (order, req) => {
  const contents = (order.items || []).map((item) => ({
    id: String(item.productId || ""),
    quantity: Number(item.quantity || 1),
    item_price: Number(item.price || 0),
  }));

  return sendMetaEvent(
    "Purchase",
    {
      eventId: `order_${order._id || Date.now()}`,
      eventSourceUrl: req?.headers?.referer || req?.headers?.origin || "https://zayanclassic.com",
      userData: {
        email: order.shippingAddress?.email || order.guestEmail || "",
        phone: order.shippingAddress?.phone || order.guestPhone || "",
        fullName: order.shippingAddress?.fullName || order.shippingAddress?.name || "",
        city: order.shippingAddress?.city || "",
        country: order.shippingAddress?.country || "bd",
      },
      customData: {
        currency: "BDT",
        value: Number(order.totalPrice || order.subtotal || 0),
        content_type: "product",
        contents,
        num_items: contents.reduce((acc, curr) => acc + curr.quantity, 0),
      },
    },
    req
  );
};

/**
 * Admin-triggered diagnostic test event for Meta Conversions API.
 * Uses saved credentials from MongoDB and never exposes access tokens.
 */
const sendTestMetaEvent = async ({ pixelId = "", testEventCode = "" } = {}, req = {}) => {
  let pixelConfigs = await getPixelConfigs();
  const targetPid = typeof pixelId === "string" ? pixelId.trim() : "";
  if (targetPid) {
    pixelConfigs = pixelConfigs.filter((c) => c.pixelId === targetPid);
  }
  if (pixelConfigs.length === 0) {
    return {
      ok: false,
      status: 400,
      message: targetPid
        ? `Pixel ${targetPid} has no saved CAPI Access Token. Save your Pixel ID and Access Token first.`
        : "No Meta Pixel with a saved CAPI Access Token found. Save your Pixel ID and Access Token first.",
      results: [],
    };
  }

  const eventId = `test_capi_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const eventTime = Math.floor(Date.now() / 1000);
  const overrideTestCode = typeof testEventCode === "string" ? testEventCode.trim() : "";
  const userIp = req.ip || req.socket?.remoteAddress || "";
  const userAgent = req.headers?.["user-agent"] || "ZayanClassic-AdminTest/1.0";
  const sourceUrl = req.headers?.referer || req.headers?.origin || "https://zayanclassic.com";

  const results = await Promise.all(
    pixelConfigs.map(async (config) => {
      const effectiveTestCode = overrideTestCode || config.testEventCode || "";
      const payload = {
        data: [
          {
            event_name: "PageView",
            event_time: eventTime,
            event_id: eventId,
            action_source: "website",
            event_source_url: sourceUrl,
            user_data: {
              ...(userIp ? { client_ip_address: userIp } : {}),
              ...(userAgent ? { client_user_agent: userAgent } : {}),
            },
          },
        ],
        ...(effectiveTestCode ? { test_event_code: effectiveTestCode } : {}),
        access_token: config.accessToken,
      };
      const metaUrl = `https://graph.facebook.com/v19.0/${config.pixelId}/events`;
      const dispatchRes = await dispatchToMetaWithRetry(metaUrl, payload, config.pixelId, "PageView(Test)");
      return {
        pixelId: config.pixelId,
        ok: Boolean(dispatchRes.ok),
        ...(dispatchRes.eventsReceived !== undefined ? { eventsReceived: dispatchRes.eventsReceived } : {}),
        ...(dispatchRes.status !== undefined ? { status: dispatchRes.status } : {}),
        ...(dispatchRes.error ? { error: dispatchRes.error } : {}),
      };
    })
  );

  const allOk = results.every((r) => r.ok);
  const anyOk = results.some((r) => r.ok);
  return {
    ok: allOk,
    partial: !allOk && anyOk,
    eventId,
    message: allOk
      ? `Test event sent successfully (${results.length} pixel${results.length > 1 ? "s" : ""}).`
      : anyOk
      ? "Some pixels succeeded and some failed."
      : results[0]?.error || "Meta CAPI test event failed.",
    results,
  };
};

module.exports = {
  ALLOWED_CLIENT_CAPI_EVENTS,
  normalizePhone,
  normalizeCity,
  normalizeCountry,
  hashData,
  hashPhone,
  hashCity,
  hashCountry,
  sendMetaEvent,
  sendPurchaseEvent,
  sendTestMetaEvent,
};
