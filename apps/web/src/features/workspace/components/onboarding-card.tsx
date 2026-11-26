import { useState } from "react";
import { Link } from "react-router-dom";
import { Check, Copy } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatCurrencyCents } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Props {
  hasKey: boolean;
  balanceCents: number;
}

type StepState = "pending" | "active" | "done";

function apiBaseUrl() {
  if (typeof window === "undefined") return "/api/v1";
  return `${window.location.origin}/api/v1`;
}

function samples(baseUrl: string) {
  return {
    curl: `curl ${baseUrl}/chat/completions \\
  -H "Authorization: Bearer $RDC_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"claude-sonnet-4-6","messages":[{"role":"user","content":"你好"}]}'`,
    python: `from openai import OpenAI
client = OpenAI(api_key="$RDC_API_KEY", base_url="${baseUrl}")
resp = client.chat.completions.create(
    model="claude-sonnet-4-6",
    messages=[{"role": "user", "content": "你好"}],
)
print(resp.choices[0].message.content)`,
    node: `import OpenAI from "openai";
const client = new OpenAI({ apiKey: process.env.RDC_API_KEY, baseURL: "${baseUrl}" });
const r = await client.chat.completions.create({
  model: "claude-sonnet-4-6",
  messages: [{ role: "user", content: "你好" }],
});
console.log(r.choices[0].message.content);`,
  };
}

const COPIED_KEY = "workspace:onboarding:copied";

export function OnboardingCard({ hasKey, balanceCents }: Props) {
  const [copied, setCopied] = useState(() => localStorage.getItem(COPIED_KEY) === "true");
  const [tab, setTab] = useState<"curl" | "python" | "node">("curl");
  const sampleCode = samples(apiBaseUrl());
  const trialAmountLabel = formatCurrencyCents(1000);

  const step1: StepState = hasKey ? "done" : "active";
  const step2: StepState = !hasKey ? "pending" : balanceCents > 0 ? "done" : "active";
  const step3: StepState =
    !hasKey || balanceCents === 0 ? "pending" : copied ? "done" : "active";

  function handleCopy() {
    navigator.clipboard.writeText(sampleCode[tab]).catch(() => {});
    localStorage.setItem(COPIED_KEY, "true");
    setCopied(true);
  }

  return (
    <section className="rounded-lg border border-border bg-card p-6">
      <h2 className="text-lg font-semibold text-foreground">3 步开始使用</h2>
      <p className="mt-1 text-sm text-muted-foreground">几分钟即可发出第一次 API 调用</p>

      <ol className="mt-6 space-y-3">
        <Step
          n={1}
          state={step1}
          title="创建 API Key"
          cta={
            <Link
              to="/api-keys?action=create"
              className="text-xs text-primary underline-offset-2 hover:underline"
            >
              前往创建 →
            </Link>
          }
        />
        <Step
          n={2}
          state={step2}
          title={`购买 ${trialAmountLabel} 额度试用`}
          cta={
            <Link
              to="/credits?amount=10"
              className="text-xs text-primary underline-offset-2 hover:underline"
            >
              前往购买 →
            </Link>
          }
        />
        <Step n={3} state={step3} title="复制示例代码调用">
          <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
            <TabsList>
              <TabsTrigger value="curl">cURL</TabsTrigger>
              <TabsTrigger value="python">Python</TabsTrigger>
              <TabsTrigger value="node">Node.js</TabsTrigger>
            </TabsList>
            {(Object.keys(sampleCode) as Array<keyof typeof sampleCode>).map((k) => (
              <TabsContent key={k} value={k}>
                <div className="relative">
                  <pre className="mt-2 overflow-auto rounded-md border border-border bg-muted p-3 font-mono text-[11px] text-foreground">
                    {sampleCode[k]}
                  </pre>
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="absolute right-2 top-3 inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[10px] text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} 复制
                  </button>
                </div>
              </TabsContent>
            ))}
          </Tabs>
        </Step>
      </ol>
    </section>
  );
}

function Step({
  n,
  state,
  title,
  cta,
  children,
}: {
  n: number;
  state: StepState;
  title: string;
  cta?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <li data-testid={`step-${n}`} data-state={state} className="flex gap-3">
      <span
        className={cn(
          "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
          state === "done" && "bg-chart-3 text-primary-foreground",
          state === "active" && "bg-primary text-primary-foreground",
          state === "pending" && "bg-muted text-muted-foreground",
        )}
      >
        {state === "done" ? <Check className="h-3.5 w-3.5" /> : n}
      </span>
      <div className="flex-1">
        <div className="flex items-center justify-between">
          <p
            className={cn(
              "text-sm font-medium",
              state === "pending" ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {title}
          </p>
          {state === "active" && cta}
        </div>
        {state === "active" && children}
      </div>
    </li>
  );
}
