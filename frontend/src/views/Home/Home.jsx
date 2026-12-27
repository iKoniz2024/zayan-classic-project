"use client";

import dynamic from "next/dynamic";
import Hero from "@/components/sections/Hero";
import NewArrivals from "@/components/sections/NewArrivals";
import Categories from "@/components/sections/Categories";

const BestSellingProducts = dynamic(() => import("@/components/sections/BestSellingProducts"));
const FlashSale = dynamic(() => import("@/components/sections/FlashSale"));
const WhyChooseUs = dynamic(() => import("@/components/sections/WhyChooseUs"));
const FAQ = dynamic(() => import("@/components/sections/FAQ"));

export default function Home({ initialData }) {
  const hasHeroBanner =
    Array.isArray(initialData?.bannersData) &&
    initialData.bannersData.some((b) => b.isActive && (b.image || b.images?.length > 0));

  return (
    <div className="h-full">
      <Hero initialData={initialData?.bannersData} />
      <NewArrivals initialData={initialData?.newArrivalsData} hasHeroBanner={hasHeroBanner} />
      <Categories initialData={initialData?.categoriesData} />
      <BestSellingProducts initialData={initialData?.bestSellingData} />
      <FlashSale initialData={initialData?.flashSaleData} />
      <WhyChooseUs />
      <FAQ />
    </div>
  );
}
