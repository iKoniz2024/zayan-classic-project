const MAX_CACHE_ENTRIES = 250;
const STALE_GRACE_MS = 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 1000;

const cache = new Map();
const inFlight = new Map();

/**
 * Inserts or updates a cache entry with LRU eviction when capacity is reached.
 * Null/undefined values are never cached to prevent 404/invalid-key cache pollution.
 */
const setCacheEntry = (key, data, ttlSeconds) => {
    if (data === undefined || data === null) {
        return;
    }

    const now = Date.now();
    const ttlMs = ttlSeconds * 1000;
    const expiry = now + ttlMs;
    const staleUntil = expiry + Math.min(STALE_GRACE_MS, ttlMs);

    if (cache.has(key)) {
        cache.delete(key);
    } else if (cache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) {
            cache.delete(oldestKey);
        }
    }

    cache.set(key, { data, expiry, staleUntil });
};

/**
 * Periodically removes expired entries past their stale grace window so unused keys
 * do not accumulate indefinitely in the Node.js heap.
 */
const sweepExpiredCache = () => {
    const now = Date.now();
    for (const [key, entry] of cache.entries()) {
        if (!entry || entry.staleUntil <= now) {
            cache.delete(key);
        }
    }
};

const sweepTimer = setInterval(sweepExpiredCache, SWEEP_INTERVAL_MS);
if (typeof sweepTimer.unref === "function") {
    sweepTimer.unref();
}

/**
 * Caches the result of an asynchronous function in a bounded LRU memory cache
 * with Stale-While-Revalidate and Promise coalescing.
 *
 * @param {string} key - The unique cache key for the query
 * @param {number} ttlSeconds - Time-to-live in seconds
 * @param {Function} fetchFunction - The async function that fetches the data if it's not cached
 * @returns {Promise<any>} - The cached or freshly fetched data
 */
const MAX_EPOCH_ENTRIES = 500;
let globalEpoch = 0;
const keyEpochs = new Map();

const getEpoch = (key) => ({
    global: globalEpoch,
    key: keyEpochs.get(key) || 0,
});

const bumpKeyEpoch = (key) => {
    if (keyEpochs.size >= MAX_EPOCH_ENTRIES && !keyEpochs.has(key)) {
        const oldest = keyEpochs.keys().next().value;
        if (oldest !== undefined) keyEpochs.delete(oldest);
    }
    keyEpochs.set(key, (keyEpochs.get(key) || 0) + 1);
};

const isEpochCurrent = (key, snapshot) =>
    snapshot.global === globalEpoch && snapshot.key === (keyEpochs.get(key) || 0);

const withCache = async (key, ttlSeconds, fetchFunction) => {
    const now = Date.now();
    const cachedItem = cache.get(key);

    // 1. Fresh cache hit: refresh LRU position and return immediately
    if (cachedItem && cachedItem.expiry > now) {
        cache.delete(key);
        cache.set(key, cachedItem);
        return cachedItem.data;
    }

    // 2. Stale-while-revalidate window: return stale data and refresh in background
    if (cachedItem && cachedItem.staleUntil > now && cachedItem.data !== undefined && cachedItem.data !== null) {
        if (!inFlight.has(key)) {
            const epochSnapshot = getEpoch(key);
            const refreshPromise = (async () => {
                try {
                    const freshData = await fetchFunction();
                    if (!isEpochCurrent(key, epochSnapshot)) {
                        return;
                    }
                    if (freshData === undefined || freshData === null) {
                        cache.delete(key);
                    } else {
                        setCacheEntry(key, freshData, ttlSeconds);
                    }
                } catch (err) {
                    console.error(`Background cache refresh failed for ${key}:`, err.message);
                } finally {
                    inFlight.delete(key);
                }
            })();
            inFlight.set(key, refreshPromise);
        }
        return cachedItem.data;
    }

    // Delete fully expired entry before fetching
    if (cachedItem) {
        cache.delete(key);
    }

    // 3. Cache miss: If already in flight, await the existing promise
    if (inFlight.has(key)) {
        return await inFlight.get(key);
    }

    // 4. Cache miss: Fetch and store
    const epochSnapshot = getEpoch(key);
    const fetchPromise = (async () => {
        try {
            const data = await fetchFunction();
            if (isEpochCurrent(key, epochSnapshot)) {
                setCacheEntry(key, data, ttlSeconds);
            }
            return data;
        } finally {
            inFlight.delete(key);
        }
    })();

    inFlight.set(key, fetchPromise);
    return await fetchPromise;
};

/**
 * Warm up cache for products, orders, categories, banners, and homepage feeds in parallel.
 * @param {any} db - The MongoDB Database instance
 */
const warmUpCache = async (db) => {
    if (!db) return;
    try {
        console.log("Warming up cache for products, orders, categories, banners, and homepage feeds...");

        const bannersCollection = db.collection("banners");
        const categoriesCollection = db.collection("categories");
        const productsCollection = db.collection("products");
        const ordersCollection = db.collection("orders");
        const settingsCollection = db.collection("settings");

        const lightProjection = {
            description: 0,
            dimensions: 0,
            reviews: 0,
            images: 0,
            sizeMeasurements: 0,
            warrantyInformation: 0,
            shippingInformation: 0,
            returnPolicy: 0,
            meta: 0,
            tags: 0,
            sku: 0,
            weight: 0,
            availabilityStatus: 0,
            minimumOrderQuantity: 0
        };

        await Promise.allSettled([
            // 1. Warm up Banners
            withCache("banners", 300, async () => {
                return await bannersCollection.find({}).sort({ createdAt: -1 }).toArray();
            }),

            // 2. Warm up Categories with Counts (Used by Homepage Categories)
            withCache("categoriesWithCounts", 300, async () => {
                const categories = await categoriesCollection.find().sort({ createdAt: -1 }).toArray();
                const countResult = await productsCollection.aggregate([
                    { $group: { _id: "$category", count: { $sum: 1 } } }
                ]).toArray();
                const countMap = new Map(countResult.map(r => [r._id, r.count]));
                return categories.map(parent => {
                    let totalCount = 0;
                    for (const child of parent.children ?? []) {
                        for (const catSlug of child.categories ?? []) {
                            totalCount += countMap.get(catSlug) ?? 0;
                        }
                    }
                    return { ...parent, productCount: totalCount };
                });
            }),

            // 3. Warm up New Arrivals (Used by Homepage New Arrivals)
            withCache("newArrivals", 300, async () => {
                const prods = await productsCollection
                    .find({ stock: { $gt: 0 } })
                    .project(lightProjection)
                    .sort({ _id: -1 })
                    .limit(12)
                    .toArray();

                return prods.map(p => ({
                    ...p,
                    colors: (p.colors || []).map(c => ({
                        name: c.name,
                        hex: c.hex,
                        image: c.image && c.image !== p.thumbnail ? c.image : undefined
                    }))
                }));
            }),

            // 4. Warm up Flash Sale (Used by Homepage Flash Sale)
            withCache("flashSaleProducts", 300, async () => {
                let products = await productsCollection
                    .aggregate([
                        { $match: { discountPercentage: { $gte: 50 }, stock: { $gt: 0 } } },
                        { $project: lightProjection },
                        { $sort: { discountPercentage: -1 } },
                        { $limit: 12 }
                    ])
                    .toArray();

                const maxStock = products.length > 0
                    ? Math.max(...products.map(p => p.stock || 1))
                    : 1;

                const cleanProducts = products.map(p => ({
                    ...p,
                    colors: (p.colors || []).map(c => ({
                        name: c.name,
                        hex: c.hex,
                        image: c.image && c.image !== p.thumbnail ? c.image : undefined
                    }))
                }));

                return { products: cleanProducts, maxStock };
            }),

            // 5. Warm up Best Selling Products
            withCache("bestSellingProducts", 300, async () => {
                let products = await ordersCollection
                    .aggregate([
                        { $match: { orderStatus: { $nin: ["cancelled", "returned"] } } },
                        { $unwind: "$items" },
                        {
                            $project: {
                                productId: {
                                    $cond: {
                                        if: { $eq: [{ $type: "$items.productId" }, "string"] },
                                        then: {
                                            $convert: {
                                                input: "$items.productId",
                                                to: "objectId",
                                                onError: "$items.productId",
                                                onNull: "$items.productId"
                                            }
                                        },
                                        else: "$items.productId"
                                    }
                                },
                                quantity: "$items.quantity"
                            }
                        },
                        { $group: { _id: "$productId", totalSold: { $sum: "$quantity" } } },
                        { $match: { totalSold: { $gt: 0 } } },
                        { $sort: { totalSold: -1 } },
                        { $limit: 12 },
                        {
                            $lookup: {
                                from: "products",
                                localField: "_id",
                                foreignField: "_id",
                                as: "product"
                            }
                        },
                        { $unwind: "$product" },
                        {
                            $replaceRoot: {
                                newRoot: { $mergeObjects: ["$product", { totalSold: "$totalSold" }] }
                            }
                        },
                        { $project: lightProjection }
                    ])
                    .toArray();

                return products.map(product => ({
                    ...product,
                    colors: (product.colors || []).map(c => ({
                        name: c.name,
                        hex: c.hex,
                        image: c.image && c.image !== product.thumbnail ? c.image : undefined
                    })),
                    badge: "best-seller"
                }));
            }),

            // 6. Warm up Site Settings
            withCache("siteSettings", 300, async () => {
                return await settingsCollection.findOne({});
            }),

            // 7. Warm up Products Catalog (Used for instantaneous search & filtering)
            buildProductsCatalog(db),
        ]);

        console.log("Cache warming completed successfully!");
    } catch (error) {
        console.error("Error warming up cache:", error);
    }
};

/**
 * Shared builder for "bestSellingIdsSet" so warmUpCache and products.controller
 * never populate conflicting structures.
 * @param {any} db
 * @returns {Promise<string[]>}
 */
const getBestSellingIds = async (db) => {
    return await withCache("bestSellingIdsSet", 600, async () => {
        try {
            const ordersCollection = db.collection("orders");
            const bestIds = await ordersCollection
                .aggregate([
                    { $match: { orderStatus: { $nin: ["cancelled", "returned"] } } },
                    { $unwind: "$items" },
                    {
                        $project: {
                            productId: {
                                $cond: {
                                    if: { $eq: [{ $type: "$items.productId" }, "string"] },
                                    then: {
                                        $convert: {
                                            input: "$items.productId",
                                            to: "objectId",
                                            onError: "$items.productId",
                                            onNull: "$items.productId"
                                        }
                                    },
                                    else: "$items.productId"
                                }
                            },
                            quantity: "$items.quantity"
                        }
                    },
                    { $group: { _id: "$productId", totalSold: { $sum: "$quantity" } } },
                    { $match: { totalSold: { $gt: 0 } } },
                    { $sort: { totalSold: -1 } },
                    { $limit: 12 }
                ])
                .toArray();
            return Array.from(new Set(bestIds.map(p => (p._id ? p._id.toString() : "")).filter(Boolean)));
        } catch {
            return [];
        }
    });
};

/**
 * Single source of truth for caching "productsCatalog" (used by both warmUpCache and products.controller).
 * @param {any} db
 */
const buildProductsCatalog = async (db) => {
    return await withCache("productsCatalog", 300, async () => {
        const productsCollection = db.collection("products");
        const [prods, bestSellingIds] = await Promise.all([
            productsCollection
                .find({})
                .project({
                    title: 1,
                    price: 1,
                    discountPercentage: 1,
                    stock: 1,
                    thumbnail: 1,
                    colors: 1,
                    category: 1,
                    brand: 1,
                    rating: 1,
                    badge: 1,
                    createdAt: 1,
                    "meta.createdAt": 1
                })
                .sort({ _id: -1 })
                .toArray(),
            getBestSellingIds(db)
        ]);

        const bestSellingIdsSet = new Set(bestSellingIds);

        return prods.map(p => ({
            ...p,
            colors: (p.colors || []).map(c => ({
                name: c.name,
                hex: c.hex,
                image: c.image && c.image !== p.thumbnail ? c.image : undefined
            })),
            badge: p.badge || (bestSellingIdsSet.has(p._id ? p._id.toString() : "") ? "best-seller" : null)
        }));
    });
};

/**
 * Clears a specific cache key or all cache if no key provided.
 * @param {string} [key]
 */
const clearCache = (key) => {
    if (key) {
        bumpKeyEpoch(key);
        cache.delete(key);
    } else {
        globalEpoch += 1;
        cache.clear();
    }
};

/**
 * Clears multiple specific cache keys at once.
 * @param {string[]} keys
 */
const clearCacheKeys = (keys) => {
    if (!Array.isArray(keys)) return;
    for (const key of keys) {
        if (key) {
            bumpKeyEpoch(key);
            cache.delete(key);
        }
    }
};

/**
 * Clears all cache entries whose key starts with the given prefix.
 * @param {string} prefix
 */
const clearCacheByPrefix = (prefix) => {
    if (!prefix) return;
    for (const key of cache.keys()) {
        if (key.startsWith(prefix)) {
            bumpKeyEpoch(key);
            cache.delete(key);
        }
    }
    for (const key of inFlight.keys()) {
        if (key.startsWith(prefix)) {
            bumpKeyEpoch(key);
        }
    }
};

const getCacheStats = () => ({
    size: cache.size,
    maxEntries: MAX_CACHE_ENTRIES,
    inFlightCount: inFlight.size,
    keys: Array.from(cache.keys())
});

module.exports = {
    withCache,
    clearCache,
    clearCacheKeys,
    clearCacheByPrefix,
    warmUpCache,
    buildProductsCatalog,
    getBestSellingIds,
    sweepExpiredCache,
    getCacheStats
};
