# 模型调用与 Provider 路由

Raytone 通过统一 API 暴露实时目录中已启用的模型。调用方指定当前模型名后，平台执行该模型已配置的路由策略；只有存在合格候选上游时，才会执行负载均衡和故障切换。

---

## Provider 路由概述

Raytone 根据运营配置的健康、权重和策略进行路由。候选池因模型而异，也可能在不改变公开模型 ID 的情况下调整。

### 路由的核心价值

- **单一接口接入当前模型** — 用同一个 API Key 和接口访问实时目录中已启用的模型
- **条件式故障切换** — 存在合格备用路由时，可跳过或冷却异常上游
- **统一计费** — 所有 Provider 的调用统一在 Raytone 平台上结算，无需逐家管理账单
- **统一接口标准** — 所有 Provider 的响应格式统一为 OpenAI 兼容格式，无需为每家做适配

### 默认路由策略

1. **先判断资格** — 只考虑该模型和产品允许的路由
2. **健康与配置权重** — 可排除异常或处于冷却状态的凭证
3. **存在备选时切换** — 可重试配置池中的其他合格候选

### 当前版本能力

- ✅ 对请求模型执行托管路由
- ✅ 直接填写当前目录模型名（例如 `glm-5.1`）
- ⏳ 更细粒度的路由控制（Provider 优先级、ZDR、价格上限、性能阈值等）正在开发中

---

## 快速开始

将 `base_url` 指向平台地址，替换为平台颁发的 API Key，即可直接调用。

**Python**

```python
from openai import OpenAI

client = OpenAI(
    api_key="rk-...",
    base_url="https://api.raytone.ai/v1",
)

response = client.chat.completions.create(
    model="glm-5.1",
    messages=[{"role": "user", "content": "你好"}],
)
print(response.choices[0].message.content)
```

**TypeScript / Node.js**

```typescript
import OpenAI from "openai";

const client = new OpenAI({
  apiKey: "rk-...",
  baseURL: "https://api.raytone.ai/v1",
});

const response = await client.chat.completions.create({
  model: "glm-5.1",
  messages: [{ role: "user", content: "你好" }],
});
```

**curl**

```bash
curl https://api.raytone.ai/v1/chat/completions \
  -H "Authorization: Bearer rk-..." \
  -H "Content-Type: application/json" \
  -d '{
    "model": "glm-5.1",
    "messages": [{"role": "user", "content": "你好"}]
  }'
```

---

## 选择模型

从实时目录选择模型，并在请求中填写其精确 `modelName`：

```python
response = client.chat.completions.create(
    model="glm-5.1",   # 请替换为当前目录中的 modelName
    messages=[{"role": "user", "content": "你好"}],
)
```

**完整支持的模型列表请调用 `GET /v1/models` 接口实时获取**。模型名支持 `<model>` 直接使用模型 ID。

> 各模型供应商的服务条款 / 隐私政策汇总见 [Model Terms Page](https://platform.raytone.ai/docs/model-terms)。跨境数据传输合规依据见 [Raytone 隐私政策](https://platform.raytone.ai/docs/privacy-policy)。

---

具体可用的 `<model>` 名通过 `GET /v1/models` 接口查询。

示例：

```python
response = client.chat.completions.create(
    model="kimi-k2.6",  # 目录中的 bare modelName
    messages=[{"role": "user", "content": "你好"}],
)
```

---

## 平台自动处理的事项

以下均由平台在后台完成，调用方无感知。

### 负载均衡

当某个模型存在多个合格路由时，请求可按配置权重和健康状态分配。部分模型可能只有一个合格路由，客户端不能仅凭模型名假设存在冗余。

### 故障切换

当存在合格备用路由时，部分上游故障可触发其他候选：

- **上游 5xx**：当前 Provider 请求失败，自动切换到下一个候选 Provider 重试。
- **上游 429**：该 Provider 的调用凭证进入冷却，从候选池中临时移除，请求自动转发到其他 Provider。
- **4xx（非 429）**：属于请求本身的错误（如参数不合法），不触发切换，直接返回错误。

### 限速重试

当上游 Provider 返回限速响应（429）时，平台不会立即将错误透传给调用方，而是：

1. 将触发限速的凭证标记为冷却状态，暂时从候选池中移除。
2. 若配置了其他合格 Provider 或凭证，则继续尝试。
3. 若没有候选能完成请求，则向调用方返回错误。

客户端仍应对 `429`、`503`、`504` 实现有上限的重试。

### 流式响应

`stream: true` 完全兼容 OpenAI SSE 格式，无需任何适配。平台负责将不同 Provider 的流式协议统一转换为标准 OpenAI 格式后再返回给调用方。

```python
with client.chat.completions.stream(
    model="glm-5.1",
    messages=[{"role": "user", "content": "用 Python 写一个快速排序"}],
) as stream:
    for text in stream.text_stream:
        print(text, end="", flush=True)
```

如需在流结束后获取 Token 用量，可附加 `stream_options`：

```python
response = client.chat.completions.create(
    model="glm-5.1",
    messages=[{"role": "user", "content": "你好"}],
    stream=True,
    stream_options={"include_usage": True},
)
for chunk in response:
    if chunk.usage:
        print(chunk.usage)  # 最后一个 chunk 携带用量数据
```

---

## 限速

平台对每个 API Key 设置了调用配额，超出后返回 `429`。配额可在 Console "流控限制" 页面自助调整。

### 限速维度


| 维度               | 默认值    | 说明                                              | 错误码                    |
| ---------------- | ------ | ----------------------------------------------- | ---------------------- |
| RPM（每分钟请求数）      | **60** | 滑动窗口内发起的请求总次数超限。可在 Console 自定义；清空后不设置密钥级 RPM 限制 | `rpm_exceeded`         |
| TPM(每分钟 Token 数) | 不限     | 滑动窗口内消耗的 Token 总量超限。可在 Console 自定义              | `tpm_exceeded`         |
| 并发数              | 不限     | 同一时刻正在处理的请求数超限。可在 Console 自定义                   | `concurrency_exceeded` |
| SSE（流式连接数）       | 不限     | 同时保持的流式连接数超限。可在 Console 自定义                     | `sse_exceeded`         |


四个维度独立检测，任意一个触发即返回 `429`。

### 错误响应格式

```json
{
  "error": {
    "type": "rate_limit_error",
    "code": "rpm_exceeded",
    "message": "Requests per minute limit exceeded"
  }
}
```

### 处理建议

```python
import time
from openai import RateLimitError

def call_with_retry(client, **kwargs):
    for attempt in range(3):
        try:
            return client.chat.completions.create(**kwargs)
        except RateLimitError as e:
            if attempt == 2:
                raise
            # 指数退避：1s、2s、4s
            time.sleep(2 ** attempt)
```

配额不足时可在 Console "API密钥" 页面自助调整 RPM / TPM / 并发 / SSE 各维度上限，或减少并发请求数。

---

## 超时

### 超时规则


| 场景            | 超时时长 | 触发后的错误码                   |
| ------------- | ---- | ------------------------- |
| 非流式请求（完整响应）   | 60 秒 | `upstream_timeout`        |
| 流式请求首字节（TTFB） | 30 秒 | `upstream_ttfb_timeout`   |
| 流式请求总时长       | 5 分钟 | `upstream_stream_timeout` |


超时统一返回 HTTP `504`。

### 错误响应格式

```json
{
  "error": {
    "type": "upstream_error",
    "code": "upstream_ttfb_timeout",
    "message": "Upstream first token timeout"
  }
}
```

### 处理建议

- **长文本生成**：优先使用流式（`stream: true`），可大幅降低首字节等待压力，总时限宽松（5 分钟）。
- **批量任务**：拆分为多个小请求并发执行，避免单次请求超过 60 秒。
- **客户端超时**：建议将客户端超时设置略大于平台超时，避免客户端先断开导致难以区分是客户端还是服务端超时。

```python
client = OpenAI(
    api_key="rk-...",
    base_url="https://api.raytone.ai/v1",
    timeout=65.0,  # 非流式：略大于平台 60s
)
```

---

## 数据安全

### 传输加密

所有 API 通信强制使用 TLS 1.2 及以上版本加密。不支持明文 HTTP 访问。

### 认证与密钥安全

- API Key（`rk-` 前缀）在平台侧以不可逆方式存储，明文仅在颁发时展示一次，之后无法找回。
- 上游供应商凭证由平台统一加密托管，调用方不接触也无法获取任何上游 API Key。

### 网关日志范围

平台记录每次调用的**元数据**用于计费、监控和审计：


| 记录项               | 说明                 |
| ----------------- | ------------------ |
| 时间戳、请求 ID         | 请求唯一标识和发生时间        |
| 模型名、供应商           | 实际路由到的模型和 Provider |
| Token 用量          | 输入/输出 Token 数，用于计费 |
| 响应延迟、状态码          | 性能和可用性监控           |
| 客户端 IP、User-Agent | 安全审计               |


**请求体（prompt）和响应内容不被网关持久化存储**。数据在内存中经网关转发后即丢弃。上游供应商是否留存内容，取决于各供应商自身的数据策略。

调用元数据日志（时间戳、模型名、Token 用量等）按 Raytone 隐私政策的留存规则保存。

---

## Embeddings

Embedding 能力取决于实时目录。仅当你的产品目录中存在已启用的 Embedding 模型时才使用该端点；否则应视为当前不可用。

---

## 错误处理总览


| HTTP 状态码 | 含义             | 建议处理        |
| -------- | -------------- | ----------- |
| `401`    | API Key 无效或已过期 | 检查 Key 是否正确 |
| `403`    | 无权限访问该模型       | 联系管理员开通权限   |
| `429`    | 调用配额超限         | 见「限速」章节     |
| `504`    | 上游响应超时         | 见「超时」章节     |
| `503`    | 所有上游暂时不可用      | 稍后重试，或联系平台  |


```python
from openai import RateLimitError, AuthenticationError, APIStatusError

try:
    response = client.chat.completions.create(
        model="glm-5.1",
        messages=[{"role": "user", "content": "你好"}],
    )
except AuthenticationError:
    print("API Key 无效，请检查配置")
except RateLimitError as e:
    print(f"配额超限：{e.body.get('error', {}).get('code')}")
except APIStatusError as e:
    if e.status_code == 504:
        print("请求超时，建议改用流式调用或拆分请求")
    elif e.status_code == 503:
        print("服务暂时不可用，稍后重试")
```

---

## 相关协议

使用本服务即表示您已阅读并同意以下协议：

- [Raytone 服务条款](https://platform.raytone.ai/docs/terms-of-service)
- [Raytone 隐私政策](https://platform.raytone.ai/docs/privacy-policy)
- [Model Terms Page](https://platform.raytone.ai/docs/model-terms) — 各模型供应商的条款汇总
