"use client";

import { useState, Suspense } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LazyMotion, domAnimation } from "framer-motion";
import AuthProvider from "@/context/AuthProvider";
import { CartProvider } from "@/context/CartContext";
import { ThemeProvider } from "@/context/ThemeProvider";
import { Toaster } from "react-hot-toast";
import { HelmetProvider } from "react-helmet-async";
import useSettings from "@/hooks/useSettings";
import MetaPixel from "@/components/MetaPixel";
import GoogleTagManager from "@/components/GoogleTagManager";

import NavigationProgressBar from "@/components/NavigationProgressBar";

function DynamicFaviconUpdater() {
  useSettings();
  return null;
}

export default function Providers({ children, initialSettings }) {
  const [queryClient] = useState(() => {
    const qc = new QueryClient({
      defaultOptions: {
        queries: {
          staleTime: 5 * 60 * 1000,
          gcTime: 10 * 60 * 1000,
          refetchOnMount: false,
          refetchOnWindowFocus: false,
        },
      },
    });
    if (initialSettings) {
      qc.setQueryData(["settings"], initialSettings);
    }
    return qc;
  });

  return (
    <HelmetProvider>
      <LazyMotion features={domAnimation}>
      <AuthProvider>
        <ThemeProvider>
          <CartProvider>
            <QueryClientProvider client={queryClient}>
              <Suspense fallback={null}>
                <NavigationProgressBar />
              </Suspense>
              <DynamicFaviconUpdater />
              <MetaPixel />
              <GoogleTagManager />
              {children}
              <Toaster
                position="top-right"
                containerStyle={{
                  zIndex: 99999999,
                }}
                toastOptions={{
                  duration: 3000,
                  style: {
                    borderRadius: "10px",
                    background: "#1a1a1a",
                    color: "#fff",
                    zIndex: 99999999,
                  },
                  success: {
                    iconTheme: {
                      primary: "#fff",
                      secondary: "#1a1a1a",
                    },
                  },
                  error: {
                    iconTheme: {
                      primary: "#fff",
                      secondary: "#1a1a1a",
                    },
                  },
                }}
              />
            </QueryClientProvider>
          </CartProvider>
        </ThemeProvider>
      </AuthProvider>
      </LazyMotion>
    </HelmetProvider>
  );
}
