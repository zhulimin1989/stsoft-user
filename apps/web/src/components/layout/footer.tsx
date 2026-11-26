import { Link } from "react-router-dom";

const footerLinks = {
  产品: [
    { label: "模型", to: "/models" },
    { label: "定价", to: "/pricing" },
    { label: "Benchmark", to: "/benchmark" },
  ],
  公司: [
    { label: "关于我们", to: "/about" },
    { label: "博客", to: "/blog" },
    { label: "更新日志", to: "/changelog" },
  ],
  资源: [
    { label: "文档", to: "/docs" },
    { label: "API 参考", to: "/docs/api" },
    { label: "隐私政策", to: "/privacy" },
    { label: "服务条款", to: "/terms" },
  ],
};

export function Footer() {
  return (
    <footer className="border-t border-white/[0.06] bg-[oklch(0.07_0_0)]">
      <div className="mx-auto max-w-6xl px-4 py-12">
        <div className="grid grid-cols-2 gap-8 md:grid-cols-4">
          <div>
            <h3 className="text-2xl font-bold tracking-tight text-foreground">睿动</h3>
            <p className="mt-2 text-sm text-muted-foreground">
              One API, All Models.
            </p>
          </div>
          {Object.entries(footerLinks).map(([title, links]) => (
            <div key={title}>
              <h4 className="text-sm font-semibold text-foreground">
                {title}
              </h4>
              <ul className="mt-3 space-y-2">
                {links.map((link) => (
                  <li key={link.to}>
                    <Link
                      to={link.to}
                      className="text-sm text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="mt-12 border-t border-white/[0.06] pt-6 text-center text-sm text-muted-foreground">
          &copy; {new Date().getFullYear()} 睿动. All rights reserved.
        </div>
      </div>
    </footer>
  );
}
