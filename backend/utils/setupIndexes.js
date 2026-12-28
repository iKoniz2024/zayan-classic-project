const getExistingIndexes = async (collection) => {
    try {
        return await collection.indexes();
    } catch (err) {
        if (err && (err.code === 26 || err.codeName === "NamespaceNotFound")) {
            return [];
        }
        throw err;
    }
};

const ensureIndex = async (collection, keys, options = {}) => {
    const existing = await getExistingIndexes(collection);
    const targetKeyJson = JSON.stringify(keys);
    const alreadyExists = existing.some((idx) => JSON.stringify(idx.key) === targetKeyJson);
    if (!alreadyExists) {
        await collection.createIndex(keys, options);
    }
};

const ensureUniqueIndexSafely = async (collection, fieldName, keys) => {
    const existing = await getExistingIndexes(collection);
    const targetKeyJson = JSON.stringify(keys);
    const matching = existing.find((idx) => JSON.stringify(idx.key) === targetKeyJson);
    if (matching && matching.unique) {
        return;
    }

    const duplicates = await collection
        .aggregate([
            { $match: { [fieldName]: { $exists: true, $ne: null } } },
            { $group: { _id: `$${fieldName}`, count: { $sum: 1 } } },
            { $match: { count: { $gt: 1 } } },
            { $limit: 5 }
        ])
        .toArray();

    if (duplicates.length > 0) {
        if (!matching) {
            console.warn(
                `[setupIndexes] Duplicate values detected on ${collection.collectionName}.${fieldName}; creating non-unique index instead.`
            );
            await collection.createIndex(keys);
        }
    } else {
        if (matching) {
            await collection.dropIndex(matching.name);
        }
        await collection.createIndex(keys, { unique: true });
    }
};

/**
 * Safely backfills `shortId` in batches for legacy orders that were created
 * before `shortId` was persisted on insert. Idempotent and non-blocking.
 */
const backfillOrderShortIds = async (db) => {
    try {
        const ordersCollection = db.collection("orders");
        const BATCH_SIZE = 500;
        let totalUpdated = 0;

        while (true) {
            const batch = await ordersCollection
                .find({ shortId: { $exists: false } }, { projection: { _id: 1 } })
                .limit(BATCH_SIZE)
                .toArray();

            if (batch.length === 0) break;

            const ops = batch.map((doc) => ({
                updateOne: {
                    filter: { _id: doc._id, shortId: { $exists: false } },
                    update: { $set: { shortId: doc._id.toString().slice(-8).toUpperCase() } }
                }
            }));

            const res = await ordersCollection.bulkWrite(ops, { ordered: false });
            totalUpdated += res.modifiedCount || 0;

            if (batch.length < BATCH_SIZE) break;
        }

        if (totalUpdated > 0) {
            console.log(`[backfillOrderShortIds] Backfilled shortId for ${totalUpdated} legacy orders.`);
        }
    } catch (error) {
        console.error("[backfillOrderShortIds] Error backfilling legacy orders:", error);
    }
};

const setupIndexes = async (db) => {
    try {
        console.log("Setting up MongoDB indexes...");

        const productsCollection = db.collection("products");
        const ordersCollection = db.collection("orders");
        const cartsCollection = db.collection("carts");
        const usersCollection = db.collection("users");
        const categoriesCollection = db.collection("categories");
        const bannersCollection = db.collection("banners");
        const emailJobsCollection = db.collection("email_jobs");

        // Indexes for products collection
        await ensureIndex(productsCollection, { category: 1, _id: -1 });
        await ensureIndex(productsCollection, { category: 1, price: 1 });
        await ensureIndex(productsCollection, { category: 1, price: -1 });
        await ensureIndex(productsCollection, { brand: 1, _id: -1 });
        await ensureIndex(productsCollection, { title: "text", brand: "text" });
        await ensureIndex(productsCollection, { "meta.createdAt": -1 });
        await ensureIndex(productsCollection, { price: 1 });
        await ensureIndex(productsCollection, { price: -1 });
        await ensureIndex(productsCollection, { discountPercentage: -1 });
        await ensureIndex(productsCollection, { stock: 1, discountPercentage: -1 });
        await ensureIndex(productsCollection, { stock: 1, _id: -1 });
        await ensureIndex(productsCollection, { rating: -1 });
        await ensureIndex(productsCollection, { rating: -1, _id: -1 });

        // Indexes for orders collection
        await ensureIndex(ordersCollection, { "items.productId": 1 });
        await ensureIndex(ordersCollection, { createdAt: -1 });
        await ensureIndex(ordersCollection, { orderStatus: 1, createdAt: -1 });
        await ensureIndex(ordersCollection, { userId: 1, createdAt: -1 });
        await ensureIndex(ordersCollection, { guestPhone: 1, createdAt: -1 });
        await ensureIndex(ordersCollection, { "shippingAddress.phone": 1, createdAt: -1 });
        await ensureIndex(ordersCollection, { shortId: 1 }, { sparse: true });
        await ensureIndex(ordersCollection, { idempotencyKey: 1 }, { unique: true, sparse: true });
        await ensureIndex(
            ordersCollection,
            { "abandonedConversion.status": 1, "abandonedConversion.nextAttemptAt": 1, createdAt: 1 },
            { partialFilterExpression: { "abandonedConversion.status": "pending" } }
        );

        // Indexes for carts, users, categories, and banners collections
        await ensureUniqueIndexSafely(cartsCollection, "userId", { userId: 1 });
        await ensureUniqueIndexSafely(usersCollection, "email", { email: 1 });
        await ensureIndex(usersCollection, { createdAt: -1 });
        await ensureIndex(categoriesCollection, { createdAt: -1 });
        await ensureIndex(categoriesCollection, { slug: 1 });
        await ensureIndex(bannersCollection, { createdAt: -1 });
        await ensureIndex(emailJobsCollection, { status: 1, nextRunAt: 1, lockExpiresAt: 1 });
        await ensureIndex(emailJobsCollection, { idempotencyKey: 1, status: 1, sentAt: 1 });
        await ensureIndex(
            emailJobsCollection,
            { updatedAt: 1 },
            {
                expireAfterSeconds: 30 * 24 * 60 * 60,
                partialFilterExpression: { status: { $in: ["sent", "failed"] } },
            }
        );
        await ensureIndex(
            emailJobsCollection,
            { idempotencyKey: 1 },
            {
                unique: true,
                partialFilterExpression: { status: { $in: ["pending", "processing"] } },
            }
        );

        // Indexes for abandoned_checkouts collection (unique session + 14-day TTL)
        const abandonedCheckoutsCollection = db.collection("abandoned_checkouts");
        await ensureIndex(abandonedCheckoutsCollection, { checkoutSessionId: 1 }, { unique: true });
        await ensureIndex(abandonedCheckoutsCollection, { status: 1, updatedAt: -1 });
        await ensureIndex(
            abandonedCheckoutsCollection,
            { updatedAt: 1 },
            { expireAfterSeconds: 14 * 24 * 60 * 60 }
        );

        console.log("MongoDB indexes setup successfully.");
    } catch (error) {
        console.error("Error setting up MongoDB indexes:", error);
        throw error;
    }
};

module.exports = { setupIndexes, backfillOrderShortIds };
