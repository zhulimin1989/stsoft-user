import { CodeTabs } from "../components/code-tabs";
import { apiBaseUrl } from "./api-base-url";

function chatSamples(baseUrl: string) {
  return [
    {
      lang: "curl",
      label: "cURL",
      code: `curl ${baseUrl}/chat/completions \\
  -H "Authorization: Bearer $RDC_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "claude-sonnet-4-6",
    "messages": [
      {"role": "system", "content": "你是一个有帮助的助手"},
      {"role": "user", "content": "用一句话介绍 Rust"}
    ],
    "temperature": 0.7,
    "max_tokens": 200
  }'`,
    },
    {
      lang: "python",
      label: "Python",
      code: `from openai import OpenAI
client = OpenAI(api_key="$RDC_API_KEY", base_url="${baseUrl}")

resp = client.chat.completions.create(
    model="claude-sonnet-4-6",
    messages=[
        {"role": "system", "content": "你是一个有帮助的助手"},
        {"role": "user", "content": "用一句话介绍 Rust"},
    ],
    temperature=0.7,
    max_tokens=200,
)
print(resp.choices[0].message.content)`,
    },
  ];
}

function streamSamples(baseUrl: string) {
  return [
    {
      lang: "curl",
      label: "cURL",
      code: `curl ${baseUrl}/chat/completions \\
  -H "Authorization: Bearer $RDC_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "claude-sonnet-4-6",
    "messages": [{"role": "user", "content": "你好"}],
    "stream": true
  }'`,
    },
    {
      lang: "python",
      label: "Python",
      code: `stream = client.chat.completions.create(
    model="claude-sonnet-4-6",
    messages=[{"role": "user", "content": "你好"}],
    stream=True,
)
for chunk in stream:
    delta = chunk.choices[0].delta.content
    if delta:
        print(delta, end="", flush=True)`,
    },
  ];
}

const RESPONSE_JSON = `{
  "id": "chatcmpl-...",
  "object": "chat.completion",
  "created": 1730000000,
  "model": "claude-sonnet-4-6",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "Rust 是一门系统编程语言，注重内存安全和高性能..."
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 35,
    "completion_tokens": 28,
    "total_tokens": 63
  }
}`;

export function ChatCompletionsSection() {
  const baseUrl = apiBaseUrl();
  const samples = chatSamples(baseUrl);
  const streamingSamples = streamSamples(baseUrl);

  return (
    <section id="chat-completions" className="scroll-mt-20">
      <h2 className="text-base font-semibold text-[#2A2F3A]">对话补全 (Chat Completions)</h2>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        端点：<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[12px]">POST /api/v1/chat/completions</code>
      </p>

      <h3 className="mt-5 text-sm font-semibold text-foreground">基础调用</h3>
      <CodeTabs samples={samples} />

      <h3 className="mt-5 text-sm font-semibold text-foreground">请求参数</h3>
      <div className="mt-2 overflow-hidden rounded-lg border border-[#E7E1D7] bg-white/55">
        <table className="w-full text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
            <tr>
              <th className="p-3 text-left font-medium">参数</th>
              <th className="p-3 text-left font-medium">类型</th>
              <th className="p-3 text-left font-medium">必填</th>
              <th className="p-3 text-left font-medium">说明</th>
            </tr>
          </thead>
          <tbody className="text-xs">
            <ParamRow name="model" type="string" required note="模型 ID，见模型列表" />
            <ParamRow name="messages" type="array" required note="消息数组，role 取 system/user/assistant" />
            <ParamRow name="temperature" type="number" note="0-2，默认 1。越大越发散" />
            <ParamRow name="max_tokens" type="integer" note="最大输出 token 数" />
            <ParamRow name="top_p" type="number" note="0-1，与 temperature 二选一" />
            <ParamRow name="stream" type="boolean" note="true 走 SSE 流式" />
            <ParamRow name="stop" type="string|string[]" note="停止序列" />
            <ParamRow name="tools" type="array" note="函数调用 (function calling)，支持的模型才生效" />
            <ParamRow name="response_format" type="object" note='{"type":"json_object"} 强制 JSON 输出' />
          </tbody>
        </table>
      </div>

      <h3 className="mt-5 text-sm font-semibold text-foreground">响应示例</h3>
      <pre className="mt-2 overflow-auto rounded-lg border border-[#E7E1D7] bg-muted/30 p-4 font-mono text-[12px] text-foreground">
        {RESPONSE_JSON}
      </pre>

      <h3 className="mt-5 text-sm font-semibold text-foreground">流式响应</h3>
      <p className="mt-2 text-sm text-foreground/80">
        设置 <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[12px]">stream: true</code> 使用 Server-Sent Events 流式返回，每个 chunk 是 JSON，以 <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[12px]">data: [DONE]</code> 结束。
      </p>
      <CodeTabs samples={streamingSamples} />
    </section>
  );
}

function ParamRow({
  name,
  type,
  required,
  note,
}: {
  name: string;
  type: string;
  required?: boolean;
  note: string;
}) {
  return (
    <tr className="border-b border-border last:border-0">
      <td className="p-3 font-mono text-foreground">{name}</td>
      <td className="p-3 font-mono text-muted-foreground">{type}</td>
      <td className="p-3">
        {required ? (
          <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-[10px] text-destructive">必填</span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      <td className="p-3 text-foreground/80">{note}</td>
    </tr>
  );
}
