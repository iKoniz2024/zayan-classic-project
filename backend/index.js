const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const cookieParser = require("cookie-parser");
const path = require("path");
const { compressResponse } = require("./middlewares/compress");
const { cacheControlMiddleware } = require("./middlewares/cacheControl");

dotenv.config({ path: path.join(__dirname, ".env") });

const { connectDB, getDB, closeDB } = require("./config/db");
const { stopMailWorker } = require("./config/mail");

const productRoutes = require("./routes/products.route");
const categoryRoutes = require("./routes/categories.route");
const authRoutes = require("./routes/auth.route");
const userRoutes = require("./routes/users.route");
const cartRoutes = require("./routes/cart.route");
const orderRoutes = require("./routes/orders.route");
const settingsRoutes = require("./routes/settings.route");
const bannerRoutes = require("./routes/banner.route");
const trackingRoutes = require("./routes/tracking.route");

const app = express();
const port = process.env.PORT || 5000;

// Trust only local loopback reverse proxy (Nginx on 127.0.0.1) so clients cannot spoof X-Forwarded-For
app.set("trust proxy", "loopback");

const clientUrl = process.env.CLIENT_URL
    ? process.env.CLIENT_URL.replace(/\/$/, "")
    : "";

const allowedOrigins = [
    clientUrl,
    "https://zayanclassic.com",
    "https://www.zayanclassic.com",
    "http://localhost:3000",
    "http://localhost:3001",
].filter(Boolean);

app.use(
    cors({
        origin: function (origin, callback) {
            if (!origin) return callback(null, true);

            const cleanOrigin = origin.replace(/\/$/, "");

            if (
                allowedOrigins.includes(cleanOrigin) ||
                process.env.NODE_ENV !== "production"
            ) {
                return callback(null, true);
            }

            return callback(new Error("Not allowed by CORS"));
        },
        credentials: true,
    })
);
app.use(express.json({ limit: "10mb" }));
app.use(cookieParser());
app.use("/uploads", express.static(path.join(__dirname, "uploads"), {
    maxAge: "365d",
    immutable: true,
}));
app.use(compressResponse);
app.use(cacheControlMiddleware);

if (process.env.VERCEL) {
    app.use(async (req, res, next) => {
        try {
            await connectDB();
            next();
        } catch (error) {
            res.status(500).json({ message: "Database connection failed" });
        }
    });
}

app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/products", productRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/cart", cartRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/banners", bannerRoutes);
app.use("/api/tracking", trackingRoutes);

app.get("/", (req, res) => {
    res.send("Zayan Classic Server is Running...");
});

app.get("/api/health", async (req, res) => {
    try {
        const database = getDB();
        if (!database) {
            return res.status(503).json({ ok: false, db: "disconnected" });
        }
        await database.command({ ping: 1 }, { maxTimeMS: 2000 });
        return res.status(200).json({ ok: true, db: "connected" });
    } catch (err) {
        return res.status(503).json({ ok: false, db: "error", message: err?.message || "Health check failed" });
    }
});

let httpServer = null;
let isShuttingDown = false;

async function gracefulShutdown(signal, exitCode = 0) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[Server] Received ${signal}; shutting down gracefully...`);

    const forceTimer = setTimeout(() => {
        console.error("[Server] Forced exit after shutdown timeout.");
        process.exit(exitCode || 1);
    }, 10000);
    if (typeof forceTimer.unref === "function") {
        forceTimer.unref();
    }

    try {
        stopMailWorker();
        if (httpServer) {
            await new Promise((resolve) => {
                httpServer.close(resolve);
                if (typeof httpServer.closeIdleConnections === "function") {
                    httpServer.closeIdleConnections();
                }
            });
        }
        await closeDB();
    } catch (err) {
        console.error("[Server] Error during shutdown:", err?.message || err);
        process.exit(1);
    }

    clearTimeout(forceTimer);
    process.exit(exitCode);
}

if (process.env.VERCEL) {
    module.exports = app;
} else {
    process.on("SIGTERM", () => gracefulShutdown("SIGTERM", 0));
    process.on("SIGINT", () => gracefulShutdown("SIGINT", 0));
    process.on("unhandledRejection", (reason) => {
        console.error("[Server] Unhandled Rejection:", reason);
        gracefulShutdown("unhandledRejection", 1);
    });
    process.on("uncaughtException", (err) => {
        console.error("[Server] Uncaught Exception:", err);
        gracefulShutdown("uncaughtException", 1);
    });
    startServer();
}

async function startServer() {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            await connectDB();
            httpServer = app.listen(port, () => {
                console.log(`Server running on port ${port}`);
            });
            httpServer.on("error", (err) => {
                console.error("[Server] HTTP server error:", err);
                gracefulShutdown("httpServerError", 1);
            });
            return;
        } catch (error) {
            console.error(`[Server] Startup attempt ${attempt}/${maxAttempts} failed:`, error?.message || error);
            if (attempt === maxAttempts) {
                console.error("[Server] Fatal startup failure; exiting with code 1 for PM2 restart.");
                process.exit(1);
            }
            await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
        }
    }
}
