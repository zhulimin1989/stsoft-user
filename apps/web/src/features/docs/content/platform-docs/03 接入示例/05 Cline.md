# Cline

[Cline](https://cline.bot) 是 VS Code 中常用的 AI 编程 Agent 扩展，支持文件读写、终端命令、多轮任务规划等能力。睿动建议通过 Cline 的 OpenAI Compatible 模式接入。

## 配置步骤

### 1. 打开 Cline 设置

在 VS Code 中打开 Cline 扩展面板，进入 API Provider 或模型设置区域。

### 2. 选择 OpenAI Compatible

将 API Provider 选择为：

```text
OpenAI Compatible
```

填写以下配置：

| 配置项 | 值 |
|--------|----|
| API Provider | `OpenAI Compatible` |
| Base URL | `https://api.iruidong.com/v1` |
| API Key | `rk-你的APIKey` |
| Model | `模型名称` |

**注意：在 Cline 的 Model Configuration 中，需要将 Temperature 设置为 `1`。**
Max Tokens、Context Window 等其他配置可先保持默认值；需要精细调整时，再参考控制台「模型」页中的上下文长度和模型能力。

### 3. 保存并选择模型

保存配置后，确认 Cline 当前会话使用的是刚配置的 OpenAI Compatible Provider 和对应模型。

## 验证接入

建议先发送一个不会修改文件的任务：

```text
请阅读当前打开文件，并总结它的主要作用。不要修改任何文件。
```

确认模型正常回复后，再执行需要改代码、运行命令或写文件的任务。

## 使用注意

- Cline Agent 可能会连续发起多次模型请求，建议为 Cline 创建单独 API Key，并设置消费限额。
- 如果你启用了模型白名单，Cline 的 Model 必须填写该 Key 有权限访问的模型。
- 对生产代码执行修改前，建议先确认 Cline 的自动执行权限、终端权限和文件写入权限。
- 长任务可能触发超时或限流，可拆分任务，或在 Cline 中降低并发操作节奏。
