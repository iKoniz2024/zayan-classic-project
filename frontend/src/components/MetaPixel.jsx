"use client";

import { useEffect, Suspense } from "react";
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

  if (!hasTrackingConsent()) {
    return null;
  }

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

  if (pixelIds.length === 0) {
    return null;
  }

  const initScripts = pixelIds.map((id) => `fbq('init', '${id}');`).join("\n");

  return (
    <>
      <Script
        id="meta-pixel-script"
        strategy="afterInteractive"
        dangerouslySetInnerHTML={{
          __html: `
            !function(f,b,e,v,n,t,s)
            {if(f.fbq)return;n=f.fbq=function(){n.callMethod?
            n.callMethod.apply(n,arguments):n.queue.push(arguments)};
            if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
            n.queue=[];t=b.createElement(e);t.async=!0;
            t.src=v;s=b.getElementsByTagName(e)[0];
            s.parentNode.insertBefore(t,s)}(window, document,'script',
            'https://connect.facebook.net/en_US/fbevents.js');
            ${initScripts}
          `,
        }}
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
