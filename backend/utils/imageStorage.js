const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const UPLOADS_ROOT = path.join(__dirname, "..", "uploads");
const BASE64_IMAGE_REGEX = /^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB limit (matches Express JSON & Cloudinary free tier)
const UPLOAD_TIMEOUT_MS = 20000;
const MAX_UPLOAD_RETRIES = 2;

const MIME_TO_EXT = {
    jpeg: "jpg",
    jpg: "jpg",
    png: "png",
    webp: "webp",
    gif: "gif",
    avif: "avif",
};

const getCloudinaryConfig = () => {
    const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || "").trim();
    const apiKey = (process.env.CLOUDINARY_API_KEY || "").trim();
    const apiSecret = (process.env.CLOUDINARY_API_SECRET || "").trim();
    if (cloudName && apiKey && apiSecret) {
        return { cloudName, apiKey, apiSecret };
    }
    return null;
};

const isCloudinaryConfigured = () => Boolean(getCloudinaryConfig());

/**
 * Signs parameters for Cloudinary REST API using SHA-1 per official Cloudinary spec:
 * sort params alphabetically (excluding file, api_key, resource_type, cloud_name),
 * join with `&`, append `apiSecret`, and SHA-1 hex digest.
 */
const signCloudinaryParams = (params, apiSecret) => {
    const sorted = Object.keys(params)
        .filter((k) => params[k] !== undefined && params[k] !== "")
        .sort()
        .map((k) => `${k}=${params[k]}`)
        .join("&");
    return crypto.createHash("sha1").update(`${sorted}${apiSecret}`).digest("hex");
};

/**
 * Extracts Cloudinary `public_id` from a `res.cloudinary.com` URL,
 * safely stripping any transformation segments and version prefix (`v123456/`).
 */
const extractCloudinaryPublicId = (imageUrl) => {
    if (!imageUrl || typeof imageUrl !== "string" || !imageUrl.includes("res.cloudinary.com/")) {
        return null;
    }
    const uploadMarker = "/image/upload/";
    const idx = imageUrl.indexOf(uploadMarker);
    if (idx === -1) return null;

    let remainder = imageUrl.slice(idx + uploadMarker.length).split("?")[0];
    const parts = remainder.split("/").filter(Boolean);
    if (parts.length === 0) return null;

    // Strip leading transformation segments and version segment (v123456)
    const vIdx = parts.findIndex((seg) => /^v\d+$/.test(seg));
    if (vIdx !== -1) {
        const pathParts = parts.slice(vIdx + 1);
        return pathParts.length > 0 ? pathParts.join("/").replace(/\.[a-zA-Z0-9]+$/, "") : null;
    }

    const zIdx = parts.indexOf("zayan-classic");
    if (zIdx !== -1) {
        return parts.slice(zIdx).join("/").replace(/\.[a-zA-Z0-9]+$/, "");
    }

    const isTransformSeg = (seg) =>
        seg.includes(",") || /^(?:[a-z]{1,3}_[^/]+|t_[^/]+|fl_[^/]+)$/.test(seg);
    let start = 0;
    while (start < parts.length - 1 && isTransformSeg(parts[start])) {
        start++;
    }
    const pathParts = parts.slice(start);
    if (pathParts.length === 0) return null;
    return pathParts.join("/").replace(/\.[a-zA-Z0-9]+$/, "");
};

/**
 * Uploads a Base64 data URL or local file data URI to Cloudinary with:
 * - Content SHA-256 `public_id` deduplication
 * - 10 MB decoded size enforcement
 * - 20s request timeout & bounded retry (max 2 retries on 429/5xx/network errors)
 */
const uploadToCloudinary = async (dataUri, folder = "misc", contentHash = "") => {
    const cfg = getCloudinaryConfig();
    if (!cfg) return null;

    const matches = typeof dataUri === "string" ? dataUri.match(BASE64_IMAGE_REGEX) : null;
    if (matches && matches[2]) {
        const approxBytes = Math.floor((matches[2].length * 3) / 4);
        if (approxBytes > MAX_IMAGE_BYTES) {
            throw new Error(`Image exceeds ${MAX_IMAGE_BYTES / (1024 * 1024)}MB upload limit`);
        }
    }

    const cleanFolder = `zayan-classic/${String(folder).replace(/[^a-zA-Z0-9_-]/g, "") || "misc"}`;
    const publicId = contentHash || crypto.createHash("sha256").update(dataUri).digest("hex").slice(0, 20);

    let lastError = null;
    for (let attempt = 0; attempt <= MAX_UPLOAD_RETRIES; attempt++) {
        try {
            const timestamp = Math.floor(Date.now() / 1000);
            const paramsToSign = {
                folder: cleanFolder,
                overwrite: "false",
                public_id: publicId,
                timestamp,
            };
            const signature = signCloudinaryParams(paramsToSign, cfg.apiSecret);

            const form = new FormData();
            form.append("file", dataUri);
            form.append("api_key", cfg.apiKey);
            form.append("timestamp", String(timestamp));
            form.append("signature", signature);
            form.append("folder", cleanFolder);
            form.append("public_id", publicId);
            form.append("overwrite", "false");

            const res = await fetch(`https://api.cloudinary.com/v1_1/${cfg.cloudName}/image/upload`, {
                method: "POST",
                body: form,
                signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
            });

            if (res.ok) {
                const json = await res.json();
                const secureUrl = json.secure_url || json.url || null;
                if (!secureUrl || !secureUrl.startsWith("https://")) {
                    throw new Error("Cloudinary response missing valid secure_url");
                }
                return secureUrl;
            }

            const errText = await res.text().catch(() => res.statusText);
            lastError = new Error(`Cloudinary upload failed (${res.status}): ${errText}`);

            // Do not retry 4xx auth/validation errors (except 429 rate limit)
            if (res.status >= 400 && res.status < 500 && res.status !== 429) {
                throw lastError;
            }
        } catch (err) {
            lastError = err;
            if (err.message && /Cloudinary upload failed \(4\d\d\)/.test(err.message) && !err.message.includes("(429)")) {
                throw err;
            }
        }

        if (attempt < MAX_UPLOAD_RETRIES) {
            await new Promise((r) => setTimeout(r, 300 * Math.pow(3, attempt)));
        }
    }

    throw lastError;
};

/**
 * Deletes an image from Cloudinary by URL.
 */
const deleteCloudinaryImage = async (imageUrl) => {
    const cfg = getCloudinaryConfig();
    if (!cfg) return false;

    const publicId = extractCloudinaryPublicId(imageUrl);
    if (!publicId) return false;

    try {
        const timestamp = Math.floor(Date.now() / 1000);
        const signature = signCloudinaryParams({ public_id: publicId, timestamp }, cfg.apiSecret);

        const form = new FormData();
        form.append("public_id", publicId);
        form.append("api_key", cfg.apiKey);
        form.append("timestamp", String(timestamp));
        form.append("signature", signature);

        const res = await fetch(`https://api.cloudinary.com/v1_1/${cfg.cloudName}/image/destroy`, {
            method: "POST",
            body: form,
            signal: AbortSignal.timeout(10000),
        });
        return res.ok;
    } catch {
        return false;
    }
};

/**
 * Checks whether any document in MongoDB still references `imageUrl` before deleting
 * from Cloudinary, preventing broken images when content-hash deduplication is shared.
 */
const safeDeleteCloudinaryImage = async (db, imageUrl, excludeDocId = null) => {
    if (!db || !imageUrl || typeof imageUrl !== "string" || !imageUrl.includes("res.cloudinary.com/")) {
        return { deleted: false, reason: "not_cloudinary_url" };
    }

    const excludeFilter = excludeDocId ? { _id: { $ne: excludeDocId } } : {};
    const [inProducts, inBanners, inCats, inSettings, inOrders] = await Promise.all([
        db.collection("products").findOne({
            ...excludeFilter,
            $or: [{ thumbnail: imageUrl }, { images: imageUrl }, { "colors.image": imageUrl }],
        }, { projection: { _id: 1 } }),
        db.collection("banners").findOne({ ...excludeFilter, image: imageUrl }, { projection: { _id: 1 } }),
        db.collection("categories").findOne({ ...excludeFilter, image: imageUrl }, { projection: { _id: 1 } }),
        db.collection("settings").findOne({ ...excludeFilter, logo: imageUrl }, { projection: { _id: 1 } }),
        db.collection("orders").findOne({
            ...excludeFilter,
            $or: [{ "items.thumbnail": imageUrl }, { "items.colorImage": imageUrl }],
        }, { projection: { _id: 1 } }),
    ]);

    if (inProducts || inBanners || inCats || inSettings || inOrders) {
        return { deleted: false, reason: "still_referenced" };
    }

    const ok = await deleteCloudinaryImage(imageUrl);
    return { deleted: ok, reason: ok ? "deleted" : "destroy_failed" };
};

/**
 * Decodes a Base64 data URL image and writes it to `backend/uploads/<folder>/`
 * as a local fallback when Cloudinary is unavailable or not configured.
 */
const saveBase64ImageToDisk = async (value, folder = "misc") => {
    if (!value || typeof value !== "string") return value;
    const trimmed = value.trim();
    if (!trimmed.startsWith("data:image/")) return value;

    const matches = trimmed.match(BASE64_IMAGE_REGEX);
    if (!matches || matches.length !== 3) return value;

    const rawSubType = matches[1].toLowerCase();
    const ext = MIME_TO_EXT[rawSubType];
    if (!ext) {
        throw new Error(`Unsupported or unsafe image format: ${rawSubType}`);
    }
    const buffer = Buffer.from(matches[2], "base64");
    if (!buffer || buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
        throw new Error("Invalid or oversized image payload");
    }

    const hash = crypto.createHash("sha256").update(buffer).digest("hex").slice(0, 20);
    const safeFolder = String(folder).replace(/[^a-zA-Z0-9_-]/g, "") || "misc";
    const targetDir = path.join(UPLOADS_ROOT, safeFolder);

    await fs.promises.mkdir(targetDir, { recursive: true });

    // Always generate a unique filename per upload/replacement and refuse to overwrite existing files
    for (let attempt = 0; attempt < 5; attempt++) {
        const uniqueSuffix = crypto.randomBytes(4).toString("hex");
        const fileName = `${hash}-${uniqueSuffix}.${ext}`;
        const filePath = path.join(targetDir, fileName);
        try {
            await fs.promises.writeFile(filePath, buffer, { flag: "wx" });
            return `/uploads/${safeFolder}/${fileName}`;
        } catch (err) {
            if (err && err.code === "EEXIST") continue;
            throw err;
        }
    }

    throw new Error("Failed to allocate unique immutable image filename");
};

/**
 * Processes an incoming image value:
 * - If Cloudinary is configured: uploads Base64 data URIs (or local `/uploads/...` files) to Cloudinary,
 *   falling back to local disk if Cloudinary is unreachable.
 * - Otherwise: converts Base64 data URIs to `/uploads/<folder>/<hash>.<ext>` on local disk.
 */
const processImage = async (value, folder = "misc", { strictCloud = false } = {}) => {
    if (!value || typeof value !== "string") return value;
    const trimmed = value.trim();

    if (isCloudinaryConfigured()) {
        if (trimmed.startsWith("data:image/")) {
            const matches = trimmed.match(BASE64_IMAGE_REGEX);
            const buffer = matches && matches[2] ? Buffer.from(matches[2], "base64") : null;
            const hash = buffer ? crypto.createHash("sha256").update(buffer).digest("hex").slice(0, 20) : "";
            try {
                const url = await uploadToCloudinary(trimmed, folder, hash);
                if (url) return url;
            } catch (err) {
                if (strictCloud) throw err;
                console.error(`[imageStorage] Cloudinary fallback to local disk: ${err.message}`);
            }
            return saveBase64ImageToDisk(trimmed, folder);
        }

        if (trimmed.startsWith("/uploads/")) {
            const rel = trimmed.replace(/^\/uploads\//, "");
            const localPath = path.resolve(UPLOADS_ROOT, rel);
            if (localPath.startsWith(path.resolve(UPLOADS_ROOT) + path.sep) && fs.existsSync(localPath)) {
                const buf = await fs.promises.readFile(localPath);
                const ext = path.extname(localPath).replace(".", "").toLowerCase() || "jpg";
                const mime = ext === "jpg" ? "jpeg" : ext;
                const hash = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 20);
                const dataUri = `data:image/${mime};base64,${buf.toString("base64")}`;
                try {
                    const url = await uploadToCloudinary(dataUri, folder, hash);
                    if (url) return url;
                } catch (err) {
                    if (strictCloud) throw err;
                    console.error(`[imageStorage] Cloudinary upload for ${trimmed} failed: ${err.message}`);
                }
            }
        }
        return value;
    }

    if (strictCloud) {
        throw new Error("Cloudinary credentials are not configured");
    }
    return await saveBase64ImageToDisk(value, folder);
};

const processProductImages = async ({ thumbnail, images, colors, sizeChart }, options = {}) => {
    const [cleanThumbnail, cleanImages, cleanColors, cleanSizeChart] = await Promise.all([
        thumbnail !== undefined ? processImage(thumbnail, "products", options) : Promise.resolve(undefined),
        Array.isArray(images)
            ? Promise.all(images.map((img) => processImage(img, "products", options)))
            : Promise.resolve(undefined),
        Array.isArray(colors)
            ? Promise.all(
                colors.map(async (c) => {
                    if (!c || typeof c !== "object") return c;
                    return {
                        ...c,
                        image: c.image ? await processImage(c.image, "products", options) : c.image,
                    };
                })
            )
            : Promise.resolve(undefined),
        sizeChart !== undefined ? processImage(sizeChart, "products", options) : Promise.resolve(undefined),
    ]);

    return {
        thumbnail: cleanThumbnail,
        images: cleanImages,
        colors: cleanColors,
        sizeChart: cleanSizeChart,
    };
};

/**
 * Idempotent, resumable, batch-based, distributed-lock-safe Cloudinary migration.
 * - Acquires a lock in `migrations` collection so concurrent instances cannot overlap.
 * - Updates MongoDB only after verified `https://res.cloudinary.com/...` upload.
 * - Preserves original local files on disk until manual verification.
 * - Reports progress and per-document failures for recovery.
 */
const migrateImagesToCloudinary = async (db, { batchSize = 10, dryRun = false, onProgress = null, lockTtlMs = 5 * 60 * 1000 } = {}) => {
    if (!db) throw new Error("Database instance required");
    if (!dryRun && !isCloudinaryConfigured()) {
        throw new Error("Cloudinary credentials (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET) are missing");
    }

    const migrationsCol = db.collection("migrations");
    const LOCK_ID = "cloudinary_image_migration";
    const now = new Date();
    const instanceId = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;

    if (!dryRun) {
        // Acquire distributed lock (only if not currently running with an unexpired lock)
        const lockResult = await migrationsCol.findOneAndUpdate(
            {
                _id: LOCK_ID,
                $or: [
                    { status: { $ne: "running" } },
                    { lockExpiresAt: { $lte: now } },
                    { _id: { $exists: false } },
                ],
            },
            {
                $set: {
                    status: "running",
                    instanceId,
                    startedAt: now,
                    lockExpiresAt: new Date(now.getTime() + lockTtlMs),
                },
            },
            { upsert: true, returnDocument: "after" }
        ).catch(() => null);

        if (!lockResult) {
            return { skipped: true, reason: "migration_already_running" };
        }
    }

    const report = {
        migratedDocs: 0,
        skippedDocs: 0,
        processedDocs: 0,
        remainingDocs: 0,
        failed: [],
        dryRun,
        ...(dryRun && {
            totalImagesFound: 0,
            imageCounts: { base64: 0, local: 0, cloudinary: 0, external: 0 },
            documentsToMigrate: 0,
            missingOrInvalidFiles: [],
            expectedActions: [],
        }),
    };

    const inspectDryRunImage = (colName, docId, field, value) => {
        if (!value || typeof value !== "string") return false;
        const trimmed = value.trim();
        if (!trimmed) return false;

        report.totalImagesFound++;

        if (trimmed.startsWith("data:image/")) {
            report.imageCounts.base64++;
            const matches = trimmed.match(BASE64_IMAGE_REGEX);
            if (!matches || !matches[2]) {
                report.missingOrInvalidFiles.push({ collection: colName, id: String(docId), field, reason: "invalid_base64" });
                return false;
            }
            const approxBytes = Math.floor((matches[2].length * 3) / 4);
            if (approxBytes > MAX_IMAGE_BYTES) {
                report.missingOrInvalidFiles.push({ collection: colName, id: String(docId), field, reason: "exceeds_10mb" });
                return false;
            }
            report.expectedActions.push({ collection: colName, id: String(docId), field, action: "upload_base64_to_cloudinary" });
            return true;
        }

        if (trimmed.startsWith("/uploads/")) {
            report.imageCounts.local++;
            const localPath = path.join(__dirname, "..", trimmed.replace(/^\//, ""));
            if (!fs.existsSync(localPath)) {
                report.missingOrInvalidFiles.push({ collection: colName, id: String(docId), field, path: trimmed, reason: "missing_local_file" });
                return false;
            }
            report.expectedActions.push({ collection: colName, id: String(docId), field, path: trimmed, action: "upload_local_file_to_cloudinary" });
            return true;
        }

        if (trimmed.includes("res.cloudinary.com/")) {
            report.imageCounts.cloudinary++;
            return false;
        }

        report.imageCounts.external++;
        return false;
    };

    const pattern = "^(data:image/|/uploads/)";
    const notify = (stage, docId) => {
        if (typeof onProgress === "function") {
            onProgress({
                stage,
                docId,
                migratedDocs: report.migratedDocs,
                skippedDocs: report.skippedDocs,
                processedDocs: report.processedDocs,
                failedCount: report.failed.length,
            });
        }
    };

    const renewLock = async () => {
        if (dryRun) return;
        await migrationsCol.updateOne(
            { _id: LOCK_ID, instanceId },
            { $set: { lockExpiresAt: new Date(Date.now() + lockTtlMs) } }
        ).catch(() => {});
    };

    const migrateCollectionBatched = async (colName, query, handler) => {
        const col = db.collection(colName);
        if (dryRun) {
            const allDocs = await col.find({}).toArray();
            for (const doc of allDocs) {
                report.processedDocs++;
                let needsMigration = false;
                if (colName === "settings") {
                    if (inspectDryRunImage(colName, doc._id, "logo", doc.logo)) needsMigration = true;
                } else if (colName === "banners" || colName === "categories") {
                    if (inspectDryRunImage(colName, doc._id, "image", doc.image)) needsMigration = true;
                } else if (colName === "products") {
                    if (inspectDryRunImage(colName, doc._id, "thumbnail", doc.thumbnail)) needsMigration = true;
                    if (inspectDryRunImage(colName, doc._id, "sizeChart", doc.sizeChart)) needsMigration = true;
                    if (Array.isArray(doc.images)) {
                        doc.images.forEach((img, idx) => {
                            if (inspectDryRunImage(colName, doc._id, `images[${idx}]`, img)) needsMigration = true;
                        });
                    }
                    if (Array.isArray(doc.colors)) {
                        doc.colors.forEach((c, idx) => {
                            if (c?.image && inspectDryRunImage(colName, doc._id, `colors[${idx}].image`, c.image)) needsMigration = true;
                        });
                    }
                } else if (colName === "orders" && Array.isArray(doc.items)) {
                    doc.items.forEach((item, idx) => {
                        if (item?.thumbnail && inspectDryRunImage(colName, doc._id, `items[${idx}].thumbnail`, item.thumbnail)) needsMigration = true;
                        if (item?.colorImage && inspectDryRunImage(colName, doc._id, `items[${idx}].colorImage`, item.colorImage)) needsMigration = true;
                    });
                }
                if (needsMigration) {
                    report.documentsToMigrate++;
                    report.remainingDocs++;
                }
            }
            return;
        }

        const processedOrFailedIds = new Set();
        while (true) {
            await renewLock();
            const batchQuery = processedOrFailedIds.size > 0
                ? { $and: [query, { _id: { $nin: Array.from(processedOrFailedIds) } }] }
                : query;
            const batch = await col.find(batchQuery).limit(batchSize).toArray();
            if (batch.length === 0) break;

            for (const doc of batch) {
                report.processedDocs++;
                try {
                    const updated = await handler(col, doc);
                    if (updated) {
                        report.migratedDocs++;
                    } else {
                        report.skippedDocs++;
                        processedOrFailedIds.add(doc._id);
                    }
                } catch (err) {
                    processedOrFailedIds.add(doc._id);
                    report.failed.push({ collection: colName, id: String(doc._id), error: err.message });
                }
                notify(colName, String(doc._id));
            }
        }
    };

    try {
        const mappingsCol = db.collection("image_migration_mappings");
        const recordMapping = async (colName, docId, fieldPath, originalUrl, cloudinaryUrl, itemIdentity = null) => {
            if (!originalUrl || !cloudinaryUrl || originalUrl === cloudinaryUrl || !cloudinaryUrl.startsWith("https://")) return;
            await mappingsCol.updateOne(
                { collection: colName, docId, fieldPath },
                {
                    $set: {
                        collection: colName,
                        docId,
                        fieldPath,
                        originalUrl,
                        cloudinaryUrl,
                        ...(itemIdentity ? { itemIdentity } : {}),
                        status: "migrated",
                        migratedAt: new Date(),
                        rolledBackAt: null,
                    },
                },
                { upsert: true }
            );
        };

        await migrateCollectionBatched("settings", { logo: { $regex: pattern } }, async (col, doc) => {
            const newLogo = await processImage(doc.logo, "settings", { strictCloud: true });
            if (newLogo && newLogo.startsWith("https://") && newLogo !== doc.logo) {
                await recordMapping("settings", doc._id, "logo", doc.logo, newLogo);
                await col.updateOne({ _id: doc._id }, { $set: { logo: newLogo } });
                return true;
            }
            return false;
        });

        await migrateCollectionBatched("banners", { image: { $regex: pattern } }, async (col, doc) => {
            const newImg = await processImage(doc.image, "banners", { strictCloud: true });
            if (newImg && newImg.startsWith("https://") && newImg !== doc.image) {
                await recordMapping("banners", doc._id, "image", doc.image, newImg);
                await col.updateOne({ _id: doc._id }, { $set: { image: newImg } });
                return true;
            }
            return false;
        });

        await migrateCollectionBatched("categories", { image: { $regex: pattern } }, async (col, doc) => {
            const newImg = await processImage(doc.image, "categories", { strictCloud: true });
            if (newImg && newImg.startsWith("https://") && newImg !== doc.image) {
                await recordMapping("categories", doc._id, "image", doc.image, newImg);
                await col.updateOne({ _id: doc._id }, { $set: { image: newImg } });
                return true;
            }
            return false;
        });

        const productQuery = {
            $or: [
                { thumbnail: { $regex: pattern } },
                { sizeChart: { $regex: pattern } },
                { images: { $elemMatch: { $regex: pattern } } },
                { "colors.image": { $regex: pattern } },
            ],
        };
        await migrateCollectionBatched("products", productQuery, async (col, doc) => {
            const processed = await processProductImages(
                { thumbnail: doc.thumbnail, images: doc.images, colors: doc.colors, sizeChart: doc.sizeChart },
                { strictCloud: true }
            );
            const updateFields = {};
            const mappingsToRecord = [];
            if (processed.thumbnail && processed.thumbnail !== doc.thumbnail) {
                updateFields.thumbnail = processed.thumbnail;
                mappingsToRecord.push(["thumbnail", doc.thumbnail, processed.thumbnail]);
            }
            if (processed.sizeChart && processed.sizeChart !== doc.sizeChart) {
                updateFields.sizeChart = processed.sizeChart;
                mappingsToRecord.push(["sizeChart", doc.sizeChart, processed.sizeChart]);
            }
            if (Array.isArray(processed.images) && Array.isArray(doc.images)) {
                updateFields.images = processed.images;
                processed.images.forEach((nextUrl, idx) => {
                    if (nextUrl && nextUrl !== doc.images[idx]) {
                        mappingsToRecord.push([
                            `images.${idx}`,
                            doc.images[idx],
                            nextUrl,
                            { kind: "string_array", arrayField: "images", originalIndex: idx, originalLength: doc.images.length },
                        ]);
                    }
                });
            }
            if (Array.isArray(processed.colors) && Array.isArray(doc.colors)) {
                updateFields.colors = processed.colors;
                processed.colors.forEach((c, idx) => {
                    const prevUrl = doc.colors[idx]?.image;
                    if (c?.image && c.image !== prevUrl) {
                        mappingsToRecord.push([
                            `colors.${idx}.image`,
                            prevUrl,
                            c.image,
                            { kind: "color_variant", arrayField: "colors", name: c.name || "", hex: c.hex || "" },
                        ]);
                    }
                });
            }
            if (Object.keys(updateFields).length > 0) {
                for (const [fp, orig, cloud, itemIdentity] of mappingsToRecord) {
                    await recordMapping("products", doc._id, fp, orig, cloud, itemIdentity);
                }
                await col.updateOne({ _id: doc._id }, { $set: updateFields });
                return true;
            }
            return false;
        });

        const orderQuery = {
            $or: [
                { "items.thumbnail": { $regex: pattern } },
                { "items.colorImage": { $regex: pattern } },
            ],
        };
        await migrateCollectionBatched("orders", orderQuery, async (col, doc) => {
            if (!Array.isArray(doc.items)) return false;
            let changed = false;
            const mappingsToRecord = [];
            const newItems = await Promise.all(
                doc.items.map(async (item, idx) => {
                    if (!item || typeof item !== "object") return item;
                    const nextThumb = item.thumbnail ? await processImage(item.thumbnail, "products", { strictCloud: true }) : item.thumbnail;
                    const nextColorImg = item.colorImage ? await processImage(item.colorImage, "products", { strictCloud: true }) : item.colorImage;
                    if (nextThumb !== item.thumbnail) {
                        changed = true;
                        mappingsToRecord.push([
                            `items.${idx}.thumbnail`,
                            item.thumbnail,
                            nextThumb,
                            {
                                kind: "order_item",
                                arrayField: "items",
                                subField: "thumbnail",
                                productId: item.productId ? String(item.productId) : "",
                                size: item.size || "",
                                color: item.color || "",
                            },
                        ]);
                    }
                    if (nextColorImg !== item.colorImage) {
                        changed = true;
                        mappingsToRecord.push([
                            `items.${idx}.colorImage`,
                            item.colorImage,
                            nextColorImg,
                            {
                                kind: "order_item",
                                arrayField: "items",
                                subField: "colorImage",
                                productId: item.productId ? String(item.productId) : "",
                                size: item.size || "",
                                color: item.color || "",
                            },
                        ]);
                    }
                    return { ...item, thumbnail: nextThumb, colorImage: nextColorImg };
                })
            );
            if (changed) {
                for (const [fp, orig, cloud, itemIdentity] of mappingsToRecord) {
                    await recordMapping("orders", doc._id, fp, orig, cloud, itemIdentity);
                }
                await col.updateOne({ _id: doc._id }, { $set: { items: newItems } });
                return true;
            }
            return false;
        });

        if (!dryRun) {
            const remCounts = await Promise.all([
                db.collection("settings").countDocuments({ logo: { $regex: pattern } }),
                db.collection("banners").countDocuments({ image: { $regex: pattern } }),
                db.collection("categories").countDocuments({ image: { $regex: pattern } }),
                db.collection("products").countDocuments(productQuery),
                db.collection("orders").countDocuments(orderQuery),
            ]);
            report.remainingDocs = remCounts.reduce((a, b) => a + b, 0);

            await migrationsCol.updateOne(
                { _id: LOCK_ID },
                {
                    $set: {
                        status: report.failed.length > 0 ? "completed_with_errors" : "completed",
                        completedAt: new Date(),
                        report,
                    },
                }
            );
        }
    } catch (err) {
        if (!dryRun) {
            await migrationsCol.updateOne(
                { _id: LOCK_ID },
                { $set: { status: "failed", failedAt: new Date(), error: err.message, report } }
            );
        }
        throw err;
    }

    return report;
};

const getNestedValue = (obj, fieldPath) => {
    if (!obj || !fieldPath) return undefined;
    const parts = String(fieldPath).split(".");
    let cur = obj;
    for (const part of parts) {
        if (cur === null || cur === undefined) return undefined;
        cur = cur[part];
    }
    return cur;
};

const isLocalUploadAccessible = (url) => {
    if (!url || typeof url !== "string" || !url.startsWith("/uploads/")) return true;
    try {
        const localPath = path.join(__dirname, "..", url.replace(/^\//, ""));
        fs.accessSync(localPath, fs.constants.R_OK);
        return fs.statSync(localPath).isFile();
    } catch {
        return false;
    }
};

/**
 * Resolves the safe target fieldPath inside `doc` for a mapping, accounting for
 * array reorders, inserts, and deletes using `itemIdentity` when present.
 * Returns `{ ok: true, targetFieldPath }` or `{ ok: false, reason }`.
 */
const resolveRollbackTarget = (doc, mapping) => {
    if (!doc) return { ok: false, reason: "missing_doc" };
    const { fieldPath, cloudinaryUrl, itemIdentity } = mapping;

    if (!itemIdentity) {
        const currentVal = getNestedValue(doc, fieldPath);
        return currentVal === cloudinaryUrl
            ? { ok: true, targetFieldPath: fieldPath }
            : { ok: false, reason: "changed" };
    }

    if (itemIdentity.kind === "color_variant") {
        if (!Array.isArray(doc.colors)) return { ok: false, reason: "changed" };
        const matchedIndices = [];
        doc.colors.forEach((c, idx) => {
            if (
                c &&
                (c.name || "") === (itemIdentity.name || "") &&
                (c.hex || "") === (itemIdentity.hex || "") &&
                c.image === cloudinaryUrl
            ) {
                matchedIndices.push(idx);
            }
        });
        if (matchedIndices.length !== 1) return { ok: false, reason: "changed" };
        return { ok: true, targetFieldPath: `colors.${matchedIndices[0]}.image` };
    }

    if (itemIdentity.kind === "order_item") {
        if (!Array.isArray(doc.items)) return { ok: false, reason: "changed" };
        const subField = itemIdentity.subField;
        const matchedIndices = [];
        doc.items.forEach((it, idx) => {
            if (
                it &&
                String(it.productId || "") === String(itemIdentity.productId || "") &&
                (it.size || "") === (itemIdentity.size || "") &&
                (it.color || "") === (itemIdentity.color || "") &&
                it[subField] === cloudinaryUrl
            ) {
                matchedIndices.push(idx);
            }
        });
        if (matchedIndices.length !== 1) return { ok: false, reason: "changed" };
        return { ok: true, targetFieldPath: `items.${matchedIndices[0]}.${subField}` };
    }

    if (itemIdentity.kind === "string_array") {
        const arr = doc[itemIdentity.arrayField];
        if (!Array.isArray(arr)) return { ok: false, reason: "changed" };

        // Fast path: unchanged length and exact original index matches
        if (
            arr.length === itemIdentity.originalLength &&
            arr[itemIdentity.originalIndex] === cloudinaryUrl
        ) {
            return { ok: true, targetFieldPath: `${itemIdentity.arrayField}.${itemIdentity.originalIndex}` };
        }

        // Reorder / insert / delete: only restore if cloudinaryUrl appears at a single unambiguous index
        const matchedIndices = [];
        arr.forEach((val, idx) => {
            if (val === cloudinaryUrl) matchedIndices.push(idx);
        });
        if (matchedIndices.length !== 1) return { ok: false, reason: "changed" };
        return { ok: true, targetFieldPath: `${itemIdentity.arrayField}.${matchedIndices[0]}` };
    }

    const currentVal = getNestedValue(doc, fieldPath);
    return currentVal === cloudinaryUrl
        ? { ok: true, targetFieldPath: fieldPath }
        : { ok: false, reason: "changed" };
};

/**
 * Safe, resumable, idempotent rollback of Cloudinary migration using persistent
 * records in `image_migration_mappings`.
 * - Resolves array items by stable identity (`color_variant`, `order_item`, or unique `string_array` match).
 * - Verifies original `/uploads/...` files exist and are readable before restoring.
 * - Never overwrites subsequently changed image references.
 * - Preserves all local image files on disk.
 */
const rollbackCloudinaryMigration = async (db, { batchSize = 20, dryRun = false, onProgress = null, lockTtlMs = 5 * 60 * 1000 } = {}) => {
    if (!db) throw new Error("Database instance required");

    const mappingsCol = db.collection("image_migration_mappings");
    const migrationsCol = db.collection("migrations");
    const LOCK_ID = "cloudinary_image_rollback";
    const now = new Date();
    const instanceId = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;

    if (dryRun) {
        const activeMappings = await mappingsCol.find({ status: "migrated" }).toArray();
        const dryReport = {
            dryRun: true,
            totalMappings: activeMappings.length,
            wouldRestore: 0,
            wouldSkipChanged: 0,
            wouldSkipMissingLocal: 0,
            missingDocs: 0,
            missingLocalFiles: [],
            actions: [],
        };

        for (const m of activeMappings) {
            if (!isLocalUploadAccessible(m.originalUrl)) {
                dryReport.wouldSkipMissingLocal++;
                dryReport.missingLocalFiles.push({
                    collection: m.collection,
                    docId: String(m.docId),
                    fieldPath: m.fieldPath,
                    originalUrl: m.originalUrl,
                });
                dryReport.actions.push({
                    collection: m.collection,
                    docId: String(m.docId),
                    fieldPath: m.fieldPath,
                    originalUrl: m.originalUrl,
                    action: "skip_missing_local_file",
                });
                continue;
            }

            const doc = await db.collection(m.collection).findOne({ _id: m.docId });
            if (!doc) {
                dryReport.missingDocs++;
                dryReport.actions.push({ collection: m.collection, docId: String(m.docId), fieldPath: m.fieldPath, action: "skip_missing_doc" });
                continue;
            }

            const resolved = resolveRollbackTarget(doc, m);
            if (resolved.ok) {
                dryReport.wouldRestore++;
                dryReport.actions.push({
                    collection: m.collection,
                    docId: String(m.docId),
                    fieldPath: resolved.targetFieldPath,
                    from: m.cloudinaryUrl,
                    to: m.originalUrl,
                    action: "restore_original_url",
                });
            } else {
                dryReport.wouldSkipChanged++;
                dryReport.actions.push({
                    collection: m.collection,
                    docId: String(m.docId),
                    fieldPath: m.fieldPath,
                    expectedCloudinaryUrl: m.cloudinaryUrl,
                    action: "skip_subsequently_changed",
                });
            }
        }
        return dryReport;
    }

    const lockResult = await migrationsCol.findOneAndUpdate(
        {
            _id: LOCK_ID,
            $or: [
                { status: { $ne: "running" } },
                { lockExpiresAt: { $lte: now } },
                { _id: { $exists: false } },
            ],
        },
        {
            $set: {
                status: "running",
                instanceId,
                startedAt: now,
                lockExpiresAt: new Date(now.getTime() + lockTtlMs),
            },
        },
        { upsert: true, returnDocument: "after" }
    ).catch(() => null);

    if (!lockResult) {
        return { skipped: true, reason: "rollback_already_running" };
    }

    const report = {
        dryRun: false,
        processedMappings: 0,
        rolledBackFields: 0,
        skippedChanged: 0,
        skippedMissingLocal: 0,
        missingLocalFiles: [],
        remainingMigrated: 0,
        failed: [],
    };

    const renewLock = async () => {
        await migrationsCol.updateOne(
            { _id: LOCK_ID, instanceId },
            { $set: { lockExpiresAt: new Date(Date.now() + lockTtlMs) } }
        ).catch(() => {});
    };

    const failedIds = new Set();
    try {
        while (true) {
            await renewLock();
            const query = failedIds.size > 0
                ? { status: "migrated", _id: { $nin: Array.from(failedIds) } }
                : { status: "migrated" };
            const batch = await mappingsCol.find(query).limit(batchSize).toArray();
            if (batch.length === 0) break;

            for (const m of batch) {
                report.processedMappings++;
                try {
                    if (!isLocalUploadAccessible(m.originalUrl)) {
                        report.skippedMissingLocal++;
                        report.missingLocalFiles.push({
                            collection: m.collection,
                            docId: String(m.docId),
                            fieldPath: m.fieldPath,
                            originalUrl: m.originalUrl,
                        });
                        await mappingsCol.updateOne(
                            { _id: m._id },
                            { $set: { status: "skipped_missing_local", skippedAt: new Date() } }
                        );
                        continue;
                    }

                    const targetCol = db.collection(m.collection);
                    const currentDoc = await targetCol.findOne({ _id: m.docId });
                    const resolved = resolveRollbackTarget(currentDoc, m);

                    if (!resolved.ok) {
                        report.skippedChanged++;
                        await mappingsCol.updateOne(
                            { _id: m._id },
                            { $set: { status: "skipped_changed", skippedAt: new Date() } }
                        );
                        continue;
                    }

                    const targetPath = resolved.targetFieldPath;
                    const upd = await targetCol.updateOne(
                        { _id: m.docId, [targetPath]: m.cloudinaryUrl },
                        { $set: { [targetPath]: m.originalUrl } }
                    );

                    if (upd.matchedCount === 0) {
                        report.skippedChanged++;
                        await mappingsCol.updateOne(
                            { _id: m._id },
                            { $set: { status: "skipped_changed", skippedAt: new Date() } }
                        );
                    } else {
                        const verifiedDoc = await targetCol.findOne({ _id: m.docId });
                        const restoredVal = getNestedValue(verifiedDoc, targetPath);
                        if (restoredVal !== m.originalUrl) {
                            throw new Error(`Verification failed for ${m.collection}.${targetPath}`);
                        }
                        report.rolledBackFields++;
                        await mappingsCol.updateOne(
                            { _id: m._id },
                            { $set: { status: "rolled_back", restoredFieldPath: targetPath, rolledBackAt: new Date() } }
                        );
                    }
                } catch (err) {
                    failedIds.add(m._id);
                    report.failed.push({
                        mappingId: String(m._id),
                        collection: m.collection,
                        docId: String(m.docId),
                        fieldPath: m.fieldPath,
                        error: err.message,
                    });
                }

                if (typeof onProgress === "function") {
                    onProgress({
                        collection: m.collection,
                        docId: String(m.docId),
                        fieldPath: m.fieldPath,
                        rolledBackFields: report.rolledBackFields,
                        skippedChanged: report.skippedChanged,
                        failedCount: report.failed.length,
                    });
                }
            }
        }

        report.remainingMigrated = await mappingsCol.countDocuments({ status: "migrated" });
        await migrationsCol.updateOne(
            { _id: LOCK_ID },
            {
                $set: {
                    status: report.failed.length > 0 ? "completed_with_errors" : "completed",
                    completedAt: new Date(),
                    report,
                },
            }
        );
    } catch (err) {
        await migrationsCol.updateOne(
            { _id: LOCK_ID },
            { $set: { status: "failed", failedAt: new Date(), error: err.message, report } }
        );
        throw err;
    }

    return report;
};

module.exports = {
    MAX_IMAGE_BYTES,
    isCloudinaryConfigured,
    signCloudinaryParams,
    extractCloudinaryPublicId,
    uploadToCloudinary,
    deleteCloudinaryImage,
    safeDeleteCloudinaryImage,
    processImage,
    saveBase64ImageToDisk,
    processProductImages,
    migrateImagesToCloudinary,
    rollbackCloudinaryMigration,
    getNestedValue,
};
