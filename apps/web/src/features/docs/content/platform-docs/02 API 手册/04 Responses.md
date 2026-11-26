# Responses

Responses 是 OpenAI Responses 兼容接口，适合已经依赖 Responses 协议的客户端或工具。新项目如果没有明确协议依赖，建议优先使用 [[02 Chat Completions|Chat Completions]]。

## 接口地址

```http
POST /v1/responses
```

Base URL：

```text
https://api.iruidong.com/v1
```

请求头：

```http
Authorization: Bearer rk-你的APIKey
Content-Type: application/json
```

## 请求体

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `model` | string | 是 | 模型名。使用控制台「模型」页或 `GET /v1/models` 返回的模型 `id`。 |
| `input` | string / array | 是 | 输入内容。可传字符串，也可传消息数组。 |
| `max_output_tokens` | integer | 否 | 本次请求希望生成的最大输出 Token 数。 |
| `stream` | boolean | 否 | 是否开启流式输出。默认非流式。 |
| `temperature` | number | 否 | 控制输出随机性。具体效果与模型有关。 |
| `top_p` | number | 否 | 核采样参数。 |

不同模型和客户端可能依赖不同的 Responses 能力组合。接入时建议先使用最小请求验证，再逐步加入业务所需参数。

## 请求示例

```bash
curl https://api.iruidong.com/v1/responses \
  -H "Authorization: Bearer $RAYTONE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "模型名称",
    "input": "请只回复：连接正常",
    "max_output_tokens": 256
  }'
```

## 响应示例

调用成功时返回 `response` 对象：

```json
{
  "id": "resp_xxx",
  "object": "response",
  "created_at": 1760000000,
  "status": "completed",
  "model": "模型名称",
  "output": [
    {
      "type": "message",
      "content": [
        {
          "type": "output_text",
          "text": "连接正常"
        }
      ]
    }
  ],
  "output_text": "连接正常",
  "usage": {
    "input_tokens": 12,
    "output_tokens": 4,
    "total_tokens": 16
  }
}
```

常用读取位置：

| 字段 | 说明 |
|------|------|
| `output_text` | 纯文本输出的快捷字段。 |
| `output` | 完整输出项数组，适合需要读取结构化输出块的场景。 |
| `status` | 响应状态，例如 `completed`。 |
| `usage` | 本次请求的 Token 用量。实际计费以控制台记录和平台计费规则为准。 |

## 输入数组

如果需要多轮上下文，可以将 `input` 写成消息数组：

```json
{
  "model": "模型名称",
  "input": [
    { "role": "user", "content": "你好" }
  ],
  "max_output_tokens": 256
}
```

消息数组格式与 Chat Completions 的 `messages` 接近。不同客户端对 Responses 输入结构的封装方式可能不同，请以客户端实际请求为准。

## 流式输出

设置 `stream: true` 后，Responses 接口会按 Responses API 的流式事件格式逐步返回。不同 SDK 对事件的封装方式不同，接入时请先用目标模型和实际客户端做最小请求验证。

## 参数兼容

如果请求返回 `unsupported_param` 或 `capability_not_supported`，通常表示目标模型或当前路由不支持某个参数或能力。建议先移除高级参数，用只包含 `model`、`input` 和必要输出长度限制的最小请求验证模型可用，再逐步恢复业务参数。
