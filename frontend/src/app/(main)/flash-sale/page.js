import { unstable_noStore as noStore } from "next/cache";
import FlashSale from "@/components/sections/FlashSale";
import { getApiUrl } from "@/utils/getApiUrl";

export const metadata = {
  title: "Flash Sale",
};

export const revalidate = 60;

async function fetchFlashSale() {
  try {
    const baseUrl = getApiUrl();
    const res = await fetch(`${baseUrl}/products/flash-sale`, {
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
    console.error("Failed to fetch flash-sale products:", err.message);
    return { products: [] };
  }
}

export default async function Page() {
  const initialData = await fetchFlashSale();

  return (
    <div className="min-h-screen bg-background pt-8 pb-16">
      <FlashSale initialData={initialData} />
    </div>
  );
}
