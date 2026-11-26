# Chat Completions

Chat Completions 是推荐优先使用的对话接口，兼容 OpenAI Chat Completions 的常见请求和返回结构。适用于对话、文本生成、代码生成、摘要、分类等文本类场景。

## 接口地址

```http
POST /v1/chat/completions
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

最小请求需要包含 `model` 和 `messages`。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `model` | string | 是 | 模型名。使用控制台「模型」页或 `GET /v1/models` 返回的模型 `id`。 |
| `messages` | array | 是 | 对话消息数组，按上下文顺序传入。 |
| `stream` | boolean | 否 | 是否开启流式输出。默认非流式。 |
| `max_tokens` | integer | 否 | 本次请求希望生成的最大输出 Token 数。 |
| `temperature` | number | 否 | 控制输出随机性。具体效果与模型有关。 |
| `top_p` | number | 否 | 核采样参数。通常不需要和 `temperature` 同时大幅调整。 |

不同模型对上下文长度、最大输出长度、工具调用、多模态输入和高级参数的支持不同。接入时建议先使用最小请求验证，再逐步加入业务所需参数。

## messages

`messages` 表示当前对话上下文。每条消息通常包含：

| 字段 | 类型 | 说明 |
|------|------|------|
| `role` | string | 消息角色，常见值为 `system`、`user`、`assistant`。 |
| `content` | string | 消息内容。 |

示例：

```json
[
  { "role": "system", "content": "你是一个简洁的助手。" },
  { "role": "user", "content": "用一句话介绍睿动 API。" }
]
```

## 请求示例

```bash
curl https://api.iruidong.com/v1/chat/completions \
  -H "Authorization: Bearer $RAYTONE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "模型名称",
    "messages": [
      { "role": "user", "content": "你好" }
    ]
  }'
```

## 响应示例

调用成功时返回 `chat.completion` 对象：

```json
{
  "id": "chatcmpl_xxx",
  "object": "chat.completion",
  "created": 1760000000,
  "model": "模型名称",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "你好！很高兴为你服务。"
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 12,
    "completion_tokens": 14,
    "total_tokens": 26
  }
}
```

常用读取位置：

| 字段 | 说明 |
|------|------|
| `choices[0].message.content` | 模型生成的回复正文。 |
| `choices[0].finish_reason` | 生成结束原因，例如正常结束或达到长度限制。 |
| `usage` | 本次请求的 Token 用量。实际计费以控制台记录和平台计费规则为准。 |

部分推理模型可能额外返回 `message.reasoning_content` 或相关 Token 统计。业务只需要最终回复时，应优先读取 `message.content`。

## 多模态输入

部分模型支持在对话中随文本一起传入图片或视频（需使用「模型」页「Image」「Video」标签下的模型）。此时 `content` 从字符串改为内容块数组，图片、视频以 base64 data URI 传入。详见 [[09 图片输入|图片输入]]、[[10 视频输入|视频输入]]。

## 流式输出

设置 `stream: true` 后，接口会以 SSE 方式逐步返回增量内容：

```json
{
  "model": "模型名称",
  "stream": true,
  "messages": [
    { "role": "user", "content": "写一句简短欢迎语。" }
  ]
}
```

流式响应中通常读取：

```text
choices[0].delta.content
```

收到 `data: [DONE]` 表示本次流式响应结束。更完整的解析方式见 [[11 流式输出|流式输出]]。

## 参数兼容

如果请求返回 `unsupported_param` 或 `capability_not_supported`，通常表示目标模型或当前路由不支持某个参数或能力。建议先移除高级参数，用只包含 `model` 和 `messages` 的最小请求验证模型可用，再逐步恢复业务参数。

错误响应结构和错误码说明见 [[12 错误码|错误码]]。
