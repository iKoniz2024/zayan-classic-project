"use client";

import OptimizedImage from "@/components/ui/OptimizedImage";

import Link from 'next/link';
import { useState, useRef, useEffect } from "react";

import { m } from "framer-motion";
import { formatBDT } from "@/utils/currency";
import OrderModal from "@/components/ui/OrderModal";
import { useQueryClient } from "@tanstack/react-query";
import { getProductById } from "@/services/product.api";
import { useAuth } from "@/hooks/useAuth";

export default function NewArrivalsProductCard({ product, index }) {
  const [showModal, setShowModal] = useState(false);
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const isAdmin = user?.role === "admin";
  const hasDiscount = product.discountPercentage > 0;
  const discountedPrice = hasDiscount
    ? (product.price * (1 - product.discountPercentage / 100)).toFixed(2)
    : null;
  const isOutOfStock = product.stock === 0;

  const prefetchTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current);
    };
  }, []);

  const handlePrefetch = () => {
    if (!product?._id || queryClient.getQueryData(["product", product._id])) return;
    if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current);
    prefetchTimerRef.current = setTimeout(() => {
      queryClient.prefetchQuery({
        queryKey: ["product", product._id],
        queryFn: () => getProductById(product._id),
      });
    }, 150);
  };

  const cancelPrefetch = () => {
    if (prefetchTimerRef.current) {
      clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = null;
    }
  };

  return (
    <>
      <m.div
        custom={index}
        initial="hidden"
        whileInView="visible"
        viewport={{ once: true, margin: "-40px" }}
        variants={{
          hidden: { opacity: 0, y: 20 },
          visible: (i) => ({
            opacity: 1,
            y: 0,
            transition: { delay: Math.min(i * 0.015, 0.08), duration: 0.15, ease: "easeOut" },
          }),
        }}
        className="shrink-0 w-37.5 sm:w-45"
      >
        <div className="flex h-full flex-col overflow-hidden rounded-lg border border-border bg-card">
          <Link
            href={`/product/${product._id}`}
            className="block"
            onMouseEnter={handlePrefetch}
            onMouseLeave={cancelPrefetch}
          >
            <div className="relative aspect-3/4 overflow-hidden bg-muted">
              <OptimizedImage
                fill
                sizes="(max-width: 640px) 50vw, (max-width: 1024px) 25vw, 20vw"
                src={product.thumbnail || product.images?.[0] || null}
                alt={product.title}
                className="object-cover transition-transform duration-300 hover:scale-105"
                loading="lazy"
                decoding="async"
              />
              {hasDiscount && (
                <div className="absolute left-0 top-4 z-10 rounded-r bg-foreground px-2 py-1 text-[10px] font-bold text-background">
                  -{Math.round(product.discountPercentage)}%
                </div>
              )}
              {isOutOfStock && (
                <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/60 backdrop-blur-sm">
                  <span className="rounded bg-foreground px-2 py-1 text-[10px] font-semibold text-background">
                    Out of Stock
                  </span>
                </div>
              )}
            </div>
          </Link>

          <div className="flex flex-1 flex-col p-2.5">
            <h3 className="line-clamp-1 text-xs font-semibold text-foreground truncate mb-1">
              {product.title}
            </h3>

            <div className="mt-auto flex items-baseline gap-1.5">
              <span className="text-xs sm:text-sm font-bold text-foreground">
                {formatBDT(hasDiscount ? discountedPrice : product.price)}
              </span>
              {hasDiscount && (
                <span className="text-[10px] text-muted-foreground line-through">
                  {formatBDT(product.price)}
                </span>
              )}
            </div>
          </div>

          {!isAdmin && (
            <div className="p-2.5 pt-0 mt-auto">
              <button
                disabled={isOutOfStock}
                onClick={() => setShowModal(true)}
                className="w-full rounded bg-foreground py-1.5 text-[11px] font-medium text-background transition-all hover:bg-foreground/90 active:scale-[0.97] disabled:opacity-50 cursor-pointer"
              >
                {isOutOfStock ? "Unavailable" : "অর্ডার করুন"}
              </button>
            </div>
          )}
        </div>
      </m.div>

      {!isAdmin && (
        <OrderModal
          product={product}
          open={showModal}
          onClose={() => setShowModal(false)}
        />
      )}
    </>
  );
}
