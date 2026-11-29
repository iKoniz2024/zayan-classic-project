const { MongoClient, ServerApiVersion } = require("mongodb");
const dns = require('dns');
const { setupIndexes } = require("../utils/setupIndexes");
const { warmUpCache } = require("../utils/cache");

try {
    dns.setServers(['8.8.8.8', '8.8.4.4']);
} catch (e) { }

const dbUser = encodeURIComponent(process.env.DB_USER || "");
const dbPass = encodeURIComponent(process.env.DB_PASS || "");

// Using standard MongoDB URI to bypass DNS SRV blocking issues or environment variable
const uri = process.env.MONGODB_URI || `mongodb://${dbUser}:${dbPass}@cluster0-shard-00-00.iud5m.mongodb.net:27017,cluster0-shard-00-01.iud5m.mongodb.net:27017,cluster0-shard-00-02.iud5m.mongodb.net:27017/?ssl=true&replicaSet=atlas-6125aw-shard-0&authSource=admin`;

const client = new MongoClient(uri, {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: false,
        deprecationErrors: true,
    },
});

let db;

async function connectDB() {
    if (db) return db;
    await client.connect();
    db = client.db("zayanClassicShop");

    console.log("MongoDB Connected");

    // Setup Indexes
    await setupIndexes(db);

    // Warm up cache in background on startup
    warmUpCache(db).catch(err => console.error("Startup warmup failed:", err));

    return db;
}

function getDB() {
    return db;
}

module.exports = { connectDB, getDB };
