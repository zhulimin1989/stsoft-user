# OpenAI SDK 迁移

如果你的项目已经使用 OpenAI SDK 或 OpenAI 兼容客户端，迁移到睿动通常只需要替换 API Key、Base URL 和模型名。业务侧的 `messages` 结构、Chat Completions 调用方式和流式读取逻辑通常可以继续复用。

本文只说明 OpenAI Chat Completions 兼容接入方式。Responses、Anthropic Messages 等协议请参考对应 API 手册或接入示例。

## 迁移前确认

迁移前请先确认以下信息：

| 项目 | 说明 |
|------|------|
| API Key | 在[睿动控制台「API 密钥」](https://platform.iruidong.com/api-keys)页创建，格式以 `rk-` 开头。完整 Key 只在创建时显示一次。 |
| Base URL | OpenAI 兼容接口使用 `https://api.iruidong.com/v1`，正式地址以控制台展示为准。 |
| 模型名 | 使用[控制台「模型」页](https://platform.iruidong.com/models)或 `GET /v1/models` 返回的完整模型名。 |
| 账户状态 | 确认[账户余额](https://platform.iruidong.com/credits)、[实名认证](https://platform.iruidong.com/verification)、Key 状态和模型权限满足调用条件。 |
| SDK 调用入口 | 推荐优先迁移 `chat.completions.create`。 |

## 需要改哪些配置

原有 OpenAI SDK 项目通常只需要改三类配置：

| 原配置 | 迁移后 |
|--------|--------|
| OpenAI API Key | 睿动 API Key，例如 `rk-你的APIKey` |
| OpenAI Base URL | `https://api.iruidong.com/v1` |
| OpenAI 模型名 | 睿动控制台展示的模型名（填入 `模型名称` 处） |

不要沿用其他平台的模型名作为示例值。模型是否可用，以控制台「模型」页和 `GET /v1/models` 实际返回为准。

## Python 迁移示例

迁移前：

```python
from openai import OpenAI

client = OpenAI(
    api_key="sk-原OpenAIKey",
)

resp = client.chat.completions.create(
    model="原模型名",
    messages=[{"role": "user", "content": "你好"}],
)

print(resp.choices[0].message.content)
```

迁移后：

```python
import os
from openai import OpenAI

client = OpenAI(
    api_key=os.environ["RAYTONE_API_KEY"],
    base_url="https://api.iruidong.com/v1",
)

resp = client.chat.completions.create(
    model="模型名称",
    messages=[{"role": "user", "content": "你好"}],
)

print(resp.choices[0].message.content)
```

建议将 Key 放入环境变量：

```bash
export RAYTONE_API_KEY="rk-你的APIKey"
```

## Node.js 迁移示例

迁移前：

```javascript
import OpenAI from "openai";

const client = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

const resp = await client.chat.completions.create({
  model: "原模型名",
  messages: [{ role: "user", content: "你好" }],
});

console.log(resp.choices[0].message.content);
```

迁移后：

```javascript
import OpenAI from "openai";

const client = new OpenAI({
  apiKey: process.env.RAYTONE_API_KEY,
  baseURL: "https://api.iruidong.com/v1",
});

const resp = await client.chat.completions.create({
  model: "模型名称",
  messages: [{ role: "user", content: "你好" }],
});

console.log(resp.choices[0].message.content);
```

## 模型名迁移

睿动请求体中的 `model` 字段应填写平台展示的模型名，不要自行添加供应商前缀、路径或第三方平台别名。

示例：

```json
{
  "model": "模型名称",
  "messages": [
    { "role": "user", "content": "你好" }
  ]
}
```

如果你之前在代码中硬编码了模型名，建议迁移时改为配置项，例如环境变量或服务端配置中心，便于后续切换模型和灰度验证。

## 参数兼容

常见 Chat Completions 参数可以按原方式传入，例如：

- `messages`
- `temperature`
- `top_p`
- `max_tokens`
- `stream`

但不同模型支持的上下文长度、输出长度、工具调用、多模态输入和高级参数可能不同。迁移时建议先使用最小参数完成连通性验证，再逐步打开业务所需的高级能力。

如果原项目使用 `stream: true`，通常保留流式读取逻辑，并替换 Key、Base URL 和模型名即可。流式输出的结束判断见 [[11 流式输出|流式输出]]。

如果返回 `unsupported_param` 或 `capability_not_supported`，请先移除高级参数，用最小请求确认模型可用，再根据模型能力调整参数。
