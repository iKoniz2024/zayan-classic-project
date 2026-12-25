import MainLayout from "@/layouts/MainLayout";
import { getApiUrl } from "@/utils/getApiUrl";

async function fetchSharedCategories() {
  try {
    const baseUrl = getApiUrl();
    const res = await fetch(`${baseUrl}/categories`, {
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(1500),
    });
    if (res.ok) return await res.json();
  } catch {
    // Fallback gracefully if backend is cold/slow
  }
  return undefined;
}

export default async function Layout({ children }) {
  const initialCategories = await fetchSharedCategories();

  return (
    <MainLayout initialCategories={initialCategories}>
      {children}
    </MainLayout>
  );
}
