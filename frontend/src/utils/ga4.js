import { hasTrackingConsent, normalizeMetaPhone } from "./metaPixel.js";

const PURCHASED_TX_PREFIX = "zayan_ga4_purchased_";
const purchasedTxIds = new Set();

/**
 * Builds Google GTM / Server-Side GTM / Enhanced Conversions `user_data`
 * in readable plain-text format (Manual Configuration) when consent is granted.
 */
export function buildGoogleUserData(contact) {
  if (typeof window === "undefined" || !hasTrackingConsent() || !contact || typeof contact !== "object") {
    return null;
  }

  const userData = {};
  const email = typeof contact.email === "string" ? contact.email.trim() : "";
  if (email && email.includes("@")) {
    userData.email = email;
  }

  const rawPhone = typeof contact.phone === "string" ? contact.phone.trim() : "";
  const phoneDigits = normalizeMetaPhone(rawPhone);
  if (phoneDigits) {
    userData.phone_number = `+${phoneDigits}`;
  } else if (rawPhone) {
    userData.phone_number = rawPhone;
  }

  const fullName = typeof (contact.fullName || contact.name) === "string" ? (contact.fullName || contact.name).trim() : "";
  const parts = fullName ? fullName.split(/\s+/).filter(Boolean) : [];
  const addr = {};
  if (parts[0]) addr.first_name = parts[0];
  if (parts.length > 1) addr.last_name = parts.slice(1).join(" ");

  const street = typeof contact.address === "string" ? contact.address.trim() : "";
  if (street) addr.street = street;

  const city = typeof contact.city === "string" ? contact.city.trim() : "";
  if (city) addr.city = city;

  if (Object.keys(addr).length > 0) {
    addr.country = "BD";
    userData.address = addr;
  }

  if (!userData.email && !userData.phone_number && !userData.address) {
    return null;
  }
  return userData;
}

function toMoney(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(2)) : 0;
}

function getEffectiveUnitPrice(product) {
  if (!product) return 0;
  const rawPrice = Number(product.price || 0);
  const disc = Number(product.discountPercentage || 0);
  if (disc > 0 && disc < 100 && product._fromCart !== true) {
    return toMoney(rawPrice * (1 - disc / 100));
  }
  return toMoney(rawPrice);
}

function getCategoryName(category) {
  if (!category) return "";
  if (typeof category === "string") return category;
  return String(category.name || category.slug || "");
}

export function buildGa4Item(product, { quantity = 1, size = "", color = "" } = {}) {
  const variant = [size || product?.size || "", color || product?.color || ""].filter(Boolean).join(" / ");
  const item = {
    item_id: String(product?._id || product?.productId || ""),
    item_name: String(product?.title || ""),
    price: getEffectiveUnitPrice(product),
    quantity: Math.max(1, Math.floor(Number(quantity || product?.quantity || 1))),
  };
  const cat = getCategoryName(product?.category);
  if (cat) item.item_category = cat;
  if (variant) item.item_variant = variant;
  return item;
}

function pushToDataLayer(payload) {
  if (typeof window === "undefined" || !hasTrackingConsent()) return false;
  window.dataLayer = window.dataLayer || [];
  if (payload && payload.ecommerce !== undefined && payload.ecommerce !== null) {
    // Clear previous ecommerce object per GA4 GTM specification to prevent stale item/value bleed
    window.dataLayer.push({ ecommerce: null });
  }
  window.dataLayer.push(payload);
  return true;
}

export function trackGa4PageView({ pagePath, pageLocation, pageTitle } = {}) {
  if (typeof window === "undefined" || !hasTrackingConsent()) return false;
  return pushToDataLayer({
    event: "page_view",
    page_path: pagePath || `${window.location.pathname}${window.location.search || ""}`,
    page_location: pageLocation || window.location.href,
    page_title: pageTitle || (typeof document !== "undefined" ? document.title : ""),
  });
}

export function trackGa4ViewItem(product) {
  if (!product || !product._id) return false;
  const item = buildGa4Item(product, { quantity: 1 });
  return pushToDataLayer({
    event: "view_item",
    ecommerce: {
      currency: "BDT",
      value: item.price,
      items: [item],
    },
  });
}

export function trackGa4AddToCart(product, { quantity = 1, size = "", color = "" } = {}) {
  if (!product || (!product._id && !product.productId)) return false;
  const item = buildGa4Item(product, { quantity, size, color });
  return pushToDataLayer({
    event: "add_to_cart",
    ecommerce: {
      currency: "BDT",
      value: toMoney(item.price * item.quantity),
      items: [item],
    },
  });
}

export function trackGa4BeginCheckout(items = [], totalValue = 0) {
  if (!Array.isArray(items) || items.length === 0) return false;
  const ga4Items = items.map((i) =>
    buildGa4Item({ ...i, _fromCart: true }, { quantity: i.quantity || 1, size: i.size || "", color: i.color || "" })
  );
  return pushToDataLayer({
    event: "begin_checkout",
    ecommerce: {
      currency: "BDT",
      value: toMoney(totalValue),
      items: ga4Items,
    },
  });
}

export function trackGa4AddPaymentInfo(items = [], totalValue = 0, contact = null, paymentType = "Cash on Delivery") {
  if (!Array.isArray(items) || items.length === 0 || typeof window === "undefined" || !hasTrackingConsent()) {
    return false;
  }
  const ga4Items = items.map((i) =>
    buildGa4Item({ ...i, _fromCart: true }, { quantity: i.quantity || 1, size: i.size || "", color: i.color || "" })
  );
  const userData = contact ? buildGoogleUserData(contact) : null;
  return pushToDataLayer({
    event: "add_payment_info",
    ecommerce: {
      currency: "BDT",
      value: toMoney(totalValue),
      payment_type: paymentType,
      items: ga4Items,
    },
    ...(userData ? { user_data: userData } : {}),
  });
}

export function trackGa4Purchase({ transactionId, value = 0, shipping = 0, items = [], contact = null } = {}) {
  const txId = transactionId ? String(transactionId).trim() : "";
  if (!txId || typeof window === "undefined" || !hasTrackingConsent()) return false;

  if (purchasedTxIds.has(txId)) return false;
  try {
    if (window.sessionStorage?.getItem(`${PURCHASED_TX_PREFIX}${txId}`) === "1") {
      purchasedTxIds.add(txId);
      return false;
    }
    window.sessionStorage?.setItem(`${PURCHASED_TX_PREFIX}${txId}`, "1");
  } catch {
    // ignore storage errors
  }
  purchasedTxIds.add(txId);

  const ga4Items = (Array.isArray(items) ? items : []).map((i) =>
    buildGa4Item({ ...i, _fromCart: true }, { quantity: i.quantity || 1, size: i.size || "", color: i.color || "" })
  );
  const userData = contact ? buildGoogleUserData(contact) : null;

  return pushToDataLayer({
    event: "purchase",
    ecommerce: {
      transaction_id: txId,
      currency: "BDT",
      value: toMoney(value),
      shipping: toMoney(shipping),
      items: ga4Items,
    },
    ...(userData ? { user_data: userData } : {}),
  });
}

export function _resetGa4TestState() {
  purchasedTxIds.clear();
}
