const { ObjectId } = require("mongodb");
const { getDB, getClient } = require("../config/db");
const { sendMail, enqueueMail } = require("../config/mail");
const { withCache, clearCache, clearCacheKeys, clearCacheByPrefix } = require("../utils/cache");

class StockValidationError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const unwrapFindOneAndUpdate = (res) => (res && res.value !== undefined ? res.value : res);

const aggregateQuantitiesByProductId = (items = []) => {
    const qtyMap = new Map();
    for (const item of items) {
        if (!item || !item.productId) continue;
        const pid = String(item.productId);
        const qty = Number(item.quantity || 0);
        if (qty > 0) {
            qtyMap.set(pid, (qtyMap.get(pid) || 0) + qty);
        }
    }
    return qtyMap;
};

const restoreOrderStockInSession = async (db, order, session) => {
    if (!order || order.stockDeducted !== true || order.stockRestored === true) {
        return false;
    }
    const qtyMap = aggregateQuantitiesByProductId(order.items);
    if (qtyMap.size === 0) return false;

    const productsCollection = db.collection("products");
    const bulkOps = [];
    for (const [pid, qty] of qtyMap.entries()) {
        if (!ObjectId.isValid(pid)) continue;
        bulkOps.push({
            updateOne: {
                filter: { _id: new ObjectId(pid) },
                update: {
                    $inc: { stock: qty },
                    $set: { availabilityStatus: "In Stock" },
                },
            },
        });
    }
    if (bulkOps.length === 0) return false;
    await productsCollection.bulkWrite(bulkOps, { session, ordered: false });
    return true;
};

const normalizePhoneDigits = (phone) => {
    if (typeof phone !== "string") return "";
    let cleaned = phone.replace(/\D/g, "");
    if (!cleaned) return "";
    if (/^01\d{9}$/.test(cleaned)) {
        cleaned = `88${cleaned}`;
    } else if (/^1\d{9}$/.test(cleaned)) {
        cleaned = `880${cleaned}`;
    }
    return cleaned;
};

const isSameOrderIdempotencyOwner = (existingOrder, incomingOrder) => {
    const existingUserId = existingOrder?.userId ? String(existingOrder.userId) : "";
    const incomingUserId = incomingOrder?.userId ? String(incomingOrder.userId) : "";
    if (existingUserId !== incomingUserId) {
        return false;
    }
    if (incomingUserId) {
        return true;
    }
    const existingPhone = normalizePhoneDigits(existingOrder?.guestPhone || existingOrder?.shippingAddress?.phone || "");
    const incomingPhone = normalizePhoneDigits(incomingOrder?.guestPhone || incomingOrder?.shippingAddress?.phone || "");
    return Boolean(existingPhone && incomingPhone && existingPhone === incomingPhone);
};

const isIdempotencyKeyDuplicateError = (err) => {
    const isDup = err?.code === 11000 || /E11000/.test(err?.message || "");
    if (!isDup) return false;
    if (err?.keyPattern && typeof err.keyPattern === "object") {
        return Object.prototype.hasOwnProperty.call(err.keyPattern, "idempotencyKey");
    }
    if (err?.keyValue && typeof err.keyValue === "object") {
        return Object.prototype.hasOwnProperty.call(err.keyValue, "idempotencyKey");
    }
    return /\bidempotencyKey\b/.test(err?.message || "");
};

const executeTransactionalOrder = async ({ db, client, order, cartItems, clearCartUserId = null, idempotencyKey = null }) => {
    const productsCollection = db.collection("products");
    const ordersCollection = db.collection("orders");
    const cartsCollection = db.collection("carts");

    const qtyMap = aggregateQuantitiesByProductId(cartItems);
    let duplicateOrder = null;

    const session = client.startSession();
    try {
        try {
            await session.withTransaction(async () => {
                if (idempotencyKey) {
                    const existing = await ordersCollection.findOne({ idempotencyKey }, { session });
                    if (existing) {
                        if (!isSameOrderIdempotencyOwner(existing, order)) {
                            throw new StockValidationError(409, "Idempotency key conflict");
                        }
                        duplicateOrder = existing;
                        return;
                    }
                }

                for (const [pid, totalQty] of qtyMap.entries()) {
                    const prodIdObj = new ObjectId(pid);
                    const updRes = await productsCollection.findOneAndUpdate(
                        {
                            _id: prodIdObj,
                            stock: { $gte: totalQty },
                            availabilityStatus: { $ne: "Out of Stock" },
                        },
                        [
                            {
                                $set: {
                                    stock: { $subtract: ["$stock", totalQty] },
                                    availabilityStatus: {
                                        $cond: [
                                            { $lte: [{ $subtract: ["$stock", totalQty] }, 0] },
                                            "Out of Stock",
                                            "In Stock",
                                        ],
                                    },
                                },
                            },
                        ],
                        { session, returnDocument: "after" }
                    );

                    const updatedProduct = unwrapFindOneAndUpdate(updRes);
                    if (!updatedProduct) {
                        const currentProd = await productsCollection.findOne(
                            { _id: prodIdObj },
                            { session, projection: { title: 1, stock: 1, availabilityStatus: 1 } }
                        );
                        if (!currentProd) {
                            throw new StockValidationError(404, "Product not found");
                        }
                        if (currentProd.stock === 0 || currentProd.availabilityStatus === "Out of Stock") {
                            throw new StockValidationError(400, `${currentProd.title} is out of stock`);
                        }
                        throw new StockValidationError(400, `Only ${currentProd.stock} ${currentProd.title} available in stock`);
                    }
                }

                const orderToInsert = {
                    ...order,
                    stockDeducted: true,
                    stockRestored: false,
                    ...(idempotencyKey ? { idempotencyKey } : {}),
                };
                await ordersCollection.insertOne(orderToInsert, { session });

                if (clearCartUserId) {
                    await cartsCollection.deleteOne({ userId: new ObjectId(clearCartUserId) }, { session });
                }
            });
        } catch (txErr) {
            if (idempotencyKey && isIdempotencyKeyDuplicateError(txErr)) {
                const existing = await ordersCollection.findOne({ idempotencyKey });
                if (existing) {
                    if (!isSameOrderIdempotencyOwner(existing, order)) {
                        throw new StockValidationError(409, "Idempotency key conflict");
                    }
                    duplicateOrder = existing;
                } else {
                    throw txErr;
                }
            } else {
                throw txErr;
            }
        }
    } finally {
        await session.endSession();
    }

    return duplicateOrder;
};

const ALLOWED_ORDER_STATUS_FILTERS = new Set(["", "all", "pending", "processing", "shipped", "delivered", "cancelled"]);

const invalidateOrderCaches = () => {
    clearCacheByPrefix("orders_");
    clearCacheKeys([
        "productsCatalog",
        "newArrivals",
        "bestSellingProducts",
        "flashSaleProducts",
        "dashboardStats",
        "bestSellingIdsSet"
    ]);
};
const { buildIdQuery } = require("../utils/buildIdQuery");
const { sendPurchaseEvent } = require("../services/metaCapi.service");

const createOrder = async (req, res) => {
    try {
        const { paymentMethod, shippingAddress, deliveryArea } = req.body;

        const db = getDB();
        const cartsCollection = db.collection("carts");
        const productsCollection = db.collection("products");
        const ordersCollection = db.collection("orders");

        const cartDoc = await cartsCollection.findOne({
            userId: new ObjectId(req.user.id),
        });

        if (!cartDoc || !cartDoc.items || !cartDoc.items.length) {
            return res.status(400).send({
                message: "Cart is empty",
            });
        }

        const items = cartDoc.items;
        const productObjectIds = items
            .map(item => ObjectId.isValid(item.productId) ? new ObjectId(item.productId) : null)
            .filter(Boolean);

        const products = await productsCollection
            .find({ _id: { $in: productObjectIds } })
            .project({
                title: 1,
                price: 1,
                discountPercentage: 1,
                stock: 1,
                availabilityStatus: 1,
                thumbnail: 1,
                colors: 1
            })
            .toArray();

        const productMap = new Map(products.map(p => [p._id.toString(), p]));
        const cart = [];

        for (const item of items) {
            const product = productMap.get(item.productId ? item.productId.toString() : "");

            if (!product) {
                return res.status(404).send({
                    message: "Product not found",
                });
            }

            if (product.stock === 0 || product.availabilityStatus === "Out of Stock") {
                return res.status(400).send({
                    message: `${product.title} is out of stock`,
                });
            }

            if (item.quantity > product.stock) {
                return res.status(400).send({
                    message: `Only ${product.stock} ${product.title} available in stock`,
                });
            }

            const disc = Number(product.discountPercentage || 0);
            const finalPrice = disc > 0
                ? Number((product.price * (1 - disc / 100)).toFixed(2))
                : Number(product.price || 0);

            cart.push({
                productId: product._id,
                title: product.title,
                thumbnail: item.colorImage || product.thumbnail,
                price: finalPrice,
                originalPrice: product.price,
                discountPercentage: disc,
                quantity: item.quantity,
                size: item.size || "",
                color: item.color || "",
                colorImage: item.colorImage || "",
                subtotal: Number((item.quantity * finalPrice).toFixed(2)),
            });
        }

        const totalItems = cart.reduce((sum, item) => sum + item.quantity, 0);
        const totalPrice = Number(cart.reduce((sum, item) => sum + item.subtotal, 0).toFixed(2));

        const SHIPPING_INSIDE_DHAKA = 60;
        const SHIPPING_OUTSIDE_DHAKA = 120;
        const shippingCost = deliveryArea === "inside_dhaka" ? SHIPPING_INSIDE_DHAKA : SHIPPING_OUTSIDE_DHAKA;
        const grandTotal = Number((totalPrice + shippingCost).toFixed(2));

        const orderIdObj = new ObjectId();
        const order = {
            _id: orderIdObj,
            shortId: orderIdObj.toString().slice(-8).toUpperCase(),
            userId: new ObjectId(req.user.id),
            items: cart,
            totalItems,
            subtotal: totalPrice,
            shippingCost,
            deliveryArea,
            totalPrice: grandTotal,
            shippingAddress,
            paymentMethod,
            paymentStatus: "pending",
            orderStatus: "pending",
            createdAt: new Date(),
            updatedAt: new Date(),
        };

        const idempotencyKey = (req.headers?.["idempotency-key"] || req.body?.idempotencyKey || "").trim() || null;
        const client = getClient();
        const duplicateOrder = await executeTransactionalOrder({
            db,
            client,
            order,
            cartItems: cart,
            clearCartUserId: req.user.id,
            idempotencyKey,
        });

        if (duplicateOrder) {
            return res.status(200).send({
                message: "Order already placed",
                insertedId: duplicateOrder._id,
                orderId: duplicateOrder._id,
                duplicate: true,
            });
        }

        // Targeted cache invalidation
        clearCache("productsCatalog");
        clearCache("newArrivals");
        clearCache("bestSellingProducts");
        clearCache("flashSaleProducts");
        clearCacheByPrefix("orders_");
        clearCache("dashboardStats");
        clearCache("bestSellingIdsSet");

        // Non-blocking async background notifications
        sendPurchaseEvent(order, req);
        sendInvoiceEmail(order).catch((err) => console.error("Error sending invoice email:", err));

        res.status(201).send({
            message: "Order placed successfully",
            insertedId: order._id,
            orderId: order._id,
        });

    } catch (error) {
        if (error instanceof StockValidationError) {
            return res.status(error.status).send({ message: error.message });
        }
        console.error("createOrder error:", error);
        res.status(500).send({
            message: "Internal Server Error",
        });
    }
};

const createGuestOrder = async (req, res) => {
    try {
        const { items, paymentMethod, shippingAddress, deliveryArea } = req.body;

        const db = getDB();
        const productsCollection = db.collection("products");
        const ordersCollection = db.collection("orders");

        if (!items || !items.length) {
            return res.status(400).send({ message: "Cart is empty" });
        }

        // Fetch all ordered products in a single database round-trip
        const productObjectIds = items
            .map(item => ObjectId.isValid(item.productId) ? new ObjectId(item.productId) : null)
            .filter(Boolean);

        const products = await productsCollection
            .find({ _id: { $in: productObjectIds } })
            .project({
                title: 1,
                price: 1,
                discountPercentage: 1,
                stock: 1,
                availabilityStatus: 1,
                thumbnail: 1,
                colors: 1
            })
            .toArray();

        const productMap = new Map(products.map(p => [p._id.toString(), p]));
        const cart = [];

        for (const item of items) {
            const product = productMap.get(item.productId ? item.productId.toString() : "");

            if (!product) {
                return res.status(404).send({
                    message: "Product not found",
                });
            }

            if (product.stock === 0 || product.availabilityStatus === "Out of Stock") {
                return res.status(400).send({
                    message: `${product.title} is out of stock`,
                });
            }

            if (item.quantity > product.stock) {
                return res.status(400).send({
                    message: `Only ${product.stock} ${product.title} available in stock`,
                });
            }

            const disc = Number(product.discountPercentage || 0);
            const finalPrice = disc > 0
                ? Number((product.price * (1 - disc / 100)).toFixed(2))
                : Number(product.price || 0);

            cart.push({
                productId: product._id,
                title: product.title,
                thumbnail: item.colorImage || item.thumbnail || product.thumbnail,
                price: finalPrice,
                originalPrice: product.price,
                discountPercentage: disc,
                quantity: item.quantity,
                size: item.size || "",
                color: item.color || "",
                colorImage: item.colorImage || "",
                subtotal: Number((item.quantity * finalPrice).toFixed(2)),
            });
        }

        const totalItems = cart.reduce((sum, item) => sum + item.quantity, 0);
        const totalPrice = Number(cart.reduce((sum, item) => sum + item.subtotal, 0).toFixed(2));

        const SHIPPING_INSIDE_DHAKA = 60;
        const SHIPPING_OUTSIDE_DHAKA = 120;
        const shippingCost = deliveryArea === "inside_dhaka" ? SHIPPING_INSIDE_DHAKA : SHIPPING_OUTSIDE_DHAKA;
        const grandTotal = Number((totalPrice + shippingCost).toFixed(2));

        const guestOrderIdObj = new ObjectId();
        const order = {
            _id: guestOrderIdObj,
            shortId: guestOrderIdObj.toString().slice(-8).toUpperCase(),
            userId: null,
            guestPhone: shippingAddress.phone,
            guestEmail: shippingAddress.email || "",
            items: cart,
            totalItems,
            subtotal: totalPrice,
            shippingCost,
            deliveryArea,
            totalPrice: grandTotal,
            shippingAddress,
            paymentMethod,
            paymentStatus: "pending",
            orderStatus: "pending",
            createdAt: new Date(),
            updatedAt: new Date(),
        };

        const idempotencyKey = (req.headers?.["idempotency-key"] || req.body?.idempotencyKey || "").trim() || null;
        const client = getClient();
        const duplicateOrder = await executeTransactionalOrder({
            db,
            client,
            order,
            cartItems: cart,
            clearCartUserId: null,
            idempotencyKey,
        });

        if (duplicateOrder) {
            return res.status(200).send({
                message: "Order already placed",
                insertedId: duplicateOrder._id,
                orderId: duplicateOrder._id,
                duplicate: true,
            });
        }

        // Targeted cache invalidation
        clearCache("productsCatalog");
        clearCache("newArrivals");
        clearCache("bestSellingProducts");
        clearCache("flashSaleProducts");
        clearCacheByPrefix("orders_");
        clearCache("dashboardStats");
        clearCache("bestSellingIdsSet");

        // Non-blocking async background notifications
        sendPurchaseEvent(order, req);
        if (shippingAddress.email) {
            sendInvoiceEmail(order).catch((err) => console.error("Error sending invoice email:", err));
        }

        res.status(201).send({
            message: "Order placed successfully",
            insertedId: order._id,
            orderId: order._id,
        });

    } catch (error) {
        if (error instanceof StockValidationError) {
            return res.status(error.status).send({ message: error.message });
        }
        console.error("createGuestOrder error:", error);
        res.status(500).send({
            message: "Internal Server Error",
        });
    }
};

const trackOrder = async (req, res) => {
    try {
        const rawOrderId = req.body?.orderId;
        const rawPhone = req.body?.phone;

        if (typeof rawOrderId !== "string" || typeof rawPhone !== "string" || !rawOrderId.trim() || !rawPhone.trim()) {
            return res.status(400).send({
                message: "Order ID and Phone Number are required",
            });
        }

        const orderId = rawOrderId.trim();
        const normalizedInputPhone = normalizePhoneDigits(rawPhone);
        if (!normalizedInputPhone) {
            return res.status(400).send({
                message: "Valid Phone Number is required",
            });
        }

        const db = getDB();
        const ordersCollection = db.collection("orders");

        let order = null;
        const trackProjection = {
            _id: 1,
            shortId: 1,
            orderStatus: 1,
            paymentMethod: 1,
            paymentStatus: 1,
            totalPrice: 1,
            subtotal: 1,
            shippingCost: 1,
            totalItems: 1,
            deliveryArea: 1,
            shippingAddress: 1,
            guestPhone: 1,
            items: 1,
            createdAt: 1,
            updatedAt: 1
        };

        if (ObjectId.isValid(orderId)) {
            order = await ordersCollection.findOne({ _id: new ObjectId(orderId) }, { projection: trackProjection });
        }

        if (!order) {
            const cleanShortId = orderId.toUpperCase();
            if (/^[A-F0-9]{4,24}$/.test(cleanShortId)) {
                order = await ordersCollection.findOne({ shortId: cleanShortId }, { projection: trackProjection });
                if (!order) {
                    order = await ordersCollection.findOne({
                        shortId: { $exists: false },
                        $expr: {
                            $regexMatch: {
                                input: { $toString: "$_id" },
                                regex: new RegExp(cleanShortId + "$", "i")
                            }
                        }
                    }, { projection: trackProjection });
                }
            }
        }

        const orderPhone = normalizePhoneDigits(order?.guestPhone || order?.shippingAddress?.phone || "");
        if (!order || !orderPhone || orderPhone !== normalizedInputPhone) {
            return res.send({
                notFound: true,
                message: "Order not found",
            });
        }

        res.send(order);

    } catch (error) {
        console.log(error);

        res.status(500).send({
            message: "Internal Server Error",
        });
    }
};

const getMyOrders = async (req, res) => {
    try {
        const db = getDB();

        const ordersCollection = db.collection("orders");
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
        const skip = (page - 1) * limit;
        const userQuery = { userId: new ObjectId(req.user.id) };

        const [totalOrders, orders] = await Promise.all([
            ordersCollection.countDocuments(userQuery),
            ordersCollection
                .find(userQuery)
                .project({
                    orderStatus: 1,
                    paymentMethod: 1,
                    paymentStatus: 1,
                    totalPrice: 1,
                    totalItems: 1,
                    deliveryArea: 1,
                    shippingAddress: {
                        fullName: 1,
                        phone: 1,
                        address: 1
                    },
                    createdAt: 1,
                    updatedAt: 1,
                    items: {
                        $map: {
                            input: { $ifNull: ["$items", []] },
                            as: "item",
                            in: {
                                title: "$$item.title",
                                thumbnail: "$$item.thumbnail",
                                quantity: "$$item.quantity",
                                price: "$$item.price",
                                subtotal: "$$item.subtotal"
                            }
                        }
                    }
                })
                .sort({
                    createdAt: -1
                })
                .skip(skip)
                .limit(limit)
                .toArray()
        ]);

        res.send({
            totalOrders,
            currentPage: page,
            totalPages: Math.ceil(totalOrders / limit) || 1,
            orders
        });

    } catch (error) {
        console.log(error);

        res.status(500).send({
            message: "Internal Server Error"
        });
    }
};

const getAllOrders = async (req, res) => {
    try {
        const db = getDB();
        const ordersCollection = db.collection("orders");

        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
        const status = req.query.status || "";

        const query = {};
        if (status && status !== "all") {
            query.orderStatus = status;
        }

        // Compute order list
        const isCacheable =
            ALLOWED_ORDER_STATUS_FILTERS.has(status) &&
            (!page || (page >= 1 && page <= 20)) &&
            (!limit || (limit >= 1 && limit <= 100));
        const cacheKey = `orders_${page || "all"}_${limit || "all"}_${status || "all"}`;
        const result = await (isCacheable ? (fn) => withCache(cacheKey, 15, fn) : (fn) => fn())(async () => {
            const listProjection = {
                orderStatus: 1,
                paymentMethod: 1,
                paymentStatus: 1,
                totalPrice: 1,
                totalItems: 1,
                deliveryArea: 1,
                shippingAddress: {
                    fullName: 1,
                    phone: 1,
                    address: 1
                },
                createdAt: 1,
                updatedAt: 1,
                items: {
                    $map: {
                        input: { $ifNull: ["$items", []] },
                        as: "item",
                        in: {
                            title: "$$item.title",
                            thumbnail: "$$item.thumbnail",
                            quantity: "$$item.quantity",
                            price: "$$item.price",
                            subtotal: "$$item.subtotal"
                        }
                    }
                }
            };

            if (page && limit) {
                const skip = (page - 1) * limit;
                const [totalOrders, orders, statusAgg] = await Promise.all([
                    ordersCollection.countDocuments(query),
                    ordersCollection
                        .find(query)
                        .project(listProjection)
                        .sort({ createdAt: -1 })
                        .skip(skip)
                        .limit(limit)
                        .toArray(),
                    ordersCollection
                        .aggregate([{ $group: { _id: "$orderStatus", count: { $sum: 1 } } }])
                        .toArray()
                ]);
                const statusCounts = {};
                let allOrdersCount = 0;
                for (const row of statusAgg) {
                    const key = row._id || "pending";
                    statusCounts[key] = (statusCounts[key] || 0) + row.count;
                    allOrdersCount += row.count;
                }

                return {
                    totalOrders,
                    currentPage: page,
                    totalPages: Math.ceil(totalOrders / limit) || 1,
                    allOrdersCount,
                    statusCounts,
                    orders
                };
            } else {
                const orders = await ordersCollection
                    .find(query)
                    .project(listProjection)
                    .sort({
                        createdAt: -1
                    })
                    .toArray();

                return {
                    totalOrders: orders.length,
                    orders
                };
            }
        });

        res.send(result);

    } catch (error) {
        console.error(error);
        res.status(500).send({
            message: "Internal Server Error"
        });
    }
};

const getSingleOrder = async (req, res) => {
    try {
        const { id } = req.params;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                message: "Invalid order id"
            });
        }

        const db = getDB();
        const ordersCollection = db.collection("orders");

        const order = await ordersCollection.findOne({
            _id: new ObjectId(id)
        });

        if (!order) {
            return res.status(404).send({
                message: "Order not found"
            });
        }

        const isOwner = order.userId && order.userId.toString() === req.user.id;
        const isAdmin = req.user.role === "admin";

        if (!isOwner && !isAdmin) {
            return res.status(403).send({
                message: "Forbidden"
            });
        }

        res.send(order);

    } catch (error) {
        console.log(error);

        res.status(500).send({
            message: "Internal Server Error"
        });
    }
};

const updateOrderStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { orderStatus } = req.body;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                message: "Invalid order id"
            });
        }

        const validStatuses = [
            "pending",
            "confirmed",
            "processing",
            "shipped",
            "delivered",
            "cancelled",
        ];

        if (!validStatuses.includes(orderStatus)) {
            return res.status(400).send({
                message: "Invalid order status",
            });
        }

        const db = getDB();
        const client = getClient();
        const ordersCollection = db.collection("orders");

        if (orderStatus === "cancelled") {
            const session = client.startSession();
            try {
                await session.withTransaction(async () => {
                    const claimRes = await ordersCollection.findOneAndUpdate(
                        { _id: new ObjectId(id), orderStatus: { $nin: ["cancelled", "delivered"] } },
                        { $set: { orderStatus: "cancelled", updatedAt: new Date() } },
                        { session, returnDocument: "before" }
                    );
                    const claimedOrder = unwrapFindOneAndUpdate(claimRes);
                    if (!claimedOrder) {
                        const exists = await ordersCollection.findOne({ _id: new ObjectId(id) }, { session, projection: { orderStatus: 1 } });
                        if (!exists) {
                            throw new StockValidationError(404, "Order not found");
                        }
                        if (exists.orderStatus === "delivered") {
                            throw new StockValidationError(400, "Delivered orders cannot be cancelled");
                        }
                        throw new StockValidationError(400, "Order is already cancelled");
                    }

                    const restored = await restoreOrderStockInSession(db, claimedOrder, session);
                    if (restored) {
                        await ordersCollection.updateOne(
                            { _id: new ObjectId(id) },
                            { $set: { stockRestored: true } },
                            { session }
                        );
                    }
                });
            } finally {
                await session.endSession();
            }
        } else {
            // Delivery does NOT deduct stock again (already deducted atomically at order creation).
            // Prevent transitioning out of cancelled status so restored stock cannot be bypassed.
            const updRes = await ordersCollection.findOneAndUpdate(
                { _id: new ObjectId(id), orderStatus: { $ne: "cancelled" } },
                { $set: { orderStatus, updatedAt: new Date() } },
                { returnDocument: "after" }
            );
            const updatedOrder = unwrapFindOneAndUpdate(updRes);
            if (!updatedOrder) {
                const exists = await ordersCollection.findOne({ _id: new ObjectId(id) }, { projection: { orderStatus: 1 } });
                if (!exists) {
                    return res.status(404).send({ message: "Order not found" });
                }
                return res.status(400).send({ message: "Cancelled orders cannot change status" });
            }
        }

        invalidateOrderCaches();

        res.send({
            message: "Order status updated successfully",
        });

    } catch (error) {
        if (error instanceof StockValidationError) {
            return res.status(error.status).send({ message: error.message });
        }
        console.log(error);

        res.status(500).send({
            message: "Internal Server Error",
        });
    }
};

const cancelOrder = async (req, res) => {
    try {
        const { id } = req.params;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                message: "Invalid order id"
            });
        }

        const db = getDB();
        const client = getClient();
        const ordersCollection = db.collection("orders");

        const order = await ordersCollection.findOne({
            _id: new ObjectId(id)
        });

        if (!order) {
            return res.status(404).send({
                message: "Order not found"
            });
        }

        const isOwner = order.userId && order.userId.toString() === req.user.id;
        const isAdmin = req.user.role === "admin";

        if (!isOwner && !isAdmin) {
            return res.status(403).send({
                message: "Forbidden"
            });
        }

        if (order.orderStatus !== "pending") {
            return res.status(400).send({
                message: "Only pending orders can be cancelled"
            });
        }

        const session = client.startSession();
        try {
            await session.withTransaction(async () => {
                const claimRes = await ordersCollection.findOneAndUpdate(
                    { _id: new ObjectId(id), orderStatus: "pending" },
                    { $set: { orderStatus: "cancelled", updatedAt: new Date() } },
                    { session, returnDocument: "before" }
                );
                const claimedOrder = unwrapFindOneAndUpdate(claimRes);
                if (!claimedOrder) {
                    throw new StockValidationError(400, "Only pending orders can be cancelled");
                }

                const restored = await restoreOrderStockInSession(db, claimedOrder, session);
                if (restored) {
                    await ordersCollection.updateOne(
                        { _id: new ObjectId(id) },
                        { $set: { stockRestored: true } },
                        { session }
                    );
                }
            });
        } finally {
            await session.endSession();
        }

        invalidateOrderCaches();

        res.send({
            message: "Order cancelled successfully"
        });

    } catch (error) {
        if (error instanceof StockValidationError) {
            return res.status(error.status).send({ message: error.message });
        }
        console.log(error);

        res.status(500).send({
            message: "Internal Server Error"
        });
    }
};

const sendInvoiceEmail = async (order, targetEmail = null) => {
    const rawEmail = targetEmail || order.shippingAddress?.email || order.guestEmail || order.email;
    const email = typeof rawEmail === "string" ? rawEmail.trim() : "";
    if (!email) {
        console.warn("No email address found for invoice on order:", order._id);
        return null;
    }

    const orderShortId = order._id?.toString().slice(-8).toUpperCase();
    const orderDate = new Date(order.createdAt || Date.now()).toLocaleDateString("en-BD", {
        year: "numeric",
        month: "long",
        day: "numeric",
    });
    const shippingLabel = order.deliveryArea === "inside_dhaka" ? "Inside Dhaka" : "Outside Dhaka";
    const postalLine = order.shippingAddress?.postalCode
        ? `${order.shippingAddress.city}, ${order.shippingAddress.postalCode}`
        : order.shippingAddress?.city || "";

    const itemsHtml = (order.items || [])
        .map(
            (item, idx) => `
            <tr style="background:${idx % 2 === 0 ? "#fff" : "#fafafa"};">
                <td style="padding:14px 16px;border-bottom:1px solid #f0f0f0;font-size:13px;color:#333;">
                    <span style="font-weight:600;">${item.title}</span>${item.color ? `<br><span style="font-size:11px;color:#888;">Color: ${item.color}</span>` : ""}${item.size ? `<br><span style="font-size:11px;color:#888;">Size: ${item.size}</span>` : ""}
                </td>
                <td style="padding:14px 16px;border-bottom:1px solid #f0f0f0;text-align:center;font-size:13px;color:#555;">${item.quantity}</td>
                <td style="padding:14px 16px;border-bottom:1px solid #f0f0f0;text-align:right;font-size:13px;color:#555;">৳${Number(item.price).toFixed(2)}</td>
                <td style="padding:14px 16px;border-bottom:1px solid #f0f0f0;text-align:right;font-size:13px;font-weight:600;color:#1a1a1a;">৳${Number(item.subtotal || item.price * item.quantity).toFixed(2)}</td>
            </tr>`
        )
        .join("");

    const html = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Invoice #${orderShortId}</title>
    </head>
    <body style="margin:0;padding:0;font-family:'Segoe UI',Arial,Helvetica,sans-serif;background:#f0f2f5;color:#333;">
        <table width="100%" cellpadding="0" cellspacing="0" style="background:#f0f2f5;">
            <tr>
                <td align="center" style="padding:30px 15px;">
                    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:620px;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);">
                        <tr>
                            <td style="background:linear-gradient(135deg,#1a1a1a 0%,#2d2d2d 100%);padding:32px 36px;">
                                <table width="100%" cellpadding="0" cellspacing="0">
                                    <tr>
                                        <td>
                                            <h1 style="margin:0;font-size:26px;font-weight:700;color:#ffffff;letter-spacing:0.5px;">Zayan Classic</h1>
                                            <p style="margin:6px 0 0;font-size:13px;color:rgba(255,255,255,0.6);letter-spacing:1px;text-transform:uppercase;">Order Invoice</p>
                                        </td>
                                        <td align="right" valign="top">
                                            <div style="background:rgba(255,255,255,0.1);border:1px solid rgba(255,255,255,0.15);border-radius:8px;padding:10px 16px;display:inline-block;">
                                                <span style="font-size:11px;color:rgba(255,255,255,0.5);display:block;text-transform:uppercase;letter-spacing:0.5px;">Invoice</span>
                                                <span style="font-size:16px;font-weight:700;color:#ffffff;">#${orderShortId}</span>
                                            </div>
                                        </td>
                                    </tr>
                                </table>
                            </td>
                        </tr>

                        <tr>
                            <td style="background:#fafafa;border-bottom:1px solid #f0f0f0;padding:18px 36px;">
                                <table width="100%" cellpadding="0" cellspacing="0">
                                    <tr>
                                        <td style="font-size:12px;color:#888;text-transform:uppercase;letter-spacing:0.5px;">Date</td>
                                        <td align="right" style="font-size:13px;color:#555;font-weight:500;">${orderDate}</td>
                                    </tr>
                                </table>
                            </td>
                        </tr>

                        <tr>
                            <td style="padding:32px 36px;">
                                <p style="margin:0 0 16px;font-size:12px;font-weight:700;color:#888;text-transform:uppercase;letter-spacing:1.5px;">Order Items</p>
                                <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #f0f0f0;border-radius:8px;overflow:hidden;border-collapse:separate;">
                                    <thead>
                                        <tr style="background:#1a1a1a;">
                                            <th style="padding:12px 16px;text-align:left;font-size:11px;font-weight:600;color:#fff;text-transform:uppercase;letter-spacing:0.5px;">Product</th>
                                            <th style="padding:12px 16px;text-align:center;font-size:11px;font-weight:600;color:#fff;text-transform:uppercase;letter-spacing:0.5px;">Qty</th>
                                            <th style="padding:12px 16px;text-align:right;font-size:11px;font-weight:600;color:#fff;text-transform:uppercase;letter-spacing:0.5px;">Price</th>
                                            <th style="padding:12px 16px;text-align:right;font-size:11px;font-weight:600;color:#fff;text-transform:uppercase;letter-spacing:0.5px;">Subtotal</th>
                                        </tr>
                                    </thead>
                                    <tbody>${itemsHtml}</tbody>
                                </table>

                                <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:28px;">
                                    <tr>
                                        <td style="padding:10px 0;">
                                            <table width="100%" cellpadding="0" cellspacing="0">
                                                <tr>
                                                    <td style="font-size:13px;color:#888;">Subtotal</td>
                                                    <td align="right" style="font-size:13px;color:#555;">৳${Number(order.subtotal).toFixed(2)}</td>
                                                </tr>
                                            </table>
                                        </td>
                                    </tr>
                                    <tr>
                                        <td style="padding:10px 0;">
                                            <table width="100%" cellpadding="0" cellspacing="0">
                                                <tr>
                                                    <td style="font-size:13px;color:#888;">Shipping (${shippingLabel})</td>
                                                    <td align="right" style="font-size:13px;color:#555;font-weight:500;">৳${Number(order.shippingCost > 0 ? order.shippingCost : (order.deliveryArea === "inside_dhaka" ? 60 : 120)).toFixed(2)}</td>
                                                </tr>
                                            </table>
                                        </td>
                                    </tr>
                                    <tr>
                                        <td style="padding:14px 0 0;border-top:2px solid #1a1a1a;margin-top:4px;">
                                            <table width="100%" cellpadding="0" cellspacing="0">
                                                <tr>
                                                    <td style="font-size:16px;font-weight:700;color:#1a1a1a;">Total</td>
                                                    <td align="right" style="font-size:18px;font-weight:700;color:#1a1a1a;">৳${Number(order.totalPrice).toFixed(2)}</td>
                                                </tr>
                                            </table>
                                        </td>
                                    </tr>
                                </table>

                                <div style="border-top:1px solid #f0f0f0;margin:32px 0;"></div>

                                <table width="100%" cellpadding="0" cellspacing="0">
                                    <tr>
                                        <td width="50%" valign="top" style="padding-right:20px;">
                                            <p style="margin:0 0 12px;font-size:12px;font-weight:700;color:#888;text-transform:uppercase;letter-spacing:1.5px;">Shipping Address</p>
                                            <div style="background:#fafafa;border-radius:8px;padding:16px;border:1px solid #f0f0f0;">
                                                <p style="margin:0;font-size:14px;font-weight:600;color:#1a1a1a;">${order.shippingAddress?.fullName || ""}</p>
                                                <p style="margin:6px 0 0;font-size:13px;color:#666;line-height:1.7;">
                                                    ${order.shippingAddress?.phone || ""}<br>
                                                    ${order.shippingAddress?.address || ""}<br>
                                                    ${postalLine}
                                                </p>
                                            </div>
                                        </td>

                                        <td width="50%" valign="top" style="padding-left:20px;">
                                            <p style="margin:0 0 12px;font-size:12px;font-weight:700;color:#888;text-transform:uppercase;letter-spacing:1.5px;">Payment Info</p>
                                            <div style="background:#fafafa;border-radius:8px;padding:16px;border:1px solid #f0f0f0;">
                                                <p style="margin:0 0 8px;font-size:13px;color:#666;">
                                                    <span style="color:#888;">Method:</span> <span style="font-weight:600;color:#333;text-transform:capitalize;">${order.paymentMethod || "N/A"}</span>
                                                </p>
                                                <p style="margin:0;font-size:13px;color:#666;">
                                                    <span style="color:#888;">Status:</span>
                                                    <span style="display:inline-block;background:${order.paymentStatus === "paid" ? "#dcfce7" : "#fef3c7"};color:${order.paymentStatus === "paid" ? "#16a34a" : "#d97706"};padding:2px 10px;border-radius:20px;font-size:12px;font-weight:600;margin-left:4px;text-transform:capitalize;">${order.paymentStatus || "pending"}</span>
                                                </p>
                                            </div>
                                        </td>
                                    </tr>
                                </table>
                            </td>
                        </tr>

                        <tr>
                            <td style="background:#fafafa;border-top:1px solid #f0f0f0;padding:20px 36px;text-align:center;">
                                <p style="margin:0 0 4px;font-size:12px;color:#999;">Thank you for shopping with <strong style="color:#666;">Zayan Classic</strong></p>
                                <p style="margin:0;font-size:11px;color:#ccc;">If you have any questions, contact us at our support.</p>
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
        </table>
    </body>
    </html>`;

    const enqueued = await enqueueMail({
        to: email,
        subject: `Invoice - Order #${orderShortId} | Zayan Classic`,
        html,
        idempotencyKey: `invoice:${order._id}:${String(email).toLowerCase()}`,
    });
    return enqueued;
};

const sendInvoice = async (req, res) => {
    try {
        const { id } = req.params;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                message: "Invalid order id"
            });
        }

        const db = getDB();
        const ordersCollection = db.collection("orders");

        let order;
        try {
            order = await ordersCollection.findOne({
                _id: new ObjectId(id),
            });
        } catch {
            return res.status(404).send({ message: "Order not found" });
        }

        if (!order) {
            return res.status(404).send({ message: "Order not found" });
        }

        const isAdmin = req.user?.role === "admin";
        const isOwner = Boolean(order.userId && req.user?.id && String(order.userId) === String(req.user.id));
        if (!isAdmin && !isOwner) {
            return res.status(403).send({ message: "Forbidden" });
        }

        const rawEmail = order.shippingAddress?.email || order.guestEmail || order.email;
        const email = typeof rawEmail === "string" ? rawEmail.trim() : "";
        if (!email) {
            return res.status(400).send({ message: "No email address found for this order" });
        }

        const mailResult = await sendInvoiceEmail(order, email);
        if (!mailResult || (!mailResult.queued && mailResult.reason !== "duplicate")) {
            return res.status(500).send({ message: "Failed to persist invoice email job" });
        }

        res.status(202).send({
            message: mailResult.reason === "duplicate" ? "Invoice email already queued" : "Invoice queued for delivery",
            mailResult,
        });
    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Failed to send invoice" });
    }
};

const getDashboardStats = async (req, res) => {
    try {
        const db = getDB();
        const result = await withCache("dashboardStats", 300, async () => {
            const productsCollection = db.collection("products");
            const categoriesCollection = db.collection("categories");
            const ordersCollection = db.collection("orders");

            const totalProducts = await productsCollection.estimatedDocumentCount();
            const totalCategories = await categoriesCollection.countDocuments();
            const totalOrders = await ordersCollection.countDocuments();

            const stats = await ordersCollection.aggregate([
                {
                    $facet: {
                        statusCounts: [
                            {
                                $group: {
                                    _id: "$orderStatus",
                                    count: { $sum: 1 }
                                }
                            }
                        ],
                        revenue: [
                            {
                                $match: {
                                    orderStatus: { $ne: "cancelled" }
                                }
                            },
                            {
                                $group: {
                                    _id: null,
                                    total: { $sum: "$totalPrice" }
                                }
                            }
                        ]
                    }
                }
            ]).toArray();

            const facetResult = stats[0] || {};
            const ordersByStatus = {
                pending: 0,
                confirmed: 0,
                processing: 0,
                shipped: 0,
                delivered: 0,
                cancelled: 0
            };

            if (facetResult.statusCounts) {
                facetResult.statusCounts.forEach(item => {
                    const status = item._id || "pending";
                    ordersByStatus[status] = item.count;
                });
            }

            const totalRevenue = facetResult.revenue?.[0]?.total || 0;

            return {
                totalProducts,
                totalCategories,
                totalOrders,
                totalRevenue,
                ordersByStatus
            };
        });

        res.send(result);

    } catch (error) {
        console.error(error);
        res.status(500).send({
            message: "Internal Server Error"
        });
    }
};

const deleteOrder = async (req, res) => {
    try {
        const { id } = req.params;
        const db = getDB();
        const client = getClient();
        const ordersCollection = db.collection("orders");

        let deletedOrder = null;
        const session = client.startSession();
        try {
            await session.withTransaction(async () => {
                const delRes = await ordersCollection.findOneAndDelete(buildIdQuery(id), { session });
                deletedOrder = unwrapFindOneAndUpdate(delRes);
                if (!deletedOrder) {
                    throw new StockValidationError(404, "Order not found");
                }
                if (deletedOrder.orderStatus !== "cancelled" && deletedOrder.orderStatus !== "delivered") {
                    await restoreOrderStockInSession(db, deletedOrder, session);
                }
            });
        } finally {
            await session.endSession();
        }

        invalidateOrderCaches();
        res.send({ message: "Order deleted successfully" });
    } catch (error) {
        if (error instanceof StockValidationError) {
            return res.status(error.status).send({ message: error.message });
        }
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

module.exports = {
    createOrder,
    createGuestOrder,
    trackOrder,
    getMyOrders,
    getAllOrders,
    getSingleOrder,
    updateOrderStatus,
    cancelOrder,
    sendInvoice,
    getDashboardStats,
    deleteOrder,
};