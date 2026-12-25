import { Suspense } from "react";
import { unstable_noStore as noStore } from "next/cache";
import Products from "@/views/Products/Products";
import { getApiUrl } from "@/utils/getApiUrl";

export const metadata = {
  title: "All Products",
};

export const revalidate = 60;

async function fetchProductsData() {
  const baseUrl = getApiUrl();

  try {
    const [categoriesRes, productsRes] = await Promise.all([
      fetch(`${baseUrl}/categories`, { next: { revalidate: 300 }, signal: AbortSignal.timeout(2500) }),
      fetch(`${baseUrl}/products?page=1&limit=12&sort=newest`, { next: { revalidate: 60 }, signal: AbortSignal.timeout(2500) }),
    ]);

    if (!categoriesRes.ok || !productsRes.ok) {
      noStore();
    }

    return {
      categoriesData: categoriesRes.ok ? await categoriesRes.json() : [],
      productsData: productsRes.ok ? await productsRes.json() : { products: [], totalPages: 1, totalProducts: 0 },
    };
  } catch (err) {
    noStore();
    console.error("Failed to fetch products page data:", err.message);
    return {
      categoriesData: [],
      productsData: { products: [], totalPages: 1, totalProducts: 0 },
    };
  }
}

export default async function Page() {
  const initialData = await fetchProductsData();

  return (
    <Suspense fallback={<div className="p-8 text-center">Loading Products...</div>}>
      <Products initialCategories={initialData.categoriesData} initialProducts={initialData.productsData} />
    </Suspense>
  );
}
