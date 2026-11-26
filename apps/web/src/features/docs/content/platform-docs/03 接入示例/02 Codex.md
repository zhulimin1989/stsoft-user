# Codex

Codex CLI 是面向代码任务的命令行工具，支持自定义模型提供商。它当前主要通过 OpenAI Responses 协议发起请求，因此需要把睿动配置为使用 `responses` 协议的自定义提供商。


## 安装 Codex

```bash
npm install -g @openai/codex
codex --version
```

如已安装，可先用 `codex --version` 确认版本。

## 配置

创建或编辑 `~/.codex/config.toml`：

```toml
model_provider = "raytone"
model = "模型名称"
disable_response_storage = true
preferred_auth_method = "apikey"

[model_providers.raytone]
name = "RayTone"
base_url = "https://api.iruidong.com/v1"
wire_api = "responses"
```

配置项说明：

| 配置项 | 说明 |
|--------|------|
| `model_provider` | 自定义提供商标识，需与 `[model_providers.raytone]` 对应。 |
| `model` | 使用的模型名，应与控制台「模型」页一致。 |
| `base_url` | 睿动 OpenAI 兼容 Base URL，需包含 `/v1`。 |
| `wire_api` | Codex 当前版本使用 `responses` 协议。 |
| `disable_response_storage` | 建议设为 `true`，避免工具侧保存响应内容。 |

创建或编辑 `~/.codex/auth.json`：

```json
{
  "OPENAI_API_KEY": "rk-你的APIKey"
}
```

请不要把包含真实 Key 的配置文件提交到代码仓库。

## 验证接入

进入一个测试目录后运行：

```bash
codex exec --skip-git-repo-check --ephemeral \
  "请用一句话回复：连接正常"
```

正常情况下：

- Codex 使用的 provider 为 `raytone`、model 为你配置的模型名。
- 请求发往 `https://api.iruidong.com/v1/responses`。
- Codex 正常输出回答，不返回 `401` 或鉴权错误。
- 睿动控制台能看到对应调用记录。

如果 Codex 侧报错，可先用以下请求确认 `/v1/responses` 对目标模型可用，再排查 Codex 配置：

```bash
curl https://api.iruidong.com/v1/responses \
  -H "Authorization: Bearer rk-你的APIKey" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "模型名称",
    "input": "请只回复：连接正常",
    "max_output_tokens": 256
  }'
```
