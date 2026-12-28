const { MongoClient, ServerApiVersion } = require("mongodb");
const dns = require('dns');
const { setupIndexes, backfillOrderShortIds } = require("../utils/setupIndexes");
const { warmUpCache } = require("../utils/cache");
const { startMailWorker } = require("./mail");

try {
    dns.setServers(['8.8.8.8', '8.8.4.4']);
} catch (e) { }

const dbUser = encodeURIComponent(process.env.DB_USER || "");
const dbPass = encodeURIComponent(process.env.DB_PASS || "");

// Using standard MongoDB URI to bypass DNS SRV blocking issues or environment variable
const uri = process.env.MONGODB_URI || `mongodb://${dbUser}:${dbPass}@cluster0-shard-00-00.iud5m.mongodb.net:27017,cluster0-shard-00-01.iud5m.mongodb.net:27017,cluster0-shard-00-02.iud5m.mongodb.net:27017/?ssl=true&replicaSet=atlas-6125aw-shard-0&authSource=admin`;

const client = new MongoClient(uri, {
    maxPoolSize: 20,
    minPoolSize: 2,
    maxIdleTimeMS: 30000,
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 10000,
    socketTimeoutMS: 20000,
    serverApi: {
        version: ServerApiVersion.v1,
        strict: false,
        deprecationErrors: true,
    },
});

let db;
let connectPromise = null;

client.on("error", (err) => {
    console.error("[MongoDB Client Error]:", err?.message || err);
});

client.on("topologyClosed", () => {
    console.warn("[MongoDB Topology Closed] Connection pool closed.");
});

async function connectDB() {
    if (db) return db;
    if (connectPromise) return connectPromise;

    connectPromise = (async () => {
        try {
            await client.connect();
            const database = client.db("zayanClassicShop");

            console.log("MongoDB Connected");

            // Setup Indexes before exposing db to callers
            await setupIndexes(database);

            db = database;

            // Warm up cache, backfill legacy order shortIds, and start persistent mail & conversion recovery workers on startup
            warmUpCache(database).catch(err => console.error("Startup warmup failed:", err));
            backfillOrderShortIds(database).catch(err => console.error("Order shortId backfill failed:", err));
            startMailWorker(database);
            try {
                const { startAbandonedConversionRecoveryWorker } = require("../controllers/orders.controller");
                startAbandonedConversionRecoveryWorker(database);
            } catch (err) {
                console.error("Abandoned conversion recovery worker failed to start:", err);
            }

            return db;
        } catch (err) {
            connectPromise = null;
            throw err;
        }
    })();

    return connectPromise;
}

function getDB() {
    return db;
}

function getClient() {
    return client;
}

async function closeDB() {
    db = undefined;
    connectPromise = null;
    try {
        await client.close();
    } catch (err) {
        console.error("[MongoDB Close Error]:", err?.message || err);
    }
}

module.exports = { connectDB, getDB, getClient, closeDB };
