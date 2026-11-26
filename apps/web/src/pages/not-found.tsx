import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";

export function NotFoundPage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-4 text-center">
      <h1 className="text-6xl font-bold text-neutral-900">404</h1>
      <p className="mt-4 text-lg text-neutral-500">页面未找到</p>
      <p className="mt-2 text-sm text-neutral-400">
        你访问的页面不存在或已被移除。
      </p>
      <Link to="/" className="mt-8">
        <Button>返回首页</Button>
      </Link>
    </div>
  );
}
