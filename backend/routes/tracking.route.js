const express = require("express");
const { z } = require("zod");
const { sendMetaEvent } = require("../services/metaCapi.service");
const { createRateLimiter } = require("../middlewares/rateLimiter");

const router = express.Router();

const MAX_BODY_BYTES = 16 * 1024; // 16 KB
const trackingRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 60,
  maxBuckets: 2000,
  message: "Too many tracking requests",
});

const trackingEventSchema = z.object({
  eventName: z.enum(["PageView", "ViewContent", "AddToCart", "InitiateCheckout"]),
  eventId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
  eventSourceUrl: z.string().max(500).optional(),
  consent: z.boolean().optional(),
  customData: z
    .object({
      currency: z.string().max(10).optional(),
      value: z.number().finite().min(0).optional(),
      content_name: z.string().max(200).optional(),
      content_type: z.string().max(50).optional(),
      content_ids: z.array(z.string().max(64)).max(50).optional(),
      num_items: z.number().finite().min(0).optional(),
      contents: z
        .array(
          z.object({
            id: z.string().max(64),
            quantity: z.number().finite().min(1).max(1000),
            item_price: z.number().finite().min(0).optional(),
          })
        )
        .max(50)
        .optional(),
    })
    .optional()
    .default({}),
  userData: z
    .object({
      fbp: z.string().max(128).optional(),
      fbc: z.string().max(256).optional(),
    })
    .optional()
    .default({}),
});

router.post("/event", trackingRateLimiter, express.json({ limit: MAX_BODY_BYTES }), (req, res) => {
  const parsed = trackingEventSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid tracking event payload" });
  }

  const { eventName, eventId, eventSourceUrl, customData, userData } = parsed.data;

  // Dispatch asynchronously without blocking client response
  sendMetaEvent(
    eventName,
    {
      eventId,
      eventSourceUrl,
      customData,
      userData,
    },
    req
  ).catch(() => {});

  return res.status(202).json({ accepted: true });
});

module.exports = router;
module.exports.trackingRateLimiter = trackingRateLimiter;
module.exports.trackingEventSchema = trackingEventSchema;
module.exports._ipBuckets = trackingRateLimiter._buckets;
