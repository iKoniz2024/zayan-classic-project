const nodemailer = require("nodemailer");
const crypto = require("crypto");

const host = process.env.SMTP_HOST || "smtp.gmail.com";
const isGmail = host.includes("gmail") || (process.env.SMTP_USER || "").endsWith("@gmail.com");

const transportConfig = isGmail
  ? {
      service: "gmail",
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    }
  : {
      host: host,
      port: Number(process.env.SMTP_PORT) || 465,
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      tls: {
        rejectUnauthorized: false,
      },
    };

const transporter = nodemailer.createTransport(transportConfig);

const sendMailStrict = async ({ to, subject, html }) => {
  try {
    const info = await transporter.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to,
      subject,
      html,
    });
    console.log("Email sent successfully to:", to, "MessageId:", info?.messageId);
    return info;
  } catch (error) {
    console.error("Failed to send email to:", to, "Error:", error.message);
    throw error;
  }
};

const sendMail = async (payload) => {
  try {
    return await sendMailStrict(payload);
  } catch {
    return null;
  }
};

const EMAIL_JOBS_COLLECTION = "email_jobs";
const LOCK_TTL_MS = 60 * 1000;
const SMTP_SEND_TIMEOUT_MS = 25 * 1000; // Strictly < LOCK_TTL_MS (60s)
const WORKER_POLL_MS = 15 * 1000;
const DEDUPE_TTL_MS = 10 * 60 * 1000;
const workerId = `mail-worker-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
let isProcessing = false;
let rerunRequested = false;
let workerTimer = null;
let activeDb = null;

const resolveDb = (dbOverride = null) => {
  if (dbOverride) return dbOverride;
  if (activeDb) return activeDb;
  const dbMod = require("./db");
  return typeof dbMod.getDB === "function" ? dbMod.getDB() : null;
};

const sendMailWithTimeout = async (payload) => {
  let timer;
  try {
    return await Promise.race([
      sendMailStrict(payload),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`SMTP send exceeded ${SMTP_SEND_TIMEOUT_MS}ms timeout`)), SMTP_SEND_TIMEOUT_MS);
        if (typeof timer.unref === "function") timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * Atomically claims the next due pending job or expired-lock processing job (crash recovery),
 * assigning a unique `lockToken` for fencing against stale workers.
 */
const claimNextMailJob = async (db, customWorkerId = workerId) => {
  const now = new Date();
  const lockToken = crypto.randomBytes(12).toString("hex");
  const res = await db.collection(EMAIL_JOBS_COLLECTION).findOneAndUpdate(
    {
      $or: [
        { status: "pending", nextRunAt: { $lte: now } },
        { status: "processing", lockExpiresAt: { $lte: now } },
      ],
    },
    {
      $set: {
        status: "processing",
        lockedBy: customWorkerId,
        lockToken,
        lockExpiresAt: new Date(now.getTime() + LOCK_TTL_MS),
        updatedAt: now,
      },
    },
    {
      sort: { nextRunAt: 1, createdAt: 1 },
      returnDocument: "after",
    }
  );
  return res && res.value !== undefined ? res.value : res;
};

const processMailQueue = async (dbOverride = null, customSendMail = sendMailWithTimeout, customWorkerId = workerId) => {
  if (isProcessing) {
    rerunRequested = true;
    return 0;
  }
  const db = resolveDb(dbOverride);
  if (!db) {
    rerunRequested = false;
    return 0;
  }

  isProcessing = true;
  let processedCount = 0;

  try {
    const col = db.collection(EMAIL_JOBS_COLLECTION);
    do {
      rerunRequested = false;
      while (true) {
        const job = await claimNextMailJob(db, customWorkerId);
        if (!job) break;
        processedCount++;

        let info = null;
        let errMsg = "SMTP delivery failed";
        try {
          info = await customSendMail({ to: job.to, subject: job.subject, html: job.html });
        } catch (err) {
          errMsg = err.message || errMsg;
        }

        // Fencing filter: only update if this worker still owns the active lockToken
        const fenceFilter = {
          _id: job._id,
          status: "processing",
          lockedBy: customWorkerId,
          lockToken: job.lockToken,
        };

        if (info) {
          const upd = await col.updateOne(fenceFilter, {
            $set: {
              status: "sent",
              sentAt: new Date(),
              lockExpiresAt: null,
              lockedBy: null,
              lockToken: null,
              lastError: null,
              updatedAt: new Date(),
            },
          });
          if (upd.matchedCount === 0) {
            console.warn(`[Mail Queue Fencing] Stale worker ${customWorkerId} lost lock for job ${job._id}; skipping state update.`);
          }
        } else {
          const nextAttempt = (job.attempts || 0) + 1;
          const maxRetries = job.maxRetries ?? 3;
          if (nextAttempt <= maxRetries) {
            const delayMs = 2000 * Math.pow(3, job.attempts || 0);
            console.warn(`[Mail Queue] Scheduling retry ${nextAttempt}/${maxRetries} for ${job.to} in ${delayMs}ms`);
            await col.updateOne(fenceFilter, {
              $set: {
                status: "pending",
                attempts: nextAttempt,
                nextRunAt: new Date(Date.now() + delayMs),
                lockExpiresAt: null,
                lockedBy: null,
                lockToken: null,
                lastError: errMsg,
                updatedAt: new Date(),
              },
            });
          } else {
            console.error(`[Mail Queue Failed Permanently] Job ${job._id} to ${job.to} | Subject: ${job.subject}`);
            await col.updateOne(fenceFilter, {
              $set: {
                status: "failed",
                attempts: nextAttempt,
                lockExpiresAt: null,
                lockedBy: null,
                lockToken: null,
                lastError: errMsg,
                updatedAt: new Date(),
              },
            });
          }
        }
      }
    } while (rerunRequested);
  } catch (err) {
    console.error("[Mail Queue Worker Error]:", err.message);
  } finally {
    isProcessing = false;
  }

  return processedCount;
};

const startMailWorker = (db) => {
  if (!db) return;
  activeDb = db;
  setImmediate(() => {
    processMailQueue(db).catch(() => {});
  });
  if (!workerTimer) {
    workerTimer = setInterval(() => {
      processMailQueue().catch(() => {});
    }, WORKER_POLL_MS);
    if (typeof workerTimer.unref === "function") {
      workerTimer.unref();
    }
  }
};

const stopMailWorker = () => {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
  activeDb = null;
};

/**
 * Persists an email job to MongoDB `email_jobs` before returning so emails survive
 * PM2 restarts/crashes and are never lost silently.
 */
const enqueueMail = async ({ to, subject, html, idempotencyKey = "", maxRetries = 3, dbOverride = null }) => {
  const recipient = typeof to === "string" ? to.trim() : "";
  if (!recipient || !subject || !html) {
    return { queued: false, reason: "invalid_payload" };
  }

  const db = resolveDb(dbOverride);
  if (!db) {
    console.error(`[Mail Queue Error] Database unavailable; cannot persist email to ${recipient}`);
    return { queued: false, reason: "db_unavailable" };
  }

  const col = db.collection(EMAIL_JOBS_COLLECTION);
  const dedupeKey = idempotencyKey || `${recipient}::${subject}`;
  const dedupeSince = new Date(Date.now() - DEDUPE_TTL_MS);

  try {
    const recentSent = await col.findOne({
      idempotencyKey: dedupeKey,
      status: "sent",
      sentAt: { $gte: dedupeSince },
    });

    if (recentSent) {
      return { queued: false, reason: "duplicate", jobId: recentSent._id };
    }

    const now = new Date();
    // Atomic deduplication via partial unique index on active (pending/processing) idempotencyKey;
    // concurrent inserts with the same key raise E11000 instead of creating duplicate jobs.
    const res = await col.insertOne({
      idempotencyKey: dedupeKey,
      to: recipient,
      subject,
      html,
      status: "pending",
      attempts: 0,
      maxRetries,
      nextRunAt: now,
      lockExpiresAt: null,
      lockedBy: null,
      lockToken: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
      sentAt: null,
    });

    setImmediate(() => {
      processMailQueue(db).catch(() => {});
    });

    return { queued: true, jobId: res.insertedId };
  } catch (err) {
    if (err && err.code === 11000) {
      return { queued: false, reason: "duplicate" };
    }
    console.error(`[Mail Queue Persistence Error] Failed to persist email to ${to}:`, err.message);
    return { queued: false, reason: "db_error", error: err.message };
  }
};

module.exports = {
  sendMail,
  enqueueMail,
  claimNextMailJob,
  processMailQueue,
  startMailWorker,
  stopMailWorker,
};
