const express = require("express");

const {
  getSettings,
  updateSettings,
  getSettingsLogo,
  testMetaCapi,
} = require("../controllers/settings.controller");

const validate = require("../middlewares/validate");
const verifyToken = require("../middlewares/verifyToken");
const { verifyOptionalToken } = require("../middlewares/verifyToken");
const verifyAdmin = require("../middlewares/verifyAdmin");

const {
  updateSettingsSchema,
} = require("../validations/settings.validation");

const router = express.Router();

router.get("/", verifyOptionalToken, getSettings);
router.get("/logo", getSettingsLogo);

router.patch(
  "/",
  verifyToken,
  verifyAdmin,
  validate(updateSettingsSchema),
  updateSettings
);

router.post(
  "/test-capi",
  verifyToken,
  verifyAdmin,
  testMetaCapi
);

module.exports = router;
