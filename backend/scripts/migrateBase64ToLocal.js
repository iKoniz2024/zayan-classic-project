const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const { MongoClient, ObjectId, ServerApiVersion } = require("mongodb");
const dns = require("dns");
const { saveBase64ImageToDisk } = require("../utils/imageStorage");

try {
  dns.setServers(["8.8.8.8", "8.8.4.4"]);
} catch {}

const DEFAULT_MAP_PATH =
  process.env.MIGRATION_MAP_PATH ||
  (process.platform === "win32"
    ? path.join(os.tmpdir(), "zayan-base64-migration-map.json")
    : "/home/ubuntu/zayan-backups/base64-local-migration-map.json");

const ALLOWED_FORMATS = new Set(["jpeg", "jpg", "png", "webp", "gif", "avif"]);

function loadSharp() {
  try {
    return require("sharp");
  } catch {
    const frontendSharp = path.join(__dirname, "..", "..", "frontend", "node_modules", "sharp");
    return require(frontendSharp);
  }
}

function isBase64Image(val) {
  return typeof val === "string" && val.trim().startsWith("data:image/");
}

function decodeBase64Buffer(dataUri) {
  const m = dataUri.trim().match(/^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/);
  if (!m) return null;
  const buf = Buffer.from(m[1], "base64");
  return buf.length > 0 ? buf : null;
}

function verifyDiskFileChecksum(urlPath, uploadsRoot, expectedChecksum, expectedBytes) {
  if (!urlPath || typeof urlPath !== "string" || !urlPath.startsWith("/uploads/")) {
    return false;
  }
  const rel = urlPath.replace(/^\/uploads\//, "");
  const fullPath = path.resolve(uploadsRoot, rel);
  if (!fullPath.startsWith(path.resolve(uploadsRoot) + path.sep)) {
    return false;
  }
  if (!fs.existsSync(fullPath)) return false;
  const stat = fs.statSync(fullPath);
  if (!stat.isFile() || stat.size !== expectedBytes || stat.size <= 0) return false;
  const diskHash = crypto.createHash("sha256").update(fs.readFileSync(fullPath)).digest("hex");
  return diskHash === expectedChecksum;
}

function atomicWriteJournal(mapPath, entries) {
  const dirPath = path.dirname(mapPath);
  fs.mkdirSync(dirPath, { recursive: true });
  const tmpMap = `${mapPath}.tmp.${process.pid}`;
  const fd = fs.openSync(tmpMap, "w");
  try {
    fs.writeFileSync(fd, JSON.stringify(entries, null, 2), "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpMap, mapPath);

  // Fsync parent directory so the rename is metadata-durable on Linux/POSIX
  let dirFd = null;
  try {
    dirFd = fs.openSync(dirPath, "r");
    fs.fsyncSync(dirFd);
  } catch (err) {
    const winUnsupported =
      process.platform === "win32" &&
      err &&
      (err.code === "EPERM" || err.code === "EISDIR" || err.code === "EINVAL" || err.code === "EBADF");
    if (!winUnsupported) {
      throw err;
    }
  } finally {
    if (dirFd !== null) {
      fs.closeSync(dirFd);
    }
  }
}

function loadAndValidateJournal(mapPath, { initJournal = false } = {}) {
  if (!fs.existsSync(mapPath)) {
    if (!initJournal) {
      throw new Error(`Rollback journal not found at ${mapPath}. Run with --init-journal first.`);
    }
    atomicWriteJournal(mapPath, []);
    return [];
  }
  const raw = fs.readFileSync(mapPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`Corrupt rollback journal at ${mapPath}: expected JSON array`);
  }
  return parsed;
}

function resolveDocId(rawId) {
  if (typeof rawId === "string" && /^[a-fA-F0-9]{24}$/.test(rawId)) {
    return new ObjectId(rawId);
  }
  return rawId;
}

function getByDotPath(obj, dotPath) {
  return String(dotPath)
    .split(".")
    .reduce((cur, k) => (cur == null ? undefined : cur[k]), obj);
}

async function runMigration({
  db,
  dryRun = true,
  initJournal = false,
  mapPath = DEFAULT_MAP_PATH,
  uploadsRoot = path.join(__dirname, "..", "uploads"),
  writer = saveBase64ImageToDisk,
  sharpLib = null,
}) {
  const sharp = sharpLib || loadSharp();
  const report = {
    dryRun,
    base64Found: 0,
    migrated: 0,
    reconciled: 0,
    casConflicts: 0,
    alreadyLocalOrExternal: 0,
    failed: 0,
    verifiedOnDisk: 0,
    errors: [],
  };

  // Fail closed upfront if journal is missing (without --init-journal), corrupt, or unwritable
  let existingMap = [];
  if (!dryRun) {
    existingMap = loadAndValidateJournal(mapPath, { initJournal });
    atomicWriteJournal(mapPath, existingMap);

    // Reconcile any interrupted pending_db entries before scanning collections
    for (let i = 0; i < existingMap.length; i++) {
      const entry = existingMap[i];
      if (!entry || entry.status !== "pending_db") continue;

      const col = db.collection(entry.collection);
      const doc = await col.findOne(
        { _id: resolveDocId(entry.docId) },
        { projection: { [entry.fieldPath]: 1 } }
      );
      const currentVal = getByDotPath(doc, entry.fieldPath);

      if (currentVal === entry.newUrl) {
        existingMap[i] = { ...entry, status: "migrated", reconciledAt: new Date().toISOString() };
        atomicWriteJournal(mapPath, existingMap);
        report.reconciled++;
      } else if (
        currentVal === entry.originalBase64 &&
        verifyDiskFileChecksum(entry.newUrl, uploadsRoot, entry.checksum, entry.bytes)
      ) {
        const casRes = await col.updateOne(
          { _id: resolveDocId(entry.docId), [entry.fieldPath]: entry.originalBase64 },
          { $set: { [entry.fieldPath]: entry.newUrl } }
        );
        if (casRes && casRes.matchedCount === 1) {
          existingMap[i] = { ...entry, status: "migrated", reconciledAt: new Date().toISOString() };
          report.migrated++;
          report.reconciled++;
        } else {
          existingMap[i] = { ...entry, status: "conflict", reconciledAt: new Date().toISOString() };
          report.casConflicts++;
        }
        atomicWriteJournal(mapPath, existingMap);
      } else {
        existingMap[i] = { ...entry, status: "conflict", reconciledAt: new Date().toISOString() };
        report.casConflicts++;
        atomicWriteJournal(mapPath, existingMap);
      }
    }
  }

  function upsertJournalEntry(entry) {
    const idx = existingMap.findIndex(
      (e) =>
        e.collection === entry.collection &&
        e.docId === entry.docId &&
        e.fieldPath === entry.fieldPath &&
        e.newUrl === entry.newUrl
    );
    if (idx >= 0) {
      existingMap[idx] = entry;
    } else {
      existingMap.push(entry);
    }
    atomicWriteJournal(mapPath, existingMap);
  }

  async function migrateScalarField(col, docId, collectionName, fieldPath, val, folder) {
    if (!val || typeof val !== "string") return;
    if (!isBase64Image(val)) {
      report.alreadyLocalOrExternal++;
      return;
    }
    report.base64Found++;

    const buf = decodeBase64Buffer(val);
    if (!buf) {
      report.failed++;
      report.errors.push(`Invalid base64 payload at ${collectionName}:${docId}.${fieldPath}`);
      return;
    }

    let meta;
    try {
      meta = await sharp(buf).metadata();
    } catch (err) {
      report.failed++;
      report.errors.push(`Sharp decode failed at ${collectionName}:${docId}.${fieldPath}: ${err.message}`);
      return;
    }

    const fmt = String(meta?.format || "").toLowerCase();
    if (!ALLOWED_FORMATS.has(fmt) || !meta?.width || !meta?.height) {
      report.failed++;
      report.errors.push(`Unsupported or corrupt image at ${collectionName}:${docId}.${fieldPath} (format=${fmt})`);
      return;
    }

    if (dryRun) return;

    const checksum = crypto.createHash("sha256").update(buf).digest("hex");
    const newUrl = await writer(val, folder);

    if (!verifyDiskFileChecksum(newUrl, uploadsRoot, checksum, buf.length)) {
      report.failed++;
      report.errors.push(`Disk checksum/size verification failed at ${collectionName}:${docId}.${fieldPath}`);
      return;
    }

    report.verifiedOnDisk++;

    // Persist rollback journal entry (with exact originalBase64) BEFORE updating MongoDB
    const journalEntry = {
      collection: collectionName,
      docId: String(docId),
      fieldPath,
      checksum,
      bytes: buf.length,
      format: fmt,
      newUrl,
      originalBase64: val,
      status: "pending_db",
      migratedAt: new Date().toISOString(),
    };
    upsertJournalEntry(journalEntry);

    // Compare-and-set update against the exact original Base64 value
    const casRes = await col.updateOne(
      { _id: docId, [fieldPath]: val },
      { $set: { [fieldPath]: newUrl } }
    );

    if (!casRes || casRes.matchedCount !== 1) {
      report.casConflicts++;
      upsertJournalEntry({ ...journalEntry, status: "cas_conflict" });
      return;
    }

    report.migrated++;
    upsertJournalEntry({ ...journalEntry, status: "migrated" });
  }

  const collections = [
    {
      name: "products",
      handler: async (col, prod) => {
        await migrateScalarField(col, prod._id, "products", "thumbnail", prod.thumbnail, "products");
        await migrateScalarField(col, prod._id, "products", "sizeChart", prod.sizeChart, "products");
        if (Array.isArray(prod.images)) {
          for (let i = 0; i < prod.images.length; i++) {
            await migrateScalarField(col, prod._id, "products", `images.${i}`, prod.images[i], "products");
          }
        }
        if (Array.isArray(prod.colors)) {
          for (let i = 0; i < prod.colors.length; i++) {
            if (prod.colors[i] && typeof prod.colors[i] === "object") {
              await migrateScalarField(col, prod._id, "products", `colors.${i}.image`, prod.colors[i].image, "products");
            }
          }
        }
      },
    },
    {
      name: "categories",
      handler: async (col, cat) => {
        await migrateScalarField(col, cat._id, "categories", "image", cat.image, "categories");
        if (Array.isArray(cat.children)) {
          for (let i = 0; i < cat.children.length; i++) {
            if (cat.children[i] && typeof cat.children[i] === "object") {
              await migrateScalarField(col, cat._id, "categories", `children.${i}.image`, cat.children[i].image, "categories");
            }
          }
        }
      },
    },
    {
      name: "banners",
      handler: async (col, b) => {
        await migrateScalarField(col, b._id, "banners", "image", b.image, "banners");
      },
    },
    {
      name: "settings",
      handler: async (col, s) => {
        await migrateScalarField(col, s._id, "settings", "logo", s.logo, "settings");
      },
    },
  ];

  for (const { name, handler } of collections) {
    const col = db.collection(name);
    for await (const doc of col.find({})) {
      await handler(col, doc);
    }
  }

  return report;
}

if (require.main === module) {
  const execute = process.argv.includes("--execute");
  const initJournal = process.argv.includes("--init-journal");
  const dryRun = !execute && !initJournal ? true : process.argv.includes("--dry-run") || !execute;

  if (initJournal && !execute) {
    loadAndValidateJournal(DEFAULT_MAP_PATH, { initJournal: true });
    console.log(JSON.stringify({ initialized: true, mapPath: DEFAULT_MAP_PATH }, null, 2));
    process.exit(0);
  }

  if (!dryRun && !process.argv.includes("--confirm-atlas-backup")) {
    console.error("ERROR: --execute requires --confirm-atlas-backup after verifying a recent MongoDB Atlas snapshot.");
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
      const result = await runMigration({ db, dryRun, initJournal });
      console.log(JSON.stringify(result, null, 2));
      if (result.failed > 0) process.exitCode = 1;
    } finally {
      await client.close();
    }
  })().catch((err) => {
    console.error("Migration error:", err.message);
    process.exit(1);
  });
}

module.exports = { runMigration, verifyDiskFileChecksum, isBase64Image, loadAndValidateJournal };
