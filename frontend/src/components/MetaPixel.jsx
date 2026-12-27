"use client";

import { useEffect, useState, Suspense } from "react";
import Script from "next/script";
import { usePathname, useSearchParams } from "next/navigation";
import useSettings from "@/hooks/useSettings";
import { hasTrackingConsent, trackMetaPixelEvent } from "@/utils/metaPixel";

function MetaPixelPageViewTracker() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const searchKey = searchParams?.toString() || "";

  useEffect(() => {
    trackMetaPixelEvent("PageView", {});
  }, [pathname, searchKey]);

  return null;
}

export default function MetaPixel() {
  const { metaPixels, metaPixelId } = useSettings();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  let pixelIds = [];

  if (Array.isArray(metaPixels) && metaPixels.length > 0) {
    pixelIds = metaPixels
      .map((item) => (item?.pixelId || "").trim())
      .filter((id) => /^\d+$/.test(id));
  } else if (metaPixelId && metaPixelId.trim()) {
    pixelIds = metaPixelId
      .split(",")
      .map((id) => id.trim())
      .filter((id) => /^\d+$/.test(id));
  }

  // Ensure window.fbq queue exists before external fbevents.js loads via lazyOnload
  useEffect(() => {
    if (!mounted || !hasTrackingConsent() || pixelIds.length === 0) return;
    if (!window.fbq) {
      const n = (window.fbq = function () {
        n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
      });
      if (!window._fbq) window._fbq = n;
      n.push = n;
      n.loaded = true;
      n.version = "2.0";
      n.queue = [];
      pixelIds.forEach((id) => window.fbq("init", id));
    }
  }, [mounted, pixelIds.join(",")]);

  if (!mounted || !hasTrackingConsent() || pixelIds.length === 0) {
    return null;
  }

  return (
    <>
      <Script
        id="meta-pixel-script"
        strategy="lazyOnload"
        src="https://connect.facebook.net/en_US/fbevents.js"
      />
      <Suspense fallback={null}>
        <MetaPixelPageViewTracker />
      </Suspense>
      <noscript>
        {pixelIds.map((id) => (
          <img
            key={id}
            height="1"
            width="1"
            style={{ display: "none" }}
            src={`https://www.facebook.com/tr?id=${id}&ev=PageView&noscript=1`}
            alt=""
          />
        ))}
      </noscript>
    </>
  );
}
