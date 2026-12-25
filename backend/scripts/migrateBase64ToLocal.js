const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const { MongoClient, ServerApiVersion } = require("mongodb");
const dns = require("dns");
const { saveBase64ImageToDisk } = require("../utils/imageStorage");

try {
  dns.setServers(["8.8.8.8", "8.8.4.4"]);
} catch {}

const os = require("os");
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

async function runMigration({
  db,
  dryRun = true,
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
    casConflicts: 0,
    alreadyLocalOrExternal: 0,
    failed: 0,
    verifiedOnDisk: 0,
    errors: [],
  };

  let existingMap = [];
  if (!dryRun && fs.existsSync(mapPath)) {
    try {
      existingMap = JSON.parse(fs.readFileSync(mapPath, "utf8"));
      if (!Array.isArray(existingMap)) existingMap = [];
    } catch {
      existingMap = [];
    }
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

    // Compare-and-set update against the exact original Base64 value
    const casRes = await col.updateOne(
      { _id: docId, [fieldPath]: val },
      { $set: { [fieldPath]: newUrl } }
    );

    if (!casRes || casRes.matchedCount !== 1) {
      report.casConflicts++;
      return;
    }

    report.migrated++;
    existingMap.push({
      collection: collectionName,
      docId: String(docId),
      fieldPath,
      checksum,
      bytes: buf.length,
      format: fmt,
      newUrl,
      migratedAt: new Date().toISOString(),
    });
  }

  const flushMap = () => {
    if (dryRun || existingMap.length === 0) return;
    fs.mkdirSync(path.dirname(mapPath), { recursive: true });
    const tmpMap = `${mapPath}.tmp`;
    fs.writeFileSync(tmpMap, JSON.stringify(existingMap, null, 2));
    fs.renameSync(tmpMap, mapPath);
  };

  // 1. Products (cursor-streamed + incremental map flush)
  const productsCol = db.collection("products");
  for await (const prod of productsCol.find({})) {
    const beforeCount = existingMap.length;
    await migrateScalarField(productsCol, prod._id, "products", "thumbnail", prod.thumbnail, "products");
    await migrateScalarField(productsCol, prod._id, "products", "sizeChart", prod.sizeChart, "products");
    if (Array.isArray(prod.images)) {
      for (let i = 0; i < prod.images.length; i++) {
        await migrateScalarField(productsCol, prod._id, "products", `images.${i}`, prod.images[i], "products");
      }
    }
    if (Array.isArray(prod.colors)) {
      for (let i = 0; i < prod.colors.length; i++) {
        if (prod.colors[i] && typeof prod.colors[i] === "object") {
          await migrateScalarField(productsCol, prod._id, "products", `colors.${i}.image`, prod.colors[i].image, "products");
        }
      }
    }
    if (existingMap.length > beforeCount) flushMap();
  }

  // 2. Categories
  const categoriesCol = db.collection("categories");
  for await (const cat of categoriesCol.find({})) {
    const beforeCount = existingMap.length;
    await migrateScalarField(categoriesCol, cat._id, "categories", "image", cat.image, "categories");
    if (Array.isArray(cat.children)) {
      for (let i = 0; i < cat.children.length; i++) {
        if (cat.children[i] && typeof cat.children[i] === "object") {
          await migrateScalarField(categoriesCol, cat._id, "categories", `children.${i}.image`, cat.children[i].image, "categories");
        }
      }
    }
    if (existingMap.length > beforeCount) flushMap();
  }

  // 3. Banners
  const bannersCol = db.collection("banners");
  for await (const b of bannersCol.find({})) {
    const beforeCount = existingMap.length;
    await migrateScalarField(bannersCol, b._id, "banners", "image", b.image, "banners");
    if (existingMap.length > beforeCount) flushMap();
  }

  // 4. Settings
  const settingsCol = db.collection("settings");
  for await (const s of settingsCol.find({})) {
    const beforeCount = existingMap.length;
    await migrateScalarField(settingsCol, s._id, "settings", "logo", s.logo, "settings");
    if (existingMap.length > beforeCount) flushMap();
  }

  return report;
}

if (require.main === module) {
  const execute = process.argv.includes("--execute");
  const dryRun = process.argv.includes("--dry-run") || !execute;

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
      const result = await runMigration({ db, dryRun });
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

module.exports = { runMigration, verifyDiskFileChecksum, isBase64Image };
