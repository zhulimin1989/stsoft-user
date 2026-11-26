# Messages

Messages 是 Anthropic Messages 兼容接口，适合已经使用 Anthropic SDK、Claude Code 或 Anthropic 协议格式的项目。新项目如果没有明确协议依赖，建议优先使用 [[02 Chat Completions|Chat Completions]]。

## 接口地址

```http
POST /v1/messages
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

部分 Anthropic 类客户端会自动拼接 `/v1/messages`，这类客户端通常需要填写根地址 `https://api.iruidong.com`。具体以客户端的路径拼接规则为准。

## 请求体

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `model` | string | 是 | 模型名。使用控制台「模型」页或 `GET /v1/models` 返回的模型 `id`。 |
| `messages` | array | 是 | 对话消息数组。常见角色为 `user` 和 `assistant`。 |
| `max_tokens` | integer | 是 | 本次请求希望生成的最大输出 Token 数。 |
| `system` | string | 否 | 系统提示词。 |
| `stream` | boolean | 否 | 是否开启流式输出。默认非流式。 |
| `temperature` | number | 否 | 控制输出随机性。具体效果与模型有关。 |
| `top_p` | number | 否 | 核采样参数。 |

不同模型对高级参数、工具调用、推理能力和多模态输入的支持不同。接入时建议先使用最小请求验证，再逐步加入业务所需参数。

## 请求示例

```bash
curl https://api.iruidong.com/v1/messages \
  -H "Authorization: Bearer $RAYTONE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "模型名称",
    "max_tokens": 1024,
    "messages": [
      { "role": "user", "content": "你好" }
    ]
  }'
```

## 响应示例

调用成功时返回 `message` 对象：

```json
{
  "id": "msg_xxx",
  "type": "message",
  "role": "assistant",
  "model": "模型名称",
  "content": [
    {
      "type": "text",
      "text": "你好！很高兴为你服务。"
    }
  ],
  "stop_reason": "end_turn",
  "stop_sequence": null,
  "usage": {
    "input_tokens": 12,
    "output_tokens": 14
  }
}
```

常用读取位置：

| 字段 | 说明 |
|------|------|
| `content` | 模型返回的内容块数组。文本回复通常在 `content[].text` 中。 |
| `stop_reason` | 生成停止原因，例如 `end_turn` 或 `max_tokens`。 |
| `usage` | 本次请求的 Token 用量。实际计费以控制台记录和平台计费规则为准。 |

## 与 Chat Completions 的区别

| 项目 | Messages | Chat Completions |
|------|----------|------------------|
| 路径 | `/v1/messages` | `/v1/chat/completions` |
| 协议风格 | Anthropic 兼容 | OpenAI 兼容 |
| 输出文本位置 | `content[].text` | `choices[0].message.content` |
| 常见客户端 | Anthropic SDK、Claude Code | OpenAI SDK、LangChain、多数 OpenAI 兼容工具 |

如果只是普通文本对话，两种接口都可以完成调用；选择哪一种主要取决于你的客户端或现有代码使用哪种协议。

## 流式输出

设置 `stream: true` 后，Messages 接口会按 Anthropic 兼容的流式事件格式返回。不同 SDK 对流式事件的封装方式不同，接入时请以所用客户端的解析方式为准，并先用目标模型做最小请求验证。
