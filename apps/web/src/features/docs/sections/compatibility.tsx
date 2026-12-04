import { apiBaseUrl } from "./api-base-url";

export function CompatibilitySection() {
  const baseUrl = apiBaseUrl();

  return (
    <section id="compatibility" className="scroll-mt-20">
      <h2 className="text-base font-semibold text-[#2A2F3A]">兼容协议</h2>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        石棠兼容 OpenAI ChatCompletion 协议。任何支持 OpenAI 的客户端，只需改两行配置即可接入。
      </p>

      <div className="mt-3 overflow-hidden rounded-lg border border-[#E7E1D7] bg-white/55">
        <table className="w-full text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
            <tr>
              <th className="p-3 text-left font-medium">配置项</th>
              <th className="p-3 text-left font-medium">原 OpenAI 值</th>
              <th className="p-3 text-left font-medium">改为</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-border">
              <td className="p-3 font-mono text-xs text-foreground">base_url</td>
              <td className="p-3 font-mono text-xs text-muted-foreground">https://api.openai.com/v1</td>
              <td className="p-3 font-mono text-xs text-foreground">{baseUrl}</td>
            </tr>
            <tr className="border-b border-border">
              <td className="p-3 font-mono text-xs text-foreground">api_key</td>
              <td className="p-3 font-mono text-xs text-muted-foreground">sk-...（OpenAI Key）</td>
              <td className="p-3 font-mono text-xs text-foreground">rk-...（石棠 Key）</td>
            </tr>
            <tr>
              <td className="p-3 font-mono text-xs text-foreground">model</td>
              <td className="p-3 font-mono text-xs text-muted-foreground">gpt-4 / gpt-3.5-turbo</td>
              <td className="p-3 font-mono text-xs text-foreground">claude-sonnet-4-6 / kimi-k2.6 / glm-4.6 / ...</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="mt-3 rounded-lg border border-[#E7E1D7] bg-white/45 p-3.5 text-sm text-foreground/80">
        <p className="font-medium text-foreground">支持的客户端 SDK</p>
        <p className="mt-1.5 text-xs text-muted-foreground">
          OpenAI 官方 SDK (Python / Node / Go / .NET) · LangChain · LlamaIndex · Vercel AI SDK · Cline · Cursor · Continue · Aider · 任何兼容 OpenAI 协议的应用
        </p>
      </div>
    </section>
  );
}
