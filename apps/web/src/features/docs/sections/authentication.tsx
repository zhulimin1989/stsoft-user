import { CodeTabs } from "../components/code-tabs";
import { apiBaseUrl } from "./api-base-url";

function authSamples(baseUrl: string) {
  return [
    {
      lang: "curl",
      label: "cURL",
      code: `curl ${baseUrl}/chat/completions \\
  -H "Authorization: Bearer rk-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" \\
  -H "Content-Type: application/json" \\
  -d '{...}'`,
    },
    {
      lang: "python",
      label: "Python",
      code: `# 推荐：从环境变量读取，避免代码里硬编码
import os
client = OpenAI(
    api_key=os.environ["RDC_API_KEY"],
    base_url="${baseUrl}",
)`,
    },
    {
      lang: "node",
      label: "Node.js",
      code: `// 推荐：从环境变量读取
const client = new OpenAI({
  apiKey: process.env.RDC_API_KEY,
  baseURL: "${baseUrl}",
});`,
    },
  ];
}

export function AuthenticationSection() {
  const samples = authSamples(apiBaseUrl());
  return (
    <section id="authentication" className="scroll-mt-20">
      <h2 className="text-base font-semibold text-[#2A2F3A]">鉴权</h2>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        所有 API 调用通过 HTTP <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[12px]">Authorization: Bearer &lt;API_KEY&gt;</code> 鉴权。
      </p>

      <CodeTabs samples={samples} />

      <h3 className="mt-5 text-sm font-semibold text-foreground">最佳实践</h3>
      <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-foreground/80">
        <li>不要把 Key 提交到 Git。用 <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[12px]">.env</code> 文件 + <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[12px]">.gitignore</code>。</li>
        <li>不同环境 / 不同应用使用不同 Key，方便后续吊销和审计。</li>
        <li>创建 Key 时可限制可调用模型范围，最小授权原则。</li>
        <li>发现 Key 泄漏，立即在 <a href="/api-keys" className="text-primary hover:underline">API Keys</a> 页面禁用并重建。</li>
      </ul>

      <h3 className="mt-5 text-sm font-semibold text-foreground">Key 已泄露怎么办？</h3>
      <p className="mt-2 text-sm text-foreground/80">
        立即前往 <a href="/api-keys" className="text-primary hover:underline">API Keys</a> 页面将该 Key 禁用（Disable），创建新 Key 替换。已发生的扣费不会回滚，但禁用后无法再产生新调用。
      </p>
    </section>
  );
}
