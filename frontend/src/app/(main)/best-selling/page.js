import { unstable_noStore as noStore } from "next/cache";
import BestSellingProducts from "@/components/sections/BestSellingProducts";
import { getApiUrl } from "@/utils/getApiUrl";

export const metadata = {
  title: "Best Selling Products",
};

export const revalidate = 60;

async function fetchBestSelling() {
  try {
    const baseUrl = getApiUrl();
    const res = await fetch(`${baseUrl}/products/best-sellers`, {
      next: { revalidate: 60 },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) {
      noStore();
      return { products: [] };
    }
    return await res.json();
  } catch (err) {
    noStore();
    console.error("Failed to fetch best-selling products:", err.message);
    return { products: [] };
  }
}

export default async function Page() {
  const initialData = await fetchBestSelling();

  return (
    <div className="min-h-screen bg-background pt-8 pb-16">
      <BestSellingProducts initialData={initialData} />
    </div>
  );
}
