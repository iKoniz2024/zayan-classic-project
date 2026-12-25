"use client";

import Categories from "@/components/sections/Categories";
import BestSellingProducts from "@/components/sections/BestSellingProducts";
import FlashSale from "@/components/sections/FlashSale";
import Hero from "@/components/sections/Hero";
import NewArrivals from "@/components/sections/NewArrivals";
import WhyChooseUs from "@/components/sections/WhyChooseUs";
import FAQ from "@/components/sections/FAQ";

export default function Home({ initialData }) {
  return (
    <div className="h-full">
      <Hero initialData={initialData?.bannersData} />
      <NewArrivals initialData={initialData?.newArrivalsData} />
      <Categories initialData={initialData?.categoriesData} />
      <BestSellingProducts initialData={initialData?.bestSellingData} />
      <FlashSale initialData={initialData?.flashSaleData} />
      <WhyChooseUs />
      <FAQ />
    </div>
  );
}
