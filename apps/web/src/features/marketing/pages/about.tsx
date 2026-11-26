import { Mail, MapPin } from "lucide-react";

const team = [
  { name: "张明", role: "CEO / Co-founder" },
  { name: "李晓峰", role: "CTO / Co-founder" },
  { name: "王海燕", role: "VP of Engineering" },
  { name: "陈思远", role: "Head of Product" },
];

export function AboutPage() {
  return (
    <>
      {/* Mission */}
      <section className="px-4 py-24 text-center lg:py-32">
        <h1 className="text-gradient text-4xl font-bold tracking-tight md:text-5xl">
          关于睿动
        </h1>
        <p className="mx-auto mt-6 max-w-2xl text-lg leading-relaxed text-muted-foreground">
          我们的使命是让每一个开发者和企业都能轻松、可靠、低成本地使用最前沿的
          AI 大模型。通过构建高性能统一 API
          网关，消除多模型接入的工程复杂度，让团队专注于产品创新而非基础设施。
        </p>
      </section>

      {/* Values */}
      <section className="border-y border-white/[0.06] px-4 py-24">
        <div className="mx-auto max-w-4xl">
          <h2 className="text-gradient text-center text-2xl font-bold md:text-3xl">
            我们的价值观
          </h2>
          <div className="mt-10 grid gap-8 md:grid-cols-3">
            <div className="text-center">
              <h3 className="text-lg font-semibold text-foreground">透明</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                透明定价、透明用量、透明质量。不搞隐藏费用，不做黑箱操作。
              </p>
            </div>
            <div className="text-center">
              <h3 className="text-lg font-semibold text-foreground">可靠</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                多供应商容灾、自动故障切换。用户的每一次 API 调用都应该成功。
              </p>
            </div>
            <div className="text-center">
              <h3 className="text-lg font-semibold text-foreground">极致</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                用 Go 构建的高性能网关，追求极致低延迟。对每一毫秒都不妥协。
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Team */}
      <section className="px-4 py-24">
        <div className="mx-auto max-w-4xl">
          <h2 className="text-gradient text-center text-2xl font-bold md:text-3xl">
            核心团队
          </h2>
          <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {team.map((member) => (
              <div
                key={member.name}
                className="card-glow flex flex-col items-center rounded-xl bg-card p-6"
              >
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-white/10 text-xl font-bold text-muted-foreground">
                  {member.name[0]}
                </div>
                <h3 className="mt-4 font-semibold text-foreground">{member.name}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{member.role}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Contact */}
      <section className="border-t border-white/[0.06] px-4 py-24">
        <div className="mx-auto max-w-2xl text-center">
          <h2 className="text-gradient text-2xl font-bold md:text-3xl">联系我们</h2>
          <p className="mt-4 text-sm text-muted-foreground">
            有任何问题或合作意向，欢迎随时联系。
          </p>
          <div className="mt-8 inline-flex flex-col items-start gap-4 text-sm">
            <div className="flex items-center gap-3 text-neutral-300">
              <Mail className="h-4 w-4 text-muted-foreground" />
              <span>contact@ruidong.ai</span>
            </div>
            <div className="flex items-center gap-3 text-neutral-300">
              <MapPin className="h-4 w-4 text-muted-foreground" />
              <span>中国 · 北京</span>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
