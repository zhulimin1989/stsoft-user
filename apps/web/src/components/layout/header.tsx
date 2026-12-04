import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { platformBrandName } from "@/features/auth/auth-config";

const navItems = [
  { label: "模型", to: "/models" },
  { label: "定价", to: "/pricing" },
  { label: "文档", to: "/docs" },
  { label: "Benchmark", to: "/benchmark" },
];

export function Header() {
  return (
    <header className="sticky top-0 z-50 w-full border-b border-white/[0.06] bg-background/60 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4">
        <Link to="/" className="inline-flex items-center" aria-label={platformBrandName()}>
          <img
            src="/stsoft-logo-full-light.svg"
            alt={platformBrandName()}
            className="h-8 w-auto"
          />
        </Link>

        <nav className="hidden items-center gap-6 md:flex">
          {navItems.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="flex items-center gap-3">
          <Link to="/login">
            <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground">
              登录
            </Button>
          </Link>
          <Link to="/register">
            <Button size="sm" className="bg-white text-black hover:bg-muted">
              开始使用
            </Button>
          </Link>
        </div>
      </div>
    </header>
  );
}
