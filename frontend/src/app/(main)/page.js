import { unstable_noStore as noStore } from "next/cache";
import Home from "@/views/Home/Home";
import { getApiUrl } from "@/utils/getApiUrl";

export const metadata = {
  title: "Home",
};

export const revalidate = 300;

async function fetchWithTimeout(url, revalidateSec, timeoutMs = 6000) {
  try {
    const res = await fetch(url, {
      next: { revalidate: revalidateSec },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) return await res.json();
  } catch (err) {
    // Non-blocking fallback
  }
  noStore();
  return null;
}

async function fetchHomeData() {
  const baseUrl = getApiUrl();

  const [
    categoriesData,
    newArrivalsData,
    bestSellingData,
    flashSaleData,
    bannersData,
  ] = await Promise.all([
    fetchWithTimeout(`${baseUrl}/categories`, 300),
    fetchWithTimeout(`${baseUrl}/products/new-arrivals`, 300),
    fetchWithTimeout(`${baseUrl}/products/best-sellers`, 300),
    fetchWithTimeout(`${baseUrl}/products/flash-sale`, 300),
    fetchWithTimeout(`${baseUrl}/banners`, 300),
  ]);

  return {
    categoriesData: Array.isArray(categoriesData) ? categoriesData : undefined,
    newArrivalsData: newArrivalsData && Array.isArray(newArrivalsData.products) ? newArrivalsData : undefined,
    bestSellingData: bestSellingData && Array.isArray(bestSellingData.products) ? bestSellingData : undefined,
    flashSaleData: flashSaleData && Array.isArray(flashSaleData.products) ? flashSaleData : undefined,
    bannersData: Array.isArray(bannersData) ? bannersData : undefined,
  };
}

export default async function Page() {
  const initialData = await fetchHomeData();

  return <Home initialData={initialData} />;
}
