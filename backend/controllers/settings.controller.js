const path = require("path");
const { getDB } = require("../config/db");
const { withCache, clearCache } = require("../utils/cache");
const { processImage } = require("../utils/imageStorage");
const { sendTestMetaEvent } = require("../services/metaCapi.service");

const maskSecret = (val) => {
  const s = typeof val === "string" ? val.trim() : "";
  if (!s) return "";
  if (s.length <= 8) return "••••••••";
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
};

const isMaskedOrBlankSecret = (val) => {
  if (val === undefined || val === null) return true;
  const s = String(val).trim();
  return !s || s.includes("••••");
};

const sanitizePublicSettings = (settings) => {
  if (!settings || typeof settings !== "object") return settings;
  const { metaAccessToken, metaTestEventCode, metaAccessTokenMasked, hasMetaAccessToken, ...rest } = settings;
  if (Array.isArray(rest.metaPixels)) {
    rest.metaPixels = rest.metaPixels.map((p) => {
      if (!p || typeof p !== "object") return p;
      const { accessToken, testEventCode, accessTokenMasked, hasAccessToken, ...safePixel } = p;
      return safePixel;
    });
  }
  return rest;
};

const sanitizeAdminSettings = (settings) => {
  if (!settings || typeof settings !== "object") return settings;
  const rawToken = typeof settings.metaAccessToken === "string" ? settings.metaAccessToken.trim() : "";
  const masked = maskSecret(rawToken);
  const res = {
    ...settings,
    metaAccessToken: "",
    hasMetaAccessToken: Boolean(rawToken),
    metaAccessTokenMasked: masked,
  };
  if (Array.isArray(settings.metaPixels)) {
    res.metaPixels = settings.metaPixels.map((p) => {
      if (!p || typeof p !== "object") return p;
      const pToken = typeof p.accessToken === "string" ? p.accessToken.trim() : "";
      return {
        ...p,
        accessToken: "",
        hasAccessToken: Boolean(pToken),
        accessTokenMasked: maskSecret(pToken),
      };
    });
  }
  return res;
};

const getSettings = async (req, res) => {
  try {
    const settings = await withCache("siteSettings", 300, async () => {
      const db = getDB();
      const settingsCollection = db.collection("settings");
      return await settingsCollection.findOne({});
    });

    const isAdmin = req.user?.role === "admin";
    res.status(200).json(isAdmin ? sanitizeAdminSettings(settings) : sanitizePublicSettings(settings));
  } catch (error) {
    res.status(500).json({
      message: "Failed to fetch settings",
      error: error.message,
    });
  }
};

const updateSettings = async (req, res) => {
  try {
    const {
      siteName,
      logo,
      contactEmail,
      contactPhone,
      address,
      googleMapLink,
      facebookUrl,
      instagramUrl,
      tiktokUrl,
      youtubeUrl,
      metaPixelId,
      metaAccessToken,
      metaTestEventCode,
      clearMetaAccessToken,
      clearMetaTestEventCode,
      metaPixels,
      gtmId,
    } = req.body;

    const db = getDB();
    const settingsCollection = db.collection("settings");
    const existingSettings = (await settingsCollection.findOne({})) || {};

    const updateData = {};

    if (siteName !== undefined) updateData.siteName = siteName;
    if (logo !== undefined) updateData.logo = await processImage(logo, "settings");
    if (contactEmail !== undefined) updateData.contactEmail = contactEmail;
    if (contactPhone !== undefined) updateData.contactPhone = contactPhone;
    if (address !== undefined) updateData.address = address;
    if (googleMapLink !== undefined) updateData.googleMapLink = googleMapLink;
    if (facebookUrl !== undefined) updateData.facebookUrl = facebookUrl;
    if (instagramUrl !== undefined) updateData.instagramUrl = instagramUrl;
    if (tiktokUrl !== undefined) updateData.tiktokUrl = tiktokUrl;
    if (youtubeUrl !== undefined) updateData.youtubeUrl = youtubeUrl;
    if (metaPixelId !== undefined) updateData.metaPixelId = metaPixelId;
    if (gtmId !== undefined) updateData.gtmId = typeof gtmId === "string" ? gtmId.trim() : gtmId;

    let resolvedPixels = existingSettings.metaPixels;
    if (metaPixels !== undefined && Array.isArray(metaPixels)) {
      const existingById = new Map();
      if (Array.isArray(existingSettings.metaPixels)) {
        existingSettings.metaPixels.forEach((ep) => {
          const epid = (ep?.pixelId || "").trim();
          if (epid) existingById.set(epid, ep);
        });
      }
      const hasExistingPixelsArray = Array.isArray(existingSettings.metaPixels) && existingSettings.metaPixels.length > 0;
      resolvedPixels = metaPixels.map((p, idx) => {
        const pid = (p?.pixelId || "").trim();
        const existingMatch =
          (pid && existingById.get(pid)) ||
          (hasExistingPixelsArray && !pid ? existingSettings.metaPixels[idx] : null);

        let nextAccessToken;
        if (p?.clearAccessToken === true) {
          nextAccessToken = "";
        } else if (!isMaskedOrBlankSecret(p?.accessToken)) {
          nextAccessToken = String(p.accessToken).trim();
        } else if (existingMatch) {
          nextAccessToken = existingMatch.accessToken ? String(existingMatch.accessToken).trim() : "";
        } else if (!hasExistingPixelsArray && typeof existingSettings.metaAccessToken === "string") {
          nextAccessToken = existingSettings.metaAccessToken.trim();
        } else {
          nextAccessToken = "";
        }

        let nextTestCode;
        if (p?.clearTestEventCode === true) {
          nextTestCode = "";
        } else if (p?.testEventCode !== undefined && String(p.testEventCode).trim() !== "") {
          nextTestCode = String(p.testEventCode).trim();
        } else if (existingMatch) {
          nextTestCode = existingMatch.testEventCode ? String(existingMatch.testEventCode).trim() : "";
        } else if (!hasExistingPixelsArray && typeof existingSettings.metaTestEventCode === "string") {
          nextTestCode = existingSettings.metaTestEventCode.trim();
        } else {
          nextTestCode = "";
        }

        return {
          name: (p?.name || "").trim(),
          pixelId: pid,
          accessToken: nextAccessToken,
          testEventCode: nextTestCode,
        };
      });
      updateData.metaPixels = resolvedPixels;
    }

    if (clearMetaAccessToken === true) {
      updateData.metaAccessToken = "";
    } else if (!isMaskedOrBlankSecret(metaAccessToken)) {
      updateData.metaAccessToken = String(metaAccessToken).trim();
    } else if (Array.isArray(resolvedPixels) && resolvedPixels.length > 0) {
      updateData.metaAccessToken = resolvedPixels.find((p) => p.accessToken)?.accessToken || "";
    } else if (existingSettings.metaAccessToken !== undefined) {
      updateData.metaAccessToken = existingSettings.metaAccessToken;
    }

    if (clearMetaTestEventCode === true) {
      updateData.metaTestEventCode = "";
    } else if (metaTestEventCode !== undefined && String(metaTestEventCode).trim() !== "") {
      updateData.metaTestEventCode = String(metaTestEventCode).trim();
    } else if (Array.isArray(resolvedPixels) && resolvedPixels.length > 0) {
      updateData.metaTestEventCode = resolvedPixels.find((p) => p.testEventCode)?.testEventCode || "";
    } else if (existingSettings.metaTestEventCode !== undefined) {
      updateData.metaTestEventCode = existingSettings.metaTestEventCode;
    }

    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({ message: "No data to update" });
    }

    await settingsCollection.updateOne(
      {},
      { $set: updateData },
      { upsert: true }
    );

    clearCache("siteSettings");

    const updatedSettings = await settingsCollection.findOne({});

    res.status(200).json({
      message: "Settings updated successfully",
      data: sanitizeAdminSettings(updatedSettings),
    });
  } catch (error) {
    res.status(500).json({
      message: "Failed to update settings",
      error: error.message,
    });
  }
};

const getSettingsLogo = async (req, res) => {
  try {
    const db = getDB();
    const settingsCollection = db.collection("settings");
    const settings = await settingsCollection.findOne({});

    if (!settings || !settings.logo) {
      return res.status(404).send("Logo not found");
    }

    const logoStr = settings.logo;
    // Handle base64 format (e.g., data:image/png;base64,iVBORw0KGgo...)
    if (logoStr.startsWith("data:image/")) {
      const matches = logoStr.match(/^data:image\/([a-zA-Z+]+);base64,(.+)$/);
      if (!matches || matches.length !== 3) {
        return res.status(400).send("Invalid logo image data");
      }
      const contentType = `image/${matches[1] === "jpg" ? "jpeg" : matches[1]}`;
      const imgBuffer = Buffer.from(matches[2], "base64");

      res.set("Content-Type", contentType);
      res.set("Cache-Control", "public, max-age=3600"); // Cache for 1 hour
      return res.send(imgBuffer);
    } else if (logoStr.startsWith("/uploads/")) {
      const filePath = path.join(__dirname, "..", logoStr.replace(/^\//, ""));
      res.set("Cache-Control", "public, max-age=31536000, immutable");
      return res.sendFile(filePath, (err) => {
        if (err && !res.headersSent) res.status(404).send("Logo not found");
      });
    } else {
      // If it's already a URL, redirect to it
      return res.redirect(logoStr);
    }
  } catch (error) {
    res.status(500).send("Failed to retrieve settings logo");
  }
};

const testMetaCapi = async (req, res) => {
  try {
    const { pixelId, testEventCode } = req.body || {};
    const result = await sendTestMetaEvent({ pixelId, testEventCode }, req);
    if (!result.ok && result.status === 400) {
      return res.status(400).json(result);
    }
    return res.status(result.ok ? 200 : 502).json(result);
  } catch (error) {
    return res.status(500).json({
      ok: false,
      message: "Failed to run Meta CAPI test",
      error: error.message,
    });
  }
};

module.exports = {
  getSettings,
  updateSettings,
  getSettingsLogo,
  testMetaCapi,
};
