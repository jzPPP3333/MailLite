# 本地自建 CLI / AI Agent 扩展指南（仅预留扩展位）

## 为什么官方发行版不内置 AI Agent CLI 子命令？

MailLite 的核心隐私原则是 **「默认绝不让 AI 读取你的私人邮件正文」**。电子邮箱通常包含银行账单、密码重置链接、工作机密与个人隐私通信；若官方二进制默认提供面向 AI Coding Agent（如 Claude Code、Codex、Antigravity、OpenClaw 等）的全信箱查信/读信 CLI，会无形中扩大隐私泄露面。

因此：
- **官方 Full / Lite 发行版**仅保留 `/tg`「验证码速递 Bot」及需要独立只读令牌（`mht_*`）鉴权的既有 `GET /api/v1/otp/latest` 接码接口（并新增 `?redact=1` 最小脱敏参数，物理隐藏 `snippet` 摘要与正文）；
- 若你确有在个人开发机上通过自定义 CLI 对接本机 AI Agent 的需求，本项目在源码中预留了零侵入的编译期扩展位，你可以按需在**本地自行构建**。

---

## 本地自建扩展约定

### 1. 编译期子命令钩子（`//go:build custom_agent_cli`）

`cmd/mailbox-hub/cli_ext_stub.go` 在默认编译下仅提供空钩子 `runCustomSubcommand`。你可以在本地新建一个不被提交至主仓库的文件 `cmd/mailbox-hub/cli_ext_local.go`：

```go
//go:build custom_agent_cli

package main

import (
	"fmt"
	"os"
)

func runCustomSubcommand(cmd string, args []string) bool {
	if cmd != "otp" {
		return false
	}
	// 在此按需实现你自己的结构化 JSON 输出逻辑：
	// 1. 读取 ~/.mailbox-hub/runtime.json（或指定 --data-dir 下的 runtime.json）自动定位活跃桌面端/守护进程端口
	// 2. 携带环境变量 MAILLITE_API_TOKEN (mht_*) 请求:
	//    GET http://127.0.0.1:<port>/api/v1/otp/latest?redact=1&wait=25s&to=...&sender=...
	fmt.Println("custom local otp extension placeholder:", args)
	return true
}
```

随后在本地显式传入 Build Tag 编译：

```bash
CGO_ENABLED=0 go build -tags custom_agent_cli -o bin/maillite-custom ./cmd/mailbox-hub
```

### 2. 自动发现当前运行的桌面端端口（`runtime.json`）

无论是命令行后台服务还是 Wails v3 桌面客户端，启动成功后均会在当前数据目录下写入权限为 `0600` 的 `runtime.json`（仅含 `pid`、`port`、`url`、`data_dir`、`edition`、`version`，**绝不存储密码、主密钥或 API Token**），退出时自动清理。

### 3. 安全红线建议

- **始终附加 `?redact=1`**：只返回 `otp_code`、`verify_url` 与基础收发元数据，不回传 `snippet` 与任何邮件正文；
- **独立只读令牌 + 定期审计**：在 `/tg` 验证码速递 Bot 的右侧「接码连接与审计」抽屉中生成 `mht_*` 令牌，通过环境变量注入（切勿硬编码进 Prompt 或仓库），并随时查看实时调用审计流水、一键吊销异常令牌。
