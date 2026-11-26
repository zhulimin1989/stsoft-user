# Hermes

[Hermes Agent](https://hermes-agent.nousresearch.com/) 是 Nous Research 推出的命令行 AI Agent，所有配置集中存放在 `~/.hermes/` 目录下。它支持添加兼容 OpenAI Chat Completions 协议的自定义 provider（`api_mode: chat_completions`），因此可将睿动配置为自定义 provider 使用。

## 安装 Hermes

macOS / Linux / WSL2：

```bash
curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash
source ~/.zshrc   # 或 source ~/.bashrc
```

Windows（PowerShell）：

```powershell
iex (irm https://hermes-agent.nousresearch.com/install.ps1)
```

也可从官网下载桌面安装器。安装完成后可用 `hermes config` 确认 CLI 已就绪。

## 配置

Hermes 的非密钥配置放在 `~/.hermes/config.yaml`，API Key 等密钥放在 `~/.hermes/.env`。睿动作为自定义转发站，需通过手动编辑配置文件接入（`hermes model` 交互式向导不支持添加这类第三方端点）。

在 `~/.hermes/config.yaml` 的 `providers` 段添加睿动 provider：

```yaml
providers:
  iruidong-API:
    api_mode: chat_completions
    base_url: https://api.iruidong.com/v1
    key_env: IRUIDONG_API_KEY
    name: iruidong-API
```

再把当前使用的模型指向该 provider（`model` 段）：

```yaml
model:
  provider: iruidong-API
  default: 模型名称     # 控制台展示的模型名
  base_url: ""          # 留空，沿用 provider 中的 base_url
```

推荐直接编辑 `~/.hermes/config.yaml`，**不要**用单条 `hermes config set model iruidong-API/模型名称` 覆盖整个 `model` 段——这会把 `model` 对象覆盖成字符串。若要用命令行设置，请逐字段写入：

```bash
hermes config set model.provider iruidong-API
hermes config set model.default 模型名称
hermes config set model.base_url ""
```

配置项说明：

| 配置项 | 说明 |
|--------|------|
| `providers.<id>.api_mode` | 使用 `chat_completions`（睿动为 OpenAI Chat Completions 兼容）。 |
| `providers.<id>.base_url` | 睿动 OpenAI 兼容 Base URL，需包含 `/v1`。 |
| `providers.<id>.key_env` | 指向 `.env` 中存放 API Key 的环境变量名。 |
| `providers.<id>.name` | provider 显示名，可自定义。 |
| `model.provider` | 指向上面定义的 provider（`iruidong-API`）。 |
| `model.default` | 使用的模型名，应与控制台「模型」页一致。 |

在 `~/.hermes/.env` 中配置对应的 API Key（变量名需与 `key_env` 一致）：

```bash
IRUIDONG_API_KEY=rk-你的APIKey
```

请不要把真实 Key 写进 `config.yaml` 或提交到代码仓库，`config.yaml` 中只写 `key_env` 引用，真实 Key 只放在 `~/.hermes/.env` 中。

## 验证接入

单次测试，用 `-q` 直接传入测试消息：

```bash
hermes chat --provider iruidong-API --model 模型名称 -q "请用一句话回复：连接正常。"
```

也可进入交互式对话后手动发送测试消息：

```bash
hermes chat --provider iruidong-API --model 模型名称
```

```text
请用一句话回复：连接正常。
```

模型正常回复即表示接入成功。可用 `hermes config show` 查看当前配置，或直接检查配置文件确认 `model` 段已指向 `iruidong-API`：

```bash
grep -A5 '^model:' ~/.hermes/config.yaml
```

## 使用注意

- Base URL 需包含 `/v1`，`api_mode` 使用 `chat_completions`（睿动为 OpenAI Chat Completions 兼容）。
- 模型名必须与睿动控制台展示一致，不要添加额外前缀或空格。
- API Key 只写入 `~/.hermes/.env`，`config.yaml` 中只写 `key_env` 引用；不要把真实 Key 写进文档、聊天记录或代码仓库。
- 建议为 Hermes 单独创建 API Key，并设置模型白名单和消费限额。
