"use client";

import Image from "next/image";

/**
 * Wrapper around `next/image` providing automatic AVIF/WebP optimization,
 * responsive `sizes`, lazy loading by default, and safe `unoptimized` fallback
 * for local `data:`/`blob:` previews.
 */
/**
 * Injects Cloudinary `f_auto,q_auto` (automatic WebP/AVIF + quality) on Cloudinary URLs
 * when not already transformed.
 */
function optimizeCloudinaryUrl(url, targetWidth) {
  if (typeof url !== "string") return url;
  if (!url.includes("res.cloudinary.com/") || !url.includes("/image/upload/")) {
    return url;
  }
  const [prefix, rest] = url.split("/image/upload/");
  if (!rest || rest.startsWith("f_auto")) return url;
  const widthTransform = targetWidth && Number.isFinite(targetWidth)
    ? `,w_${Math.min(Math.round(targetWidth * 2), 1600)},c_limit`
    : "";
  return `${prefix}/image/upload/f_auto,q_auto${widthTransform}/${rest}`;
}

export default function OptimizedImage({
  src,
  alt = "",
  className = "",
  fill = false,
  width,
  height,
  sizes,
  priority = false,
  loading,
  quality = 80,
  ...rest
}) {
  if (!src) return null;

  const finalSrc = optimizeCloudinaryUrl(src, fill ? undefined : width);
  const isInlineOrBlob =
    typeof finalSrc === "string" && (finalSrc.startsWith("data:") || finalSrc.startsWith("blob:"));
  const isCloudinary = typeof finalSrc === "string" && finalSrc.includes("res.cloudinary.com/");

  const resolvedLoading = priority ? undefined : (loading || "lazy");

  if (fill) {
    return (
      <Image
        src={finalSrc}
        alt={alt}
        fill
        sizes={sizes || "(max-width: 768px) 100vw, 50vw"}
        priority={priority}
        loading={resolvedLoading}
        quality={quality}
        unoptimized={isInlineOrBlob || isCloudinary}
        className={className}
        {...rest}
      />
    );
  }

  return (
    <Image
      src={finalSrc}
      alt={alt}
      width={width || 400}
      height={height || 400}
      sizes={sizes}
      priority={priority}
      loading={resolvedLoading}
      quality={quality}
      unoptimized={isInlineOrBlob || isCloudinary}
      className={className}
      {...rest}
    />
  );
}
