# Claude Code

Claude Code 是 Anthropic 提供的终端 AI 编程助手，可在命令行中完成代码理解、生成、修改和调试。通过睿动的 Anthropic Messages 兼容入口，可以使用 Claude Code 的环境变量配置，将模型请求转发到睿动 API。

本文以 Anthropic Messages 兼容方式接入。Claude Code 通常会在 `ANTHROPIC_BASE_URL` 后自动拼接 `/v1/messages`，因此 Base URL 通常填写不含 `/v1` 的根地址：`https://api.iruidong.com`。

## 安装 Claude Code

```bash
npm install -g @anthropic-ai/claude-code
claude --version
```

如已安装，可先确认版本是否为当前可用版本。不同版本的配置文件路径和环境变量读取逻辑可能略有差异。

## 方式一：通过配置文件接入

创建或编辑 `~/.claude/settings.json`：

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "https://api.iruidong.com",
    "ANTHROPIC_AUTH_TOKEN": "rk-你的APIKey",
    "ANTHROPIC_API_KEY": "",
    "ANTHROPIC_MODEL": "模型名称",
    "ANTHROPIC_DEFAULT_OPUS_MODEL": "模型名称",
    "ANTHROPIC_DEFAULT_SONNET_MODEL": "模型名称",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL": "模型名称",
    "CLAUDE_CODE_SUBAGENT_MODEL": "模型名称"
  }
}
```

配置项说明：

| 配置项 | 说明 |
|--------|------|
| `ANTHROPIC_BASE_URL` | Anthropic 兼容入口地址。Claude Code 通常填写 `https://api.iruidong.com`。 |
| `ANTHROPIC_AUTH_TOKEN` | 睿动 API Key，格式为 `rk-...`。 |
| `ANTHROPIC_API_KEY` | 建议显式置空，避免工具继续使用旧的 Anthropic 官方 Key。 |
| `ANTHROPIC_MODEL` | Claude Code 默认使用的模型名。 |
| `ANTHROPIC_DEFAULT_*_MODEL` | Claude Code 不同任务档位映射的模型名，可统一填写同一个睿动模型。 |
| `CLAUDE_CODE_SUBAGENT_MODEL` | 子任务或 Subagent 使用的模型名。 |

如果你希望只在某个项目中生效，也可以在项目根目录创建 `.claude/settings.local.json`，内容与上方一致。请不要把真实 API Key 提交到代码仓库。

## 方式二：通过环境变量接入

macOS / Linux 可在 shell 配置文件中写入：

```bash
export ANTHROPIC_BASE_URL="https://api.iruidong.com"
export ANTHROPIC_AUTH_TOKEN="rk-你的APIKey"
export ANTHROPIC_API_KEY=""
export ANTHROPIC_MODEL="模型名称"
export ANTHROPIC_DEFAULT_SONNET_MODEL="模型名称"
export ANTHROPIC_DEFAULT_HAIKU_MODEL="模型名称"
export CLAUDE_CODE_SUBAGENT_MODEL="模型名称"
```

保存后重新打开终端，或执行 `source ~/.zshrc` / `source ~/.bashrc` 使配置生效。

## 启动与验证

进入项目目录后启动 Claude Code：

```bash
cd /path/to/your/project
claude
```

进入 Claude Code 后，可先执行：

```text
> /status
```

重点检查：

- Auth token 是否来自 `ANTHROPIC_AUTH_TOKEN`。
- Base URL 是否为 `https://api.iruidong.com`。
- 模型名是否为你在配置中填写的模型。

随后可以发送一个简单任务验证模型调用，例如：

```text
请用 Python 写一个函数，判断字符串是否为回文。
```
