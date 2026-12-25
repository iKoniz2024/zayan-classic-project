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

const FORMAT_TO_MIME = {
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};

function resolveDocId(rawId) {
  if (typeof rawId === "string" && /^[a-fA-F0-9]{24}$/.test(rawId)) {
    return new ObjectId(rawId);
  }
  return rawId;
}

async function runRollback({
  db,
  dryRun = true,
  mapPath = DEFAULT_MAP_PATH,
  uploadsRoot = path.join(__dirname, "..", "uploads"),
}) {
  if (!fs.existsSync(mapPath)) {
    throw new Error(`Migration map not found at ${mapPath}`);
  }

  const entries = JSON.parse(fs.readFileSync(mapPath, "utf8"));
  if (!Array.isArray(entries)) {
    throw new Error("Invalid migration map format");
  }

  const report = {
    dryRun,
    totalMapped: entries.length,
    restored: 0,
    alreadyRestoredOrChanged: 0,
    missingOrChecksumMismatch: 0,
    errors: [],
  };

  for (const entry of entries) {
    const { collection, docId, fieldPath, checksum, bytes, format, newUrl } = entry;
    if (!collection || !docId || !fieldPath || !checksum || !newUrl) {
      report.missingOrChecksumMismatch++;
      report.errors.push(`Incomplete map entry for ${collection}:${docId}.${fieldPath}`);
      continue;
    }

    const rel = newUrl.replace(/^\/uploads\//, "");
    const diskPath = path.resolve(uploadsRoot, rel);
    if (!diskPath.startsWith(path.resolve(uploadsRoot) + path.sep) || !fs.existsSync(diskPath)) {
      report.missingOrChecksumMismatch++;
      report.errors.push(`Missing local file for rollback: ${diskPath}`);
      continue;
    }

    const buf = fs.readFileSync(diskPath);
    const actualHash = crypto.createHash("sha256").update(buf).digest("hex");
    if (buf.length !== bytes || actualHash !== checksum) {
      report.missingOrChecksumMismatch++;
      report.errors.push(`Checksum/size mismatch on ${diskPath}`);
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

    const mime = FORMAT_TO_MIME[String(format || "").toLowerCase()] || "image/jpeg";
    const dataUri = `data:${mime};base64,${buf.toString("base64")}`;
    const casRes = await col.updateOne(
      { _id: idFilter, [fieldPath]: newUrl },
      { $set: { [fieldPath]: dataUri } }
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
      if (result.missingOrChecksumMismatch > 0) process.exitCode = 1;
    } finally {
      await client.close();
    }
  })().catch((err) => {
    console.error("Rollback error:", err.message);
    process.exit(1);
  });
}

module.exports = { runRollback };
