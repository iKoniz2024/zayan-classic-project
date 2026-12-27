import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
  preload: false,
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
  preload: false,
});

import { getApiUrl, getPublicApiUrl } from "@/utils/getApiUrl";

async function fetchPublicSettings() {
  try {
    const apiUrl = getApiUrl();
    const res = await fetch(`${apiUrl}/settings`, {
      next: { revalidate: 3600 }, // Cache for 1 hour
      signal: AbortSignal.timeout(1500),
    });
    if (res.ok) return await res.json();
  } catch {
    // If backend is cold/slow, don't block initial page load
  }
  return null;
}

export async function generateMetadata() {
  const defaultMetadata = {
    title: {
      default: "Zayan Classic | Premium Fashion & Clothing",
      template: "%s | Zayan Classic",
    },
    description: "Discover the latest trends in fashion with Zayan Classic.",
    metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://zayanclassic.com"),
    alternates: {
      canonical: "/",
    },
  };

  const data = await fetchPublicSettings();
  if (data) {
    const publicApiUrl = getPublicApiUrl();
    defaultMetadata.icons = {
      icon: `${publicApiUrl}/settings/logo`,
      shortcut: `${publicApiUrl}/settings/logo`,
      apple: `${publicApiUrl}/settings/logo`,
    };
    if (data?.siteName) {
      defaultMetadata.title = {
        default: `${data.siteName} | Premium Fashion & Clothing`,
        template: `%s | ${data.siteName}`,
      };
    }
  }

  return defaultMetadata;
}

import Providers from "@/components/Providers";
import MainLayout from "@/layouts/MainLayout";

export default async function RootLayout({ children }) {
  const initialSettings = await fetchPublicSettings();
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="min-h-full flex flex-col" suppressHydrationWarning>
        <Providers initialSettings={initialSettings}>
          {children}
        </Providers>
      </body>
    </html>
  );
}
