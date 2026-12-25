"use client";

import { Suspense } from "react";
import Navbar from "@/views/sharedPages/Navbar";
import Footer from "@/views/sharedPages/Footer";
import FloatingButtons from "@/components/ui/FloatingButtons";
import StickyCardDrawer from "@/components/shared/StickyCardDrawer";
import BottomNavbar from "@/components/shared/BottomNavbar";

export default function MainLayout({ children, initialCategories }) {
  return (
    <>
      <div className="flex min-h-screen flex-col bg-background">
        <Suspense fallback={<div className="h-16 sm:h-20 bg-background" />}>
          <Navbar initialCategories={initialCategories} />
        </Suspense>

        <main className="flex-1 pb-28 lg:pb-0">
          {children}
        </main>

        <Footer />
      </div>

      <FloatingButtons />
      <StickyCardDrawer />
      <BottomNavbar />
    </>
  );
}
