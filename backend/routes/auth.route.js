const express = require("express");

const {
    login,
    logout,
    refreshToken
} = require("../controllers/auth.controller");

const validate = require("../middlewares/validate");
const { createRateLimiter } = require("../middlewares/rateLimiter");

const authLimiter = createRateLimiter({ windowMs: 60 * 1000, maxRequests: 15, message: "Too many authentication attempts. Please wait a minute." });

const {
    loginSchema
} = require("../validations/auth.validation");

const router = express.Router();

router.post(
    "/login",
    authLimiter,
    validate(loginSchema),
    login
);

router.post(
    "/logout",
    logout
);

router.post("/refresh-token", authLimiter, refreshToken);

module.exports = router;
