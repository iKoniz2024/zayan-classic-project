"use client";

import { useEffect, useRef, useState, Suspense } from "react";
import Script from "next/script";
import { usePathname, useSearchParams } from "next/navigation";
import useSettings from "@/hooks/useSettings";
import { hasTrackingConsent } from "@/utils/metaPixel";
import { trackGa4PageView } from "@/utils/ga4";

function GtmPageViewTracker({ enabled }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const searchKey = searchParams?.toString() || "";
  const lastTrackedPathRef = useRef("");

  useEffect(() => {
    if (!enabled) return;
    const fullPath = searchKey ? `${pathname}?${searchKey}` : pathname;
    if (lastTrackedPathRef.current === fullPath) return;
    lastTrackedPathRef.current = fullPath;
    trackGa4PageView({ pagePath: fullPath });
  }, [enabled, pathname, searchKey]);

  return null;
}

export default function GoogleTagManager() {
  const { gtmId } = useSettings();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const cleanGtmId = (gtmId || "").trim();
  const isValidGtmId = Boolean(cleanGtmId && /^GTM-[A-Z0-9]+$/i.test(cleanGtmId));

  if (!mounted || !isValidGtmId || !hasTrackingConsent()) {
    return null;
  }

  return (
    <>
      <Script
        id="google-tag-manager"
        strategy="lazyOnload"
        dangerouslySetInnerHTML={{
          __html: `
            (function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
            new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
            j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
            'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
            })(window,document,'script','dataLayer','${cleanGtmId}');
          `,
        }}
      />
      <Suspense fallback={null}>
        <GtmPageViewTracker enabled={isValidGtmId} />
      </Suspense>
      <noscript>
        <iframe
          src={`https://www.googletagmanager.com/ns.html?id=${cleanGtmId}`}
          height="0"
          width="0"
          style={{ display: "none", visibility: "hidden" }}
        />
      </noscript>
    </>
  );
}
