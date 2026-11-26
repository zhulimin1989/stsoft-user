const ERROR_RESPONSE = `{
  "code": "AUTH_UNAUTHORIZED",
  "message": "未登录或凭证已过期",
  "data": null
}`;

interface ErrorRow {
  code: string;
  name: string;
  reason: string;
  fix: string;
  billed: boolean;
}

const ERROR_CODES: ErrorRow[] = [
  {
    code: "400",
    name: "Bad Request",
    reason: "请求参数缺失或格式错误",
    fix: "对照参数表检查 model / messages 等必填项",
    billed: false,
  },
  {
    code: "401",
    name: "Unauthorized",
    reason: "API Key 无效、被禁用或拼写错误",
    fix: "确认 Authorization: Bearer 头格式，前往 API Keys 页核对 Key 状态",
    billed: false,
  },
  {
    code: "402",
    name: "Insufficient Credits",
    reason: "账户额度不足以支付本次调用",
    fix: "前往额度页补充 API 使用额度；可在 API Key 创建时设置月度上限避免意外超支",
    billed: false,
  },
  {
    code: "403",
    name: "Forbidden",
    reason: "Key 没有访问该模型的权限（创建时限制了模型范围）",
    fix: "在 API Keys 页面修改 Key 的 allowedModels，或换一个不限模型的 Key",
    billed: false,
  },
  {
    code: "404",
    name: "Not Found",
    reason: "model 字段对应的模型不存在",
    fix: "前往模型页查看可用模型 ID 列表",
    billed: false,
  },
  {
    code: "429",
    name: "Too Many Requests",
    reason: "触发 RPM/TPM 限流",
    fix: "降低并发或退避重试 (exponential backoff)；联系客服上调限额",
    billed: false,
  },
  {
    code: "500",
    name: "Internal Server Error",
    reason: "服务端异常",
    fix: "稍后重试；持续报错请联系客服并附 request_id",
    billed: false,
  },
  {
    code: "502/503",
    name: "Upstream Error",
    reason: "上游模型供应商不可用",
    fix: "稍后重试或换其他模型；睿动会自动尝试备用渠道",
    billed: false,
  },
];

export function ErrorsSection() {
  return (
    <section id="errors" className="scroll-mt-20">
      <h2 className="text-base font-semibold text-[#2A2F3A]">错误处理</h2>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        所有 API 错误响应使用统一格式。失败的调用不计费。
      </p>

      <h3 className="mt-5 text-sm font-semibold text-foreground">错误响应格式</h3>
      <pre className="mt-2 overflow-auto rounded-lg border border-[#E7E1D7] bg-muted/30 p-4 font-mono text-[12px] text-foreground">
        {ERROR_RESPONSE}
      </pre>

      <h3 className="mt-5 text-sm font-semibold text-foreground">HTTP 状态码</h3>
      <div className="mt-2 overflow-hidden rounded-lg border border-[#E7E1D7] bg-white/55">
        <table className="w-full text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
            <tr>
              <th className="p-3 text-left font-medium">HTTP</th>
              <th className="p-3 text-left font-medium">名称</th>
              <th className="p-3 text-left font-medium">原因</th>
              <th className="p-3 text-left font-medium">解决</th>
              <th className="p-3 text-left font-medium">计费</th>
            </tr>
          </thead>
          <tbody className="text-xs">
            {ERROR_CODES.map((e) => (
              <tr key={e.code} className="border-b border-border last:border-0 align-top">
                <td className="p-3 font-mono font-semibold text-foreground">{e.code}</td>
                <td className="p-3 font-mono text-muted-foreground">{e.name}</td>
                <td className="p-3 text-foreground/80">{e.reason}</td>
                <td className="p-3 text-foreground/80">{e.fix}</td>
                <td className="p-3">
                  {e.billed ? (
                    <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-[10px] text-destructive">
                      计费
                    </span>
                  ) : (
                    <span className="rounded bg-chart-3/15 px-1.5 py-0.5 text-[10px] text-chart-3">
                      不计费
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="mt-5 text-sm font-semibold text-foreground">流式响应中的错误</h3>
      <p className="mt-2 text-sm text-foreground/80">
        当 <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[12px]">stream: true</code>{" "}
        且 HTTP 已开始返回 200 后又遇到上游错误（如超时），错误会以 SSE 事件形式发送，<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[12px]">finish_reason</code>{" "}
        会变为 <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[12px]">error</code>。客户端应该同时处理 HTTP 错误和流内错误。
      </p>

      <h3 className="mt-5 text-sm font-semibold text-foreground">重试策略</h3>
      <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-foreground/80">
        <li><strong>不要重试</strong>：401 / 402 / 403 / 404 / 400 — 不会因重试解决</li>
        <li><strong>可重试</strong>：429 / 502 / 503 / 500 — 用指数退避（1s / 2s / 4s），最多 3 次</li>
        <li><strong>必须幂等</strong>：业务侧若怕重复扣费，自行加请求去重 ID</li>
      </ul>
    </section>
  );
}
