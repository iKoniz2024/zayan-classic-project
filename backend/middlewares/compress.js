const zlib = require("zlib");

const MIN_COMPRESS_BYTES = 1024;
const SKIP_CONTENT_TYPES = [
  "image/",
  "video/",
  "audio/",
  "font/",
  "application/zip",
  "application/gzip",
  "application/x-gzip",
  "application/pdf",
  "application/octet-stream",
];

const isCompressibleContentType = (contentType) => {
  if (!contentType) return true; // default JSON/text
  const lower = String(contentType).toLowerCase().split(";")[0].trim();
  return !SKIP_CONTENT_TYPES.some((prefix) => lower.startsWith(prefix));
};

/**
 * Lightweight HTTP compression middleware using Node's built-in `zlib` (Brotli & gzip).
 * Skips already-compressed assets (images/uploads/binaries) and small payloads (<1KB).
 */
const compressResponse = (req, res, next) => {
  if (req.method === "HEAD" || req.path.startsWith("/uploads")) {
    return next();
  }

  const acceptEncoding = String(req.headers["accept-encoding"] || "");
  const encoding = acceptEncoding.includes("br")
    ? "br"
    : acceptEncoding.includes("gzip")
    ? "gzip"
    : null;

  if (!encoding) {
    return next();
  }

  const origSend = res.send.bind(res);
  res.send = (body) => {
    if (
      res.headersSent ||
      res.getHeader("Content-Encoding") ||
      body === undefined ||
      body === null
    ) {
      return origSend(body);
    }

    const contentType = res.getHeader("Content-Type");
    if (!isCompressibleContentType(contentType)) {
      return origSend(body);
    }

    let buf;
    if (Buffer.isBuffer(body)) {
      buf = body;
    } else if (typeof body === "string") {
      buf = Buffer.from(body);
    } else if (typeof body === "object") {
      if (!contentType) {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
      }
      buf = Buffer.from(JSON.stringify(body));
    } else {
      return origSend(body);
    }

    if (buf.length < MIN_COMPRESS_BYTES) {
      return origSend(body);
    }

    const onCompressed = (err, compressed) => {
      if (err || !compressed) {
        return origSend(body);
      }
      res.setHeader("Content-Encoding", encoding);
      res.append("Vary", "Accept-Encoding");
      res.removeHeader("Content-Length");
      return origSend(compressed);
    };

    if (encoding === "br") {
      zlib.brotliCompress(
        buf,
        { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } },
        onCompressed
      );
    } else {
      zlib.gzip(buf, { level: 6 }, onCompressed);
    }
    return res;
  };

  return next();
};

module.exports = { compressResponse, isCompressibleContentType };
