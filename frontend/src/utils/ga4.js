import { hasTrackingConsent } from "./metaPixel.js";

const PURCHASED_TX_PREFIX = "zayan_ga4_purchased_";
const purchasedTxIds = new Set();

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

export function trackGa4Purchase({ transactionId, value = 0, shipping = 0, items = [] } = {}) {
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

  return pushToDataLayer({
    event: "purchase",
    ecommerce: {
      transaction_id: txId,
      currency: "BDT",
      value: toMoney(value),
      shipping: toMoney(shipping),
      items: ga4Items,
    },
  });
}

export function _resetGa4TestState() {
  purchasedTxIds.clear();
}
