"use client";

import OptimizedImage from "@/components/ui/OptimizedImage";

import Link from 'next/link';
import { useRouter, useParams } from 'next/navigation';
import { useState, useMemo, useEffect, useRef } from "react";
import RelatedProducts from "@/components/sections/RelatedProducts";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Minus,
  Plus,
  Truck,
  Shield,
  RotateCcw,
  ChevronRight,
  Home,
  ShoppingCart,
  Store,
  ChevronDown,
  Ruler,
  X,
} from "lucide-react";
import toast from "react-hot-toast";
import { getProductById } from "@/services/product.api";
import { setDirectOrder } from "@/utils/localCart";
import { useAddToCart } from "@/hooks/useAddToCart";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { formatBDT } from "@/utils/currency";
import { Helmet } from "react-helmet-async";
import useSettings from "@/hooks/useSettings";
import { useAuth } from "@/hooks/useAuth";



function ProductSkeleton() {
  return (
    <div className="container mx-auto px-4 py-8">
      <div className="flex flex-col gap-8 lg:flex-row">
        <Skeleton className="aspect-square w-full rounded-xl lg:w-1/2" />
        <div className="flex-1 space-y-4">
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-8 w-3/4" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-6 w-32" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-10 w-full rounded-lg" />
        </div>
      </div>
    </div>
  );
}

import usePageTitle from "@/hooks/usePageTitle";
import { trackMetaPixelEvent } from "@/utils/metaPixel";
import { trackGa4ViewItem } from "@/utils/ga4";

export default function ProductDetails({ initialProduct, initialRelatedProducts, id: propId }) {
  const { siteName } = useSettings();
  const params = useParams();
  const id = propId || params?.id;
  const router = useRouter();
  const { addToCart } = useAddToCart();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [selectedImage, setSelectedImage] = useState(0);
  const [selectedSize, setSelectedSize] = useState(null);
  const [selectedColor, setSelectedColor] = useState(null);
  const [activeDisplayImage, setActiveDisplayImage] = useState(null);
  const [quantity, setQuantity] = useState(1);
  const [activeTab, setActiveTab] = useState("description");
  const [shareUrl, setShareUrl] = useState("");
  const [showSizeModal, setShowSizeModal] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setShareUrl(window.location.href);
    }
  }, []);

  const queryClient = useQueryClient();

  const { data: product, isLoading } = useQuery({
    queryKey: ["product", id],
    queryFn: () => getProductById(id),
    initialData: () => {
      // Only treat as authoritative initialData if it's a complete product object (not a stripped catalog item)
      const hasFullDetails = (p) =>
        Boolean(p && ("sku" in p || "meta" in p || "description" in p || p.images?.length > 1 || p.sizeMeasurements?.length > 0 || p.sizeChart));
      if (hasFullDetails(initialProduct)) return initialProduct;
      const cached = queryClient.getQueryData(["product", id]);
      if (hasFullDetails(cached)) return cached;
      return undefined;
    },
    placeholderData: () => {
      if (initialProduct) return initialProduct;
      const cached = queryClient.getQueryData(["product", id]);
      if (cached) return cached;
      const allQueries = queryClient.getQueriesData({});
      for (const [, result] of allQueries) {
        const prods = result?.products || (Array.isArray(result) ? result : []);
        if (Array.isArray(prods)) {
          const match = prods.find((p) => String(p?._id) === String(id));
          if (match) return match;
        }
      }
      return undefined;
    },
    enabled: !!id,
    staleTime: 5 * 60 * 1000,
  });

  usePageTitle(product?.title || "Product Details");

  // Sync color, size & display image when product loads
  useEffect(() => {
    if (product && product._id) {
      setSelectedSize(null);
      setQuantity(1);
      if (product.colors?.length > 0) {
        setSelectedColor(product.colors[0]);
        if (product.colors[0].image) {
          setActiveDisplayImage(product.colors[0].image);
        }
      } else {
        setSelectedColor(null);
        setActiveDisplayImage(null);
      }
    }
  }, [product?._id]);

  const trackedViewProductIdRef = useRef("");

  useEffect(() => {
    if (id) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    if (product && product._id && trackedViewProductIdRef.current !== String(product._id)) {
      trackedViewProductIdRef.current = String(product._id);
      const currentPrice = product.discountPercentage > 0
        ? Number((product.price * (1 - product.discountPercentage / 100)).toFixed(2))
        : Number(product.price || 0);

      trackMetaPixelEvent("ViewContent", {
        content_name: product.title,
        content_ids: [String(product._id)],
        content_type: "product",
        value: currentPrice,
        currency: "BDT",
      });
      trackGa4ViewItem(product);
    }
  }, [id, product]);

  const allImages = useMemo(() => {
    if (!product) return [];
    const imgs = [];
    if (product.thumbnail) imgs.push(product.thumbnail);
    if (product.images?.length) {
      product.images.forEach((img) => {
        if (img && !imgs.includes(img)) imgs.push(img);
      });
    }
    if (product.colors?.length) {
      product.colors.forEach((c) => {
        if (c?.image && !imgs.includes(c.image)) imgs.push(c.image);
      });
    }
    return imgs.length > 0 ? imgs : (product.thumbnail ? [product.thumbnail] : []);
  }, [product]);

  const hasDiscount = product?.discountPercentage > 0;
  const discountedPrice = hasDiscount
    ? (product.price * (1 - product.discountPercentage / 100)).toFixed(2)
    : null;

  const [isAddingToCart, setIsAddingToCart] = useState(false);
  const [isOrdering, setIsOrdering] = useState(false);

  const validateSelection = () => {
    if (product?.sizes?.length > 0 && !selectedSize) {
      toast.error("Please select a size");
      return false;
    }
    if (product?.colors?.length > 0 && !selectedColor) {
      toast.error("Please select a color");
      return false;
    }
    return true;
  };

  const handleAddToCart = async () => {
    if (isAddingToCart || isOrdering) return;
    if (!validateSelection()) return;

    setIsAddingToCart(true);
    try {
      await addToCart(
        product,
        quantity,
        selectedSize || "",
        selectedColor?.name || "",
        selectedColor?.image || ""
      );
    } finally {
      setIsAddingToCart(false);
    }
  };

  const handleBuyNow = () => {
    if (isAddingToCart || isOrdering) return;
    if (!validateSelection()) return;

    setIsOrdering(true);
    try {
      const finalPrice = product.discountPercentage > 0
        ? Number((product.price * (1 - product.discountPercentage / 100)).toFixed(2))
        : Number(product.price || 0);

      const orderItem = {
        productId: product._id,
        title: product.title,
        thumbnail: selectedColor?.image || product.thumbnail || product.images?.[0] || null,
        colorImage: selectedColor?.image || null,
        price: finalPrice,
        stock: product.stock ?? 0,
        category: typeof product.category === "string"
          ? product.category
          : product.category?.name || product.category?.slug || "",
        quantity,
        size: selectedSize || "",
        color: selectedColor?.name || "",
      };

      setDirectOrder(orderItem);
      router.push("/checkout?direct=1");
    } finally {
      setIsOrdering(false);
    }
  };

  if (isLoading && !product) return <ProductSkeleton />;

  if (!product) {
    return (
      <div className="container mx-auto px-4 py-12 text-center">
        <p className="text-muted-foreground">Product not found.</p>
        <Button
          className="mt-4"
          onClick={() => {
            if (typeof window !== "undefined" && window.history.length > 1) {
              router.back();
            } else {
              router.push("/products");
            }
          }}
        >
          Go Back
        </Button>
      </div>
    );
  }

  const renderSizeMeasurementTable = () => {
    const measurements =
      product?.sizeMeasurements && product.sizeMeasurements.length > 0
        ? product.sizeMeasurements
        : null;

    if (measurements && measurements.length > 0) {
      const KNOWN_FIELD_ORDER = [
        "chest",
        "long",
        "body",
        "shoulder",
        "sleeve",
        "waist",
        "hip",
        "thigh",
        "ageGroup",
        "footLength",
        "euSize",
      ];

      const columnKeysSet = new Set();
      measurements.forEach((m) => {
        Object.keys(m || {}).forEach((k) => {
          if (k !== "size" && k !== "_id" && m[k] !== undefined && m[k] !== null && m[k] !== "") {
            columnKeysSet.add(k);
          }
        });
      });

      const columnKeys = Array.from(columnKeysSet).sort((a, b) => {
        const idxA = KNOWN_FIELD_ORDER.indexOf(a);
        const idxB = KNOWN_FIELD_ORDER.indexOf(b);
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return a.localeCompare(b);
      });

      const FIELD_LABELS = {
        chest: "Chest (বুক)",
        long: "Length (দৈর্ঘ্য)",
        body: "Body (বুক)",
        shoulder: "Shoulder (কাধ)",
        sleeve: "Sleeve (হাতা)",
        waist: "Waist (কোমর)",
        hip: "Hip (হিপ)",
        thigh: "Thigh (রান)",
        ageGroup: "Age (বয়স)",
        footLength: "Foot Length (পায়ের দৈর্ঘ্য)",
        euSize: "EU/UK Size",
      };

      if (columnKeys.length > 0) {
        return (
          <div className="overflow-hidden rounded-lg border border-border bg-card shadow-sm">
            <div className="bg-muted py-2.5 text-center text-sm font-bold text-foreground border-b border-border flex items-center justify-center gap-2">
              <Ruler className="size-4 text-primary" />
              Size Measurement (Inches)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-muted-foreground">
                    <th className="px-3 py-2 font-semibold text-center">Size</th>
                    {columnKeys.map((key) => (
                      <th key={key} className="px-3 py-2 font-semibold text-center whitespace-nowrap">
                        {FIELD_LABELS[key] || key}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {measurements.map((m, i) => (
                    <tr key={i} className="hover:bg-muted/20 transition-colors">
                      <td className="px-3 py-2 font-bold text-foreground text-center bg-muted/10">{m.size}</td>
                      {columnKeys.map((key) => (
                        <td key={key} className="px-3 py-2 text-foreground text-center">
                          {m[key] || "-"}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      }
    }

    if (product?.sizeChart && !product.sizeChart.includes("placehold.co")) {
      return (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-sm">
          <div className="bg-muted py-2.5 text-center text-sm font-bold text-foreground border-b border-border flex items-center justify-center gap-2">
            <Ruler className="size-4 text-primary" />
            Size Measurement
          </div>
          <div className="p-2">
            <OptimizedImage
              width={600} height={400} loading="lazy" src={product.sizeChart}
              alt="Size Measurement"
              className="w-full h-auto object-contain rounded"
            />
          </div>
        </div>
      );
    }

    return null;
  };

  const mainDisplayImage = activeDisplayImage || allImages[selectedImage] || product.thumbnail;

  return (
    <>
      <Helmet>
        <title>{`${product.title} | ${siteName}`}</title>
      </Helmet>

      {/* Breadcrumb */}
      <div className="border-b border-border bg-background">
        <div className="container mx-auto flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
          <Link href="/" className="hover:text-foreground">
            <Home className="size-4" />
          </Link>
          <ChevronRight className="size-3" />
          <Link href="/products" className="hover:text-foreground">
            Shop
          </Link>
          <ChevronRight className="size-3" />
          <span className="text-foreground">{product.title}</span>
        </div>
      </div>

      <div className="container mx-auto px-4 py-6 lg:py-10">
        <div className="flex flex-col gap-6 lg:flex-row">
          {/* Left - Images lg:w-[35%] */}
          <div className="flex flex-col gap-3 lg:w-[35%]">
            <div className="relative overflow-hidden border border-border bg-muted">
              <OptimizedImage
                width={600} height={750} priority src={mainDisplayImage}
                sizes="(max-width: 1024px) 100vw, 35vw"
                alt={product.title}
                className="aspect-4/5 w-full object-cover"
              />
              {hasDiscount && (
                <div className="absolute left-3 top-3">
                  <Badge className="bg-foreground text-background text-xs font-semibold">
                    -{Math.round(product.discountPercentage)}%
                  </Badge>
                </div>
              )}
            </div>

            {allImages.length > 1 && (
              <div className="flex gap-2 overflow-x-auto pb-1">
                {allImages.map((img, i) => (
                  <button
                    key={i}
                    onClick={() => {
                      setSelectedImage(i);
                      setActiveDisplayImage(img);
                    }}
                    className={`size-16 shrink-0 overflow-hidden rounded border transition-colors sm:size-20 ${img === mainDisplayImage
                      ? "border-foreground"
                      : "border-border hover:border-muted-foreground/50"
                      }`}
                  >
                    <OptimizedImage
                      width={80} height={80} loading="lazy" src={img}
                      alt={`${product.title} ${i + 1}`}
                      className="h-full w-full object-cover"
                    />
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Middle - Product Info lg:w-[35%] */}
          <div className="flex flex-1 flex-col gap-4 lg:w-[35%]">
            <h1 className="text-2xl font-bold text-foreground lg:text-3xl">
              {product.title}
            </h1>

            {product.sku && (
              <p className="text-sm font-medium text-muted-foreground">
                SKU : {product.sku}
              </p>
            )}

            {/* Price */}
            <div className="flex items-baseline gap-3">
              <span className="text-2xl font-bold text-foreground">
                {formatBDT(hasDiscount ? discountedPrice : product.price)}
              </span>
              {hasDiscount && (
                <span className="text-base text-muted-foreground line-through">
                  {formatBDT(product.price)}
                </span>
              )}
            </div>

            {/* Color Family Selection */}
            {product?.colors?.length > 0 && (
              <div className="space-y-2 border-b border-border pb-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-foreground">
                    Color Family : <span className="font-normal text-muted-foreground">{selectedColor?.name || "Select a color"}</span>
                  </span>
                  <ChevronDown className="size-4 text-foreground" />
                </div>
                <div className="flex flex-wrap gap-2">
                  {product.colors.map((colorObj, index) => {
                    const isSelected = selectedColor?.name === colorObj.name;
                    return (
                      <button
                        key={index}
                        type="button"
                        onClick={() => {
                          setSelectedColor(colorObj);
                          if (colorObj.image) {
                            setActiveDisplayImage(colorObj.image);
                          }
                        }}
                        className={`group relative flex items-center gap-2 rounded-lg border-2 p-1.5 transition-all ${isSelected
                            ? "border-foreground bg-muted/40 ring-1 ring-foreground"
                            : "border-border hover:border-foreground/50 bg-background"
                          }`}
                      >
                        <div className="size-10 overflow-hidden rounded border border-border bg-muted shrink-0">
                          <OptimizedImage
                            width={40} height={40} loading="lazy" src={colorObj.image || product.thumbnail}
                            alt={colorObj.name}
                            className="h-full w-full object-cover"
                          />
                        </div>
                        <span className="pr-2 text-xs font-semibold text-foreground">
                          {colorObj.name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Size Selection */}
            {product?.sizes?.length > 0 && (
              <div className="space-y-2 border-b border-border pb-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-foreground">
                    Select Size :
                  </span>
                  {(product?.sizeMeasurements?.length > 0 || (product?.sizeChart && !product.sizeChart.includes("placehold.co"))) && (
                    <button
                      type="button"
                      onClick={() => setShowSizeModal(true)}
                      className="flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline cursor-pointer"
                    >
                      <Ruler className="size-3.5" />
                      Size Guide (পরিমাপ চার্ট)
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {product.sizes.map((size) => (
                    <button
                      key={size}
                      onClick={() => setSelectedSize(size)}
                      className={`min-w-10 border px-3 py-1.5 text-sm font-medium transition-colors ${selectedSize === size
                        ? "border-foreground bg-foreground text-background"
                        : "border-border bg-background text-foreground hover:border-foreground/50"
                        }`}
                    >
                      {size}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Quantity and Actions */}
            <div className="space-y-3">
              <div>
                <span className="text-sm font-bold text-foreground">
                  Select Quantity :
                </span>
                <div className="mt-1.5 flex items-center rounded border border-border w-fit">
                  <button
                    type="button"
                    onClick={() => setQuantity(Math.max(1, quantity - 1))}
                    className="flex size-10 items-center justify-center text-foreground transition-colors hover:bg-muted cursor-pointer"
                  >
                    <Minus className="size-4" />
                  </button>
                  <span className="flex size-10 items-center justify-center border-x border-border text-sm font-medium text-foreground">
                    {quantity}
                  </span>
                  <button
                    type="button"
                    onClick={() => setQuantity(quantity + 1)}
                    className="flex size-10 items-center justify-center text-foreground transition-colors hover:bg-muted cursor-pointer"
                  >
                    <Plus className="size-4" />
                  </button>
                </div>
              </div>

              {!isAdmin && (
                <div className="grid grid-cols-2 gap-3 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    className="h-11 rounded border-2 border-foreground/20 text-foreground hover:bg-foreground hover:text-background text-sm sm:text-base font-bold active:scale-[0.97] cursor-pointer flex items-center justify-center gap-2 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={product.stock === 0 || isAddingToCart || isOrdering}
                    onClick={handleAddToCart}
                  >
                    <ShoppingCart className="size-4" />
                    {product.stock === 0 ? "Out of Stock" : isAddingToCart ? "Adding..." : "Add to Cart"}
                  </Button>

                  <Button
                    type="button"
                    size="lg"
                    className="h-11 rounded bg-primary text-primary-foreground hover:bg-primary/90 text-sm sm:text-base font-bold active:scale-[0.97] cursor-pointer flex items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={product.stock === 0 || isAddingToCart || isOrdering}
                    onClick={handleBuyNow}
                  >
                    {product.stock === 0 ? "Unavailable" : isOrdering ? "অপেক্ষা করুন..." : "অর্ডার করুন"}
                  </Button>
                </div>
              )}
            </div>

            {/* Find in Store */}
            <div className="pt-1">
              <button
                type="button"
                className="w-full flex items-center justify-center gap-2 rounded bg-muted/30 border border-border py-2.5 text-sm font-medium hover:bg-muted/50 cursor-pointer transition-colors"
                onClick={() => toast("Find in Store feature coming soon!")}
              >
                Find in Store <Store className="size-4" />
              </button>
            </div>

            {/* Social Share */}
            <div className="flex items-center gap-2 pt-2 justify-center">
              <a
                href={shareUrl ? `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}` : "#"}
                target="_blank"
                rel="noopener noreferrer"
                className="flex size-8 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity hover:opacity-90"
              >
                <svg className="size-4" fill="currentColor" viewBox="0 0 24 24"><path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z" /></svg>
              </a>
              <a
                href={shareUrl ? `https://twitter.com/intent/tweet?text=${encodeURIComponent(product.title || "")}&url=${encodeURIComponent(shareUrl)}` : "#"}
                target="_blank"
                rel="noopener noreferrer"
                className="flex size-8 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity hover:opacity-90"
              >
                <svg className="size-4" fill="currentColor" viewBox="0 0 24 24"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg>
              </a>
              <a
                href={`https://instagram.com`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex size-8 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity hover:opacity-90"
              >
                <svg className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="5" ry="5"></rect><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"></path><line x1="17.5" y1="6.5" x2="17.51" y2="6.5"></line></svg>
              </a>
            </div>
          </div>

          {/* Right - Extra Info lg:w-[30%] */}
          <div className="flex flex-col gap-4 lg:w-[30%]">
            {/* Dynamic Size Measurement Block */}
            {renderSizeMeasurementTable()}

            {/* Policies */}
            <div className="rounded border-2 border-dashed border-foreground p-4 text-xs font-medium text-foreground">
              <ul className="space-y-3">
                <li className="flex items-start gap-2">
                  <svg className="mt-0.5 size-3 shrink-0 text-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" /></svg>
                  <span>পণ্য হাতে পেয়ে মূল্য পরিশোধ করুন</span>
                </li>
                <li className="flex items-start gap-2">
                  <svg className="mt-0.5 size-3 shrink-0 text-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" /></svg>
                  <span>৭ দিনের রিটার্ন পলিসি</span>
                </li>
                <li className="flex items-start gap-2">
                  <svg className="mt-0.5 size-3 shrink-0 text-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" /></svg>
                  <span>দ্রুত সময়ের মধ্যে সারা বাংলাদেশে "হোম ডেলিভারি"</span>
                </li>
                <li className="flex items-start gap-2">
                  <svg className="mt-0.5 size-3 shrink-0 text-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" /></svg>
                  <span>24/7 কাস্টমার সাপোর্ট: <a href="/orders" className="text-foreground hover:underline">Order Tracking</a></span>
                </li>
              </ul>
            </div>
          </div>
        </div>

        {/* Features */}
        <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="flex items-center gap-3 rounded-lg border border-border p-4">
            <Truck className="size-6 text-foreground" />
            <div>
              <p className="text-sm font-medium text-foreground">
                Fast Shipping
              </p>
              <p className="text-xs text-muted-foreground">
                {product.shippingInformation && !/free/i.test(product.shippingInformation)
                  ? product.shippingInformation
                  : "Standard delivery: ৳60 Inside Dhaka / ৳120 Outside Dhaka"}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 rounded-lg border border-border p-4">
            <Shield className="size-6 text-foreground" />
            <div>
              <p className="text-sm font-medium text-foreground">
                Always Authentic Product
              </p>
              <p className="text-xs text-muted-foreground">
                100% authentic products
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 rounded-lg border border-border p-4">
            <RotateCcw className="size-6 text-foreground" />
            <div>
              <p className="text-sm font-medium text-foreground">
                7 Day Returns
              </p>
              <p className="text-xs text-muted-foreground">
                {product.returnPolicy || "Return within 7 days"}
              </p>
            </div>
          </div>
        </div>

        {/* Description Section */}
        <div className="mt-10 border-t border-border pt-6">
          <h3 className="text-base font-semibold text-foreground mb-4">Description</h3>
          <div className="prose prose-sm max-w-none text-muted-foreground">
            <p className="whitespace-pre-line">{product.description}</p>
          </div>
        </div>

        {/* Related Products Section */}
        <RelatedProducts currentProduct={product} initialData={initialRelatedProducts} />
      </div>

      {/* Size Guide Modal */}
      {showSizeModal && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs animate-in fade-in duration-200"
          onClick={() => setShowSizeModal(false)}
        >
          <div 
            className="relative w-full max-w-lg rounded-xl border border-border bg-card p-5 sm:p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2 text-base font-bold text-foreground">
                <Ruler className="size-5 text-primary" />
                Size Measurement Guide (পরিমাপ নির্দেশিকা)
              </div>
              <button
                type="button"
                onClick={() => setShowSizeModal(false)}
                className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
              >
                <X className="size-5" />
              </button>
            </div>
            <div className="mt-4 max-h-[75vh] overflow-y-auto">
              {renderSizeMeasurementTable()}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
