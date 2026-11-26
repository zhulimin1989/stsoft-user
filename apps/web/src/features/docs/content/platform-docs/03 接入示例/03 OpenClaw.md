# OpenClaw

OpenClaw 是面向多渠道自动化任务的 AI Agent 工具，通常通过配置模型提供商、API Key 和默认模型来完成接入。睿动当前建议通过 OpenAI 兼容方式接入 OpenClaw。


## 安装 OpenClaw

```bash
npm install -g openclaw
openclaw --version
```

如已安装，可先用 `openclaw --version` 确认版本。

## 推荐配置方式（onboard 向导）

OpenClaw 自带引导式配置命令 `openclaw onboard`。直接运行并按提示操作，认证方式选择「自定义 API Key」，再依次填写睿动信息：

```bash
openclaw onboard
```

| 向导项 | 填写 |
|------|------|
| 认证方式（Auth） | 自定义 API Key（`custom-api-key`） |
| 兼容模式（Compatibility） | `openai`（OpenAI Chat Completions 兼容） |
| Base URL | `https://api.iruidong.com/v1` |
| API Key | `rk-你的APIKey` |
| Model | 控制台展示的模型名 |

也可以用**一条非交互命令**完成同样的配置（把占位替换为你的 Key 和模型名）：

```bash
openclaw onboard --non-interactive --accept-risk \
  --auth-choice custom-api-key \
  --custom-base-url "https://api.iruidong.com/v1" \
  --custom-api-key "rk-你的APIKey" \
  --custom-compatibility openai \
  --custom-model-id 模型名称 \
  --custom-provider-id raytone \
  --custom-text-input \
  --skip-search
```

向导会把配置写入 `~/.openclaw/openclaw.json`（结构见下方「手动配置」）。若命令末尾出现 `Gateway did not become reachable` 提示属正常——配置已写入，验证模型无需启动网关。

## 手动配置

如果不使用向导，也可以直接编辑配置文件 `~/.openclaw/openclaw.json`，在 `models.providers` 下添加睿动 provider：

```json
{
  "models": {
    "mode": "merge",
    "providers": {
      "raytone": {
        "baseUrl": "https://api.iruidong.com/v1",
        "apiKey": "rk-你的APIKey",
        "api": "openai-completions",
        "models": [
          { "id": "模型名称", "name": "模型名称" }
        ]
      }
    }
  }
}
```

字段说明：

| 字段 | 说明 |
|------|------|
| `mode` | 设为 `merge`，在保留 OpenClaw 内置 provider 的基础上叠加自定义 provider。 |
| `baseUrl` | 睿动 OpenAI 兼容地址，需包含 `/v1`。 |
| `apiKey` | 睿动 API Key，以 `rk-` 开头。 |
| `api` | provider 使用的协议适配器，睿动填 `openai-completions`（OpenAI Chat Completions 兼容）。 |
| `models` | 该 provider 下可用的模型列表；每个模型的 `id`、`name` 均为必填，`id` 填控制台展示的模型名。 |

保存后即可通过 `raytone/模型名称` 调用该模型。请不要把包含真实 Key 的配置文件提交到代码仓库。

## 验证接入

配置完成后，用一条命令跑一次一次性调用，确认能通过睿动调用模型：

```bash
openclaw infer model run --model raytone/模型名称 --prompt "请用一句话回复：连接正常" --local
```

- `--local` 表示直接本地调用，无需启动网关。
- 正常会打印模型回复并显示 `provider: raytone`。
- 若报错，请检查 Base URL、API Key、模型名是否正确，以及请求是否发往 `https://api.iruidong.com/v1`。

日常使用 OpenClaw（多渠道、Agent 等场景）时，再按需启动网关：`openclaw gateway run`。
