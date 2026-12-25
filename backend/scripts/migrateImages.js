const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const { MongoClient, ServerApiVersion } = require("mongodb");
const { connectDB } = require("../config/db");
const { migrateImagesToCloudinary } = require("../utils/imageStorage");
const { clearCache } = require("../utils/cache");

const isDryRun = process.argv.includes("--dry-run");

const getReadOnlyDb = async () => {
    const dbUser = encodeURIComponent(process.env.DB_USER || "");
    const dbPass = encodeURIComponent(process.env.DB_PASS || "");
    const uri = process.env.MONGODB_URI || `mongodb://${dbUser}:${dbPass}@cluster0-shard-00-00.iud5m.mongodb.net:27017,cluster0-shard-00-01.iud5m.mongodb.net:27017,cluster0-shard-00-02.iud5m.mongodb.net:27017/?ssl=true&replicaSet=atlas-6125aw-shard-0&authSource=admin`;
    const client = new MongoClient(uri, {
        maxPoolSize: 5,
        serverSelectionTimeoutMS: 5000,
        serverApi: { version: ServerApiVersion.v1, strict: false, deprecationErrors: true },
    });
    await client.connect();
    return { db: client.db("zayanClassicShop"), client };
};

(async () => {
    let readOnlyClient = null;
    try {
        let db;
        if (isDryRun) {
            const conn = await getReadOnlyDb();
            db = conn.db;
            readOnlyClient = conn.client;
        } else {
            db = await connectDB();
        }

        const report = await migrateImagesToCloudinary(db, {
            batchSize: 10,
            dryRun: isDryRun,
            onProgress: (p) => {
                console.log(`[${p.stage}] doc=${p.docId} migrated=${p.migratedDocs} skipped=${p.skippedDocs} failed=${p.failedCount}`);
            },
        });

        if (!isDryRun && report.migratedDocs > 0) {
            clearCache();
        }

        console.log("MIGRATION REPORT:", JSON.stringify(report, null, 2));
        if (readOnlyClient) await readOnlyClient.close();
        process.exit(report.failed && report.failed.length > 0 ? 1 : 0);
    } catch (err) {
        if (readOnlyClient) await readOnlyClient.close().catch(() => {});
        console.error("Migration aborted:", err.message);
        process.exit(1);
    }
})();
