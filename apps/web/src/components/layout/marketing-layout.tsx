import { Outlet } from "react-router-dom";
import { Header } from "@/components/layout/header";
import { Footer } from "@/components/layout/footer";

export function MarketingLayout() {
  return (
    <div className="dark">
      <div className="relative min-h-screen bg-background text-foreground">
        {/* Subtle grid texture */}
        <div className="bg-grid pointer-events-none fixed inset-0 z-0" />
        <div className="relative z-10">
          <Header />
          <main className="flex-1">
            <Outlet />
          </main>
          <Footer />
        </div>
      </div>
    </div>
  );
}
