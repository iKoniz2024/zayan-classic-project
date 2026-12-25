const express = require("express");

const {
    createOrder,
    createGuestOrder,
    getMyOrders,
    getAllOrders,
    getSingleOrder,
    trackOrder,
    updateOrderStatus,
    cancelOrder,
    sendInvoice,
    getDashboardStats,
    deleteOrder,
} = require("../controllers/orders.controller");

const validate = require("../middlewares/validate");
const verifyToken = require("../middlewares/verifyToken");
const verifyAdmin = require("../middlewares/verifyAdmin");
const { createRateLimiter } = require("../middlewares/rateLimiter");

const {
    createOrderSchema,
    createGuestOrderSchema,
    updateOrderStatusSchema,
    trackOrderSchema
} = require("../validations/orders.validation");

const guestOrderLimiter = createRateLimiter({ windowMs: 60 * 1000, maxRequests: 15, message: "Too many checkout attempts. Please wait a minute." });
const trackOrderLimiter = createRateLimiter({ windowMs: 60 * 1000, maxRequests: 20, message: "Too many tracking attempts. Please wait a minute." });
const invoiceLimiter = createRateLimiter({ windowMs: 60 * 1000, maxRequests: 10, message: "Too many invoice requests. Please wait a minute." });

const router = express.Router();

router.post(
    "/",
    verifyToken,
    validate(createOrderSchema),
    createOrder
);

router.post(
    "/guest",
    guestOrderLimiter,
    validate(createGuestOrderSchema),
    createGuestOrder
);

router.post(
    "/track",
    trackOrderLimiter,
    validate(trackOrderSchema),
    trackOrder
);

router.post(
    "/:id/invoice",
    invoiceLimiter,
    verifyToken,
    sendInvoice
);

router.get(
    "/",
    verifyToken,
    getMyOrders
);

router.get(
    "/all",
    verifyToken,
    verifyAdmin,
    getAllOrders
);

router.get(
    "/dashboard-stats",
    verifyToken,
    verifyAdmin,
    getDashboardStats
);

router.get(
    "/:id",
    verifyToken,
    getSingleOrder
);

router.patch(
    "/:id/status",
    verifyToken,
    verifyAdmin,
    validate(updateOrderStatusSchema),
    updateOrderStatus
);

router.patch(
    "/:id/cancel",
    verifyToken,
    cancelOrder
);

router.delete(
    "/:id",
    verifyToken,
    verifyAdmin,
    deleteOrder
);

module.exports = router;