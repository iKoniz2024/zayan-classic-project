"use client";

import OptimizedImage from "@/components/ui/OptimizedImage";

import { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { m } from "framer-motion";
import { ShoppingCart, Trophy, Sparkles, Star, Flame } from "lucide-react";
import { getRelatedProducts, getProductById } from "@/services/product.api";
import { Badge } from "@/components/ui/badge";
import { formatBDT } from "@/utils/currency";
import OrderModal from "@/components/ui/OrderModal";
import { useAuth } from "@/hooks/useAuth";

const badgeConfig = {
  "best-seller": {
    label: "Best Seller",
    icon: Trophy,
    className: "bg-foreground text-background",
  },
  "new-arrival": {
    label: "New Arrival",
    icon: Sparkles,
    className: "bg-foreground text-background",
  },
  "top-rated": {
    label: "Top Rated",
    icon: Star,
    className: "bg-foreground text-background",
  },
  popular: {
    label: "Popular",
    icon: Flame,
    className: "bg-foreground text-background",
  },
};

function CompactProductCard({ product, index }) {
  const [showModal, setShowModal] = useState(false);
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const isAdmin = user?.role === "admin";

  const hasDiscount = product.discountPercentage > 0;
  const discountedPrice = hasDiscount
    ? (product.price * (1 - product.discountPercentage / 100)).toFixed(2)
    : null;
  const isOutOfStock = product.stock === 0;
  const activeBadgeKey = product.badge;
  const activeBadgeInfo = activeBadgeKey ? badgeConfig[activeBadgeKey] : null;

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
          hidden: { opacity: 0, y: 16 },
          visible: (i) => ({
            opacity: 1,
            y: 0,
            transition: { delay: Math.min(i * 0.015, 0.08), duration: 0.15, ease: "easeOut" },
          }),
        }}
      >
        <div className="group relative flex h-full flex-col justify-between overflow-hidden rounded-xl border border-border bg-card shadow-sm transition-all duration-300 hover:-translate-y-1 hover:shadow-md">
          {/* Image Container */}
          <Link
            href={`/product/${product._id}`}
            className="relative block aspect-square w-full overflow-hidden bg-muted"
            onMouseEnter={handlePrefetch}
            onMouseLeave={cancelPrefetch}
          >
            {/* Badges */}
            {activeBadgeInfo && (
              <div className="absolute left-2 top-2 z-10">
                <Badge className={`text-[10px] font-semibold px-2 py-0.5 shadow-md flex items-center gap-1 ${activeBadgeInfo.className}`}>
                  {(() => {
                    const Icon = activeBadgeInfo.icon;
                    return <Icon className="size-3" />;
                  })()}
                  <span>{activeBadgeInfo.label}</span>
                </Badge>
              </div>
            )}

            {hasDiscount && (
              <div className="absolute right-2 top-2 z-10">
                <Badge variant="destructive" className="text-[10px] font-semibold px-1.5 py-0.5 shadow-md">
                  -{Math.round(product.discountPercentage)}%
                </Badge>
              </div>
            )}

            <OptimizedImage
              src={product.thumbnail || product.images?.[0] || undefined}
              alt={product.title}
              fill
              sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 20vw"
              className="object-cover transition-transform duration-500 group-hover:scale-105"
            />

            {isOutOfStock && (
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-background/70 backdrop-blur-sm">
                <span className="rounded-full bg-destructive px-2 py-0.5 text-[10px] font-semibold text-destructive-foreground">
                  Stock Out
                </span>
              </div>
            )}
          </Link>

          {/* Title & Price Body */}
          <div className="flex flex-1 flex-col justify-between p-2.5">
            <h3 className="line-clamp-2 text-xs font-semibold text-foreground leading-snug min-h-[2.25rem] flex items-start">
              {product.title}
            </h3>

            <div className="mt-auto flex items-baseline gap-1 sm:gap-1.5 flex-wrap pt-1.5">
              <span className="text-xs sm:text-sm font-bold text-foreground">
                {formatBDT(hasDiscount ? discountedPrice : product.price)}
              </span>
              {hasDiscount && (
                <span className="text-[10px] text-muted-foreground line-through font-normal">
                  {formatBDT(product.price)}
                </span>
              )}
            </div>
          </div>

          {/* Bottom Order Button */}
          {!isAdmin && (
            <button
              disabled={isOutOfStock}
              onClick={() => setShowModal(true)}
              className="w-full flex items-center justify-center gap-1.5 bg-foreground py-2 text-xs sm:text-sm font-bold text-background transition-colors hover:bg-foreground/90 disabled:opacity-50 cursor-pointer mt-auto"
            >
              <ShoppingCart className="size-3.5" />
              <span>{isOutOfStock ? "Unavailable" : "অর্ডার করুন"}</span>
            </button>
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

export default function RelatedProducts({ currentProduct, initialData }) {
  const queryClient = useQueryClient();
  const categorySlug = typeof currentProduct?.category === "object"
    ? currentProduct?.category?.slug || currentProduct?.category?.name || ""
    : currentProduct?.category || "";
  const currentId = currentProduct?._id;

  const { data: relatedProducts = [], isLoading } = useQuery({
    queryKey: ["related-products", categorySlug, currentId],
    queryFn: () => getRelatedProducts(currentId, categorySlug),
    initialData: () => {
      // 1. Prioritize server-provided initialData
      if (initialData && Array.isArray(initialData) && initialData.length > 0) {
        return initialData;
      }

      // 2. Client-side instant cache bridge:
      // Instantly load from React Query cached products (from home, all products, flash sale, best sellers)
      const listQueries = queryClient.getQueriesData({ queryKey: ["products"] });
      const sameCategory = [];
      const fallbackList = [];
      const seen = new Set();
      if (currentId) seen.add(String(currentId));

      for (const [, result] of listQueries) {
        const prods = result?.products || (Array.isArray(result) ? result : []);
        for (const p of prods) {
          const pId = String(p?._id || "");
          if (!pId || seen.has(pId)) continue;
          seen.add(pId);

          const pCat = typeof p.category === "object" ? p.category?.slug || p.category?.name : p.category;
          if (pCat && categorySlug && String(pCat).toLowerCase() === String(categorySlug).toLowerCase()) {
            sameCategory.push(p);
          } else {
            fallbackList.push(p);
          }
        }
      }

      const combined = [...sameCategory, ...fallbackList].slice(0, 12);
      if (combined.length > 0) return combined;
      return undefined;
    },
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    enabled: !!currentId,
  });

  return (
    <section className="mt-14 border-t border-border/80 pt-10">
      <m.div
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true }}
        transition={{ duration: 0.5 }}
        className="mb-6 text-center sm:mb-8"
      >
        <h2 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">
          Related Products
        </h2>
      </m.div>

      {relatedProducts.length > 0 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {relatedProducts.map((product, i) => (
            <CompactProductCard
              key={product._id}
              product={product}
              index={i}
            />
          ))}
        </div>
      ) : !isLoading ? (
        <div className="rounded-xl border border-dashed border-border/80 py-10 text-center">
          <p className="text-sm font-medium text-muted-foreground">
            No related products found
          </p>
        </div>
      ) : null}
    </section>
  );
}
