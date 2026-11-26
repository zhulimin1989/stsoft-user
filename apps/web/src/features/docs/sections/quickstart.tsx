import { Link } from "react-router-dom";
import { CodeTabs } from "../components/code-tabs";
import { apiBaseUrl } from "./api-base-url";

function quickstartSamples(baseUrl: string) {
  return [
    {
      lang: "curl",
      label: "cURL",
      code: `curl ${baseUrl}/chat/completions \\
  -H "Authorization: Bearer $RDC_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "claude-sonnet-4-6",
    "messages": [{"role": "user", "content": "你好"}]
  }'`,
    },
    {
      lang: "python",
      label: "Python",
      code: `from openai import OpenAI

client = OpenAI(
    api_key="$RDC_API_KEY",
    base_url="${baseUrl}",
)

resp = client.chat.completions.create(
    model="claude-sonnet-4-6",
    messages=[{"role": "user", "content": "你好"}],
)
print(resp.choices[0].message.content)`,
    },
    {
      lang: "node",
      label: "Node.js",
      code: `import OpenAI from "openai";

const client = new OpenAI({
  apiKey: process.env.RDC_API_KEY,
  baseURL: "${baseUrl}",
});

const r = await client.chat.completions.create({
  model: "claude-sonnet-4-6",
  messages: [{ role: "user", content: "你好" }],
});
console.log(r.choices[0].message.content);`,
    },
  ];
}

export function QuickstartSection() {
  const samples = quickstartSamples(apiBaseUrl());
  return (
    <section id="quickstart" className="scroll-mt-20">
      <h2 className="text-base font-semibold text-[#2A2F3A]">Quickstart</h2>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        4 步发出第一个 API 调用。
      </p>

      <ol className="mt-4 space-y-4">
        <li>
          <h3 className="text-sm font-semibold text-foreground">
            <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs text-primary-foreground">
              1
            </span>
            创建 API Key
          </h3>
          <p className="mt-1.5 text-sm text-muted-foreground">
            前往{" "}
            <Link to="/api-keys" className="text-primary hover:underline">
              API Keys
            </Link>{" "}
            页面创建一个 Key。Key 仅在创建时完整显示一次，请妥善保存。
          </p>
        </li>

        <li>
          <h3 className="text-sm font-semibold text-foreground">
            <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs text-primary-foreground">
              2
            </span>
            购买额度
          </h3>
          <p className="mt-1.5 text-sm text-muted-foreground">
            前往{" "}
            <Link to="/credits" className="text-primary hover:underline">
              额度
            </Link>{" "}
            页面购买 API 使用额度。购买额度 1 年有效，每次调用会按 token 实时扣费。
          </p>
        </li>

        <li>
          <h3 className="text-sm font-semibold text-foreground">
            <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs text-primary-foreground">
              3
            </span>
            发起调用
          </h3>
          <p className="mt-1.5 text-sm text-muted-foreground">
            兼容 OpenAI 协议，把 <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[12px]">base_url</code> 指向睿动即可。
          </p>
          <CodeTabs samples={samples} />
        </li>

        <li>
          <h3 className="text-sm font-semibold text-foreground">
            <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs text-primary-foreground">
              4
            </span>
            查看调用记录
          </h3>
          <p className="mt-1.5 text-sm text-muted-foreground">
            前往{" "}
            <Link to="/activity" className="text-primary hover:underline">
              活动
            </Link>{" "}
            页面查看每次调用的 token、花费、模型分布。
          </p>
        </li>
      </ol>
    </section>
  );
}
