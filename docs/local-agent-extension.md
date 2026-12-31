# 本地自建 CLI / AI Agent 扩展指南（仅预留扩展位）

## 为什么官方发行版不内置 AI Agent CLI 子命令？

MailLite 默认不让 AI 工具直接读取私人邮件正文。电子邮箱通常包含账单、密码重置链接、工作邮件与个人通信；若官方二进制默认内置面向 AI Coding Agent（如 Claude Code、Codex、Antigravity、OpenClaw 等）的全信箱读信 CLI，会增加隐私泄露风险。

因此：
- **官方 Full / Lite 发行版**仅提供 `/tg`「验证码速递 Bot」及需只读令牌（`mht_*`）鉴权的 `/api/v1/otp/latest` 与 `/api/v1/messages` 接口（均支持 `?redact=1` 省去摘要与正文）；
- 若你需要在个人开发机上通过自定义 CLI 对接本机 AI Agent，源码预留了编译期扩展钩子，可在**本地自行编译**。

---

## 本地自建扩展约定

### 1. 编译期子命令钩子（`//go:build custom_agent_cli`）

`cmd/mailbox-hub/cli_ext_stub.go` 在默认编译下仅提供空钩子 `runCustomSubcommand`。你可以在本地新建 `cmd/mailbox-hub/cli_ext_local.go`（已被 `.gitignore` 匹配 `cmd/mailbox-hub/*_local.go` 自动忽略，防止误提交至主仓库）：

```go
//go:build custom_agent_cli

package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"mailbox-hub/internal/config"
)

func runCustomSubcommand(cmd string, args []string) bool {
	if cmd != "otp" {
		return false
	}
	cfg, _ := config.Default()
	fs := flag.NewFlagSet("otp", flag.ExitOnError)
	to := fs.String("to", "", "收件邮箱或 Catch-All 子地址过滤")
	sender := fs.String("sender", "", "发件人地址或名称关键字")
	wait := fs.String("wait", "25s", "阻塞等码时长（上限 60s）")
	dataDir := fs.String("data-dir", cfg.DataDir, "数据目录（用于读取 runtime.json 自动定位端口）")
	_ = fs.Parse(args)

	baseURL := "http://127.0.0.1:18888"
	if raw, err := os.ReadFile(filepath.Join(*dataDir, "runtime.json")); err == nil {
		var rt struct {
			URL string `json:"url"`
		}
		if json.Unmarshal(raw, &rt) == nil && strings.TrimSpace(rt.URL) != "" {
			baseURL = strings.TrimRight(strings.TrimSpace(rt.URL), "/")
		}
	}

	token := strings.TrimSpace(os.Getenv("MAILLITE_API_TOKEN"))
	if token == "" {
		fmt.Fprintln(os.Stderr, `{"ok":false,"error":"missing MAILLITE_API_TOKEN"}`)
		os.Exit(1)
	}

	q := url.Values{"redact": {"1"}, "wait": {*wait}}
	if *to != "" {
		q.Set("to", *to)
	}
	if *sender != "" {
		q.Set("sender", *sender)
	}

	req, _ := http.NewRequest(http.MethodGet, baseURL+"/api/v1/otp/latest?"+q.Encode(), nil)
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := (&http.Client{Timeout: 65 * time.Second}).Do(req)
	if err != nil {
		fmt.Fprintf(os.Stderr, "{\"ok\":false,\"error\":%q}\n", err.Error())
		os.Exit(1)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(os.Stdout, resp.Body)
	fmt.Println()
	return true
}
```

随后在本地显式传入 Build Tag 编译：

```bash
CGO_ENABLED=0 go build -tags custom_agent_cli -o bin/maillite-custom ./cmd/mailbox-hub
```

### 2. 自动发现当前运行的桌面端端口（`runtime.json`）

无论是命令行后台服务还是 Wails v3 桌面客户端，启动成功后均会在当前数据目录下写入权限为 `0600` 的 `runtime.json`（仅含 `pid`、`port`、`url`、`data_dir`、`edition`、`version`，**绝不存储密码、主密钥或 API Token**），退出时自动清理。

### 3. 推荐接入方式：零正文隔离舱子 Bot 接口

本地 Agent 接入时，默认优先使用 `/tg` 中「新建 /newbot」签发的零正文隔离子 Bot 令牌（`mhb_*`）调用：

```http
GET /api/bot/v1/otp/wait?fresh_only=1&consume=1&wait=25s
Authorization: Bearer mhb_你的子Bot令牌
```

- 仅通过 `Authorization: Bearer mhb_...` 请求头鉴权，**明确禁止使用 URL `?token=` 查询参数**（避免令牌落入访问日志、浏览器历史与 Referer）；
- `consume=1` 提供原子防撞车消费锁，`fresh_only=1` 只取新验证码，`wait=25s` 长轮询零延迟唤醒；可按需追加 `&to=`、`&domain=`、`&platform=` 与子 Bot 白名单匹配；
- 响应只包含验证码与基础元数据，不回传任何邮件正文。

#### Python（纯标准库 `urllib.request`，自动读取 `runtime.json`）

```python
import json
import os
import urllib.parse
import urllib.request

data_dir = os.environ.get("MAILLITE_DATA_DIR", os.path.expanduser("~/.mailbox-hub"))
base_url = "http://127.0.0.1:18888"
try:
    with open(os.path.join(data_dir, "runtime.json"), "r", encoding="utf-8") as f:
        rt = json.load(f)
    if str(rt.get("url", "")).strip():
        base_url = str(rt["url"]).rstrip("/")
except OSError:
    pass

token = os.environ["MAILLITE_BOT_TOKEN"]  # mhb_...
query = urllib.parse.urlencode({"fresh_only": "1", "consume": "1", "wait": "25s"})
req = urllib.request.Request(
    f"{base_url}/api/bot/v1/otp/wait?{query}",
    headers={"Authorization": f"Bearer {token}"},
)
with urllib.request.urlopen(req, timeout=35) as resp:
    print(resp.read().decode("utf-8"))
```

#### Node.js（原生 `fetch`，自动读取 `runtime.json`）

```js
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const dataDir = process.env.MAILLITE_DATA_DIR || join(homedir(), '.mailbox-hub');
let baseUrl = 'http://127.0.0.1:18888';
try {
  const rt = JSON.parse(await readFile(join(dataDir, 'runtime.json'), 'utf8'));
  if (String(rt.url || '').trim()) baseUrl = String(rt.url).trim().replace(/\/+$/, '');
} catch {
  // 回退默认本机端口
}

const token = process.env.MAILLITE_BOT_TOKEN; // mhb_...
const url = `${baseUrl}/api/bot/v1/otp/wait?fresh_only=1&consume=1&wait=25s`;
const res = await fetch(url, {
  headers: { Authorization: `Bearer ${token}` },
});
console.log(await res.text());
```

### 4. 安全红线建议

- **始终附加 `?redact=1`**：只返回 `otp_code`、`verify_url` 与基础收发元数据，不回传 `snippet` 与任何邮件正文；
- **独立只读令牌 + 定期审计**：在 `/tg` 验证码速递 Bot 的右侧「接码连接与审计」抽屉中生成 `mht_*` 令牌，通过环境变量注入（切勿硬编码进 Prompt 或仓库），并随时查看实时调用审计流水、一键吊销异常令牌。
