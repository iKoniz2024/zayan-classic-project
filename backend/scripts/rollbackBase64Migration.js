const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const { MongoClient, ObjectId, ServerApiVersion } = require("mongodb");
const dns = require("dns");

try {
  dns.setServers(["8.8.8.8", "8.8.4.4"]);
} catch {}

const DEFAULT_MAP_PATH =
  process.env.MIGRATION_MAP_PATH ||
  (process.platform === "win32"
    ? path.join(os.tmpdir(), "zayan-base64-migration-map.json")
    : "/home/ubuntu/zayan-backups/base64-local-migration-map.json");

function resolveDocId(rawId) {
  if (typeof rawId === "string" && /^[a-fA-F0-9]{24}$/.test(rawId)) {
    return new ObjectId(rawId);
  }
  return rawId;
}

function decodeBase64Checksum(dataUri) {
  const m = typeof dataUri === "string" ? dataUri.trim().match(/^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/) : null;
  if (!m) return null;
  const buf = Buffer.from(m[1], "base64");
  return {
    bytes: buf.length,
    checksum: crypto.createHash("sha256").update(buf).digest("hex"),
  };
}

async function runRollback({
  db,
  dryRun = true,
  mapPath = DEFAULT_MAP_PATH,
}) {
  if (!fs.existsSync(mapPath)) {
    throw new Error(`Rollback journal not found at ${mapPath}`);
  }

  let entries;
  try {
    entries = JSON.parse(fs.readFileSync(mapPath, "utf8"));
  } catch (err) {
    throw new Error(`Corrupt rollback journal at ${mapPath}: ${err.message}`);
  }
  if (!Array.isArray(entries)) {
    throw new Error(`Corrupt rollback journal at ${mapPath}: expected JSON array`);
  }

  const report = {
    dryRun,
    totalMapped: entries.length,
    restored: 0,
    alreadyRestoredOrChanged: 0,
    invalidJournalEntries: 0,
    errors: [],
  };

  for (const entry of entries) {
    if (entry.status === "cas_conflict" || entry.status === "conflict") {
      report.alreadyRestoredOrChanged++;
      continue;
    }

    const { collection, docId, fieldPath, checksum, bytes, newUrl, originalBase64 } = entry;
    if (!collection || !docId || !fieldPath || !checksum || !newUrl || !originalBase64) {
      report.invalidJournalEntries++;
      report.errors.push(`Incomplete journal entry for ${collection}:${docId}.${fieldPath}`);
      continue;
    }

    const decoded = decodeBase64Checksum(originalBase64);
    if (!decoded || decoded.bytes !== bytes || decoded.checksum !== checksum) {
      report.invalidJournalEntries++;
      report.errors.push(`Journal originalBase64 checksum mismatch for ${collection}:${docId}.${fieldPath}`);
      continue;
    }

    const col = db.collection(collection);
    const idFilter = resolveDocId(docId);
    const currentDoc = await col.findOne({ _id: idFilter, [fieldPath]: newUrl }, { projection: { _id: 1 } });
    if (!currentDoc) {
      report.alreadyRestoredOrChanged++;
      continue;
    }

    if (dryRun) {
      report.restored++;
      continue;
    }

    // Compare-and-set restore: only overwrite if field still holds migrated newUrl
    const casRes = await col.updateOne(
      { _id: idFilter, [fieldPath]: newUrl },
      { $set: { [fieldPath]: originalBase64 } }
    );
    if (casRes && casRes.matchedCount === 1) {
      report.restored++;
    } else {
      report.alreadyRestoredOrChanged++;
    }
  }

  return report;
}

if (require.main === module) {
  const execute = process.argv.includes("--execute");
  const dryRun = process.argv.includes("--dry-run") || !execute;

  if (!dryRun && !process.argv.includes("--confirm-atlas-backup")) {
    console.error("ERROR: --execute requires --confirm-atlas-backup.");
    process.exit(1);
  }

  const dbUser = encodeURIComponent(process.env.DB_USER || "");
  const dbPass = encodeURIComponent(process.env.DB_PASS || "");
  const uri =
    process.env.MONGODB_URI ||
    `mongodb://${dbUser}:${dbPass}@cluster0-shard-00-00.iud5m.mongodb.net:27017,cluster0-shard-00-01.iud5m.mongodb.net:27017,cluster0-shard-00-02.iud5m.mongodb.net:27017/?ssl=true&replicaSet=atlas-6125aw-shard-0&authSource=admin`;

  (async () => {
    const client = new MongoClient(uri, {
      serverSelectionTimeoutMS: 5000,
      serverApi: { version: ServerApiVersion.v1 },
    });
    await client.connect();
    try {
      const db = client.db("zayanClassicShop");
      const result = await runRollback({ db, dryRun });
      console.log(JSON.stringify(result, null, 2));
      if (result.invalidJournalEntries > 0) process.exitCode = 1;
    } finally {
      await client.close();
    }
  })().catch((err) => {
    console.error("Rollback error:", err.message);
    process.exit(1);
  });
}

module.exports = { runRollback };
