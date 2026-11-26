# CherryStudio

[CherryStudio](https://cherry-ai.com) 是跨平台桌面 AI 客户端，支持多模型对话、助手配置、知识库和文件对话等能力。通过添加 OpenAI 兼容服务商，可以在 CherryStudio 中使用睿动模型。

## 配置步骤

### 1. 添加模型服务商

进入 CherryStudio 的设置页面，找到「模型服务」或「模型供应商」区域，点击添加服务商。

推荐填写：

| 配置项 | 值 |
|--------|----|
| 服务商类型 | OpenAI 或 OpenAI Compatible |
| 服务商名称 | 睿动 |
| API 密钥 | `rk-你的APIKey` |
| API 地址 | `https://api.iruidong.com/v1` |

大多数 OpenAI 兼容客户端需要填写包含 `/v1` 的地址。如果当前 CherryStudio 版本会自动拼接 `/v1`，导致请求路径出现 `/v1/v1`，可将 API 地址改为 `https://api.iruidong.com` 后重试。

### 2. 获取或添加模型

如果 CherryStudio 支持刷新模型列表，可点击刷新，让客户端通过 `GET /v1/models` 获取当前可用模型。

如果刷新失败或版本不支持自动拉取，可手动添加模型名：

```text
模型名称
```

模型名必须与控制台「模型」页展示一致。

### 3. 选择模型并开始对话

回到对话页面，在模型选择器中选择刚添加的服务商和模型，然后发送测试消息：

```text
请用一句话回复：连接正常。
```

## 使用建议

- 为 CherryStudio 单独创建一个 API Key，便于查看调用记录和控制成本。
- 如果用于知识库、长文档对话或多轮长上下文，建议关注模型上下文长度和 Token 消耗。
- 如果多人共用同一客户端或设备，请不要在截图、录屏或共享配置文件时暴露完整 API Key。
