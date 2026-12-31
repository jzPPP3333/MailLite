.PHONY: all web web-lite build build-full build-lite build-both reload reload-app preview preview-stop seed-demo ui-perf-gate release release-onlyin release-lite release-full release-all test test-lite run run-lite sync-lite bump version-check doc-check changelog-draft changelog-audit changelog-assemble changelog-consume release-notes-preview sync-formula status release-preview wt-sync cockpit cockpit-tern feedback-intake feedback-intake-watch feedback-intake-install feedback-intake-imap cockpit-sidecar cockpit-pip cockpit-stop desktop-icons desktop-test desktop-build desktop-build-full desktop-build-lite desktop-build-both desktop-dmg desktop-dmg-both desktop-run extension-build extension-test extension-package

BINARY      := bin/mailbox-hub
BINARY_LITE := bin/mailbox-hub-lite
VERSION     ?= v1.3.25
LDFLAGS     := -s -w -X main.version=$(VERSION)

all: build

web:
	cd web && npm run build

web-lite:
	cd web && npm run build:lite

# 编译 Full 完整版（临时文件 + mv 原子替换 inode，防止 macOS 运行中进程触发 Code Signature SIGKILL）
build-full: web
	@mkdir -p bin
	CGO_ENABLED=0 go build -trimpath -ldflags="$(LDFLAGS)" -o $(BINARY).tmp ./cmd/mailbox-hub
	@mv -f $(BINARY).tmp $(BINARY)

build: build-full

# 编译 Lite 纯收件版（物理剥离 SMTP / 在线翻译 / Bark / TG 外联代码）
build-lite: web-lite
	@mkdir -p bin
	CGO_ENABLED=0 go build -tags lite -trimpath -ldflags="$(LDFLAGS)" -o $(BINARY_LITE).tmp ./cmd/mailbox-hub
	@mv -f $(BINARY_LITE).tmp $(BINARY_LITE)

# 同时编译 Lite 纯收件版与 Full 完整版两个独立单文件（前端产物分别独立嵌入 internal/server/dist_lite 与 internal/server/dist）
build-both: build-lite build-full

# 平滑热更新本机 18888 常驻服务与 /Applications/MailLite.app 主用桌面端（仅允许在主工作树 dev / main 分支执行）
reload:
	@branch="$$(git rev-parse --abbrev-ref HEAD 2>/dev/null)"; \
	if [ "$${branch}" != "dev" ] && [ "$${branch}" != "main" ]; then \
		printf "Error: 'make reload' 仅允许在 dev 或 main 主线分支执行（当前分支: %s）。子工作树请热更新对应专属隔离端口（18892~18895）。\n" "$${branch}" >&2; \
		exit 1; \
	fi
	$(MAKE) build-full
	@uid="$$(id -u)"; \
	has_launchd=0; \
	has_desktop=0; \
	if launchctl print "gui/$${uid}/com.local.mailboxhub" >/dev/null 2>&1; then \
		has_launchd=1; \
		launchctl kickstart -k "gui/$${uid}/com.local.mailboxhub"; \
	fi; \
	if [ -d "/Applications/MailLite.app" ]; then \
		has_desktop=1; \
		SKIP_WEB_BUILD=1 ./scripts/build-desktop-macos.sh full "$$(go env GOARCH)" "$(VERSION)" --reload-installed; \
	fi; \
	if [ "$${has_launchd}" -eq 1 ] || [ "$${has_desktop}" -eq 1 ]; then \
		i=0; \
		while [ "$${i}" -lt 30 ]; do \
			if curl -fsS http://127.0.0.1:18888/api/health >/dev/null 2>&1; then \
				echo "==> [OK] 本机主用环境 (MailLite.app / 127.0.0.1:18888) 已平滑热更新并就绪"; \
				exit 0; \
			fi; \
			sleep 0.2; \
			i=$$((i + 1)); \
		done; \
		echo "Error: 热更新后 127.0.0.1:18888 未在 6s 内通过 /api/health 健康检查" >&2; \
		exit 1; \
	else \
		echo "==> [SKIP] 未检测到 /Applications/MailLite.app 或 com.local.mailboxhub 服务，已完成二进制原子更新"; \
	fi

# 单独重编并同步刷新本机 /Applications/MailLite.app 桌面客户端（仅允许在 dev / main 主线执行）
reload-app:
	@branch="$$(git rev-parse --abbrev-ref HEAD 2>/dev/null)"; \
	if [ "$${branch}" != "dev" ] && [ "$${branch}" != "main" ]; then \
		printf "Error: 'make reload-app' 仅允许在 dev 或 main 主线分支执行（当前分支: %s）。\n" "$${branch}" >&2; \
		exit 1; \
	fi
	./scripts/build-desktop-macos.sh full $(shell go env GOARCH) $(VERSION) --install-app

release-onlyin: web-lite
	@mkdir -p dist
	CGO_ENABLED=0 GOOS=darwin  GOARCH=arm64 go build -tags lite -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-onlyin-darwin-arm64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=darwin  GOARCH=amd64 go build -tags lite -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-onlyin-darwin-amd64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=linux   GOARCH=amd64 go build -tags lite -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-onlyin-linux-amd64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=linux   GOARCH=arm64 go build -tags lite -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-onlyin-linux-arm64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -tags lite -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-onlyin-windows-amd64.exe ./cmd/mailbox-hub

release-lite: release-onlyin

release-full: web
	@mkdir -p dist
	CGO_ENABLED=0 GOOS=darwin  GOARCH=arm64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-full-darwin-arm64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=darwin  GOARCH=amd64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-full-darwin-amd64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=linux   GOARCH=amd64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-full-linux-amd64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=linux   GOARCH=arm64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-full-linux-arm64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-full-windows-amd64.exe ./cmd/mailbox-hub

# 产出跨平台 5 个 Full CLI 单文件发行二进制（OnlyIn 纯收件轨道由 release-onlyin / tag onlyin-v* 独立触发）
release: release-full

release-all: release-onlyin release-full

# 按需将当前主仓代码裁剪导出为纯收件独立源码树快照（物理剔除全部 !lite 外联 Go 文件并校验零外联符号）
LITE_SNAP_DIR ?= /tmp/maillite-onlyin-source-$(VERSION)
sync-lite:
	python3 ./scripts/export-onlyin-source.py --src . --dst "$(LITE_SNAP_DIR)" --version "$(VERSION)"

test:
	go test -race -v ./cmd/... ./internal/...

test-lite:
	go test -tags lite -race -v ./cmd/... ./internal/...

run: build-full
	./$(BINARY) serve --open

run-lite: build-lite
	./$(BINARY_LITE) serve --open

# 一键自动拉起或热重启当前工作树专属隔离预览环境（带 --seed-demo，绝不触碰 18888 与 ~/.mailbox-hub）
# 用法: make preview [SKIP_BUILD=1] [PORT=18891] [DATA_DIR=/tmp/maillite-dev]
preview:
	@set -eu; \
	branch="$$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)"; \
	case "$${branch}" in \
		dev)               def_port="18891"; def_dir="/tmp/maillite-dev" ;; \
		fix/*)             def_port="18892"; def_dir="/tmp/maillite-fix-dev" ;; \
		feat/ui-polish*)   def_port="18893"; def_dir="/tmp/maillite-ui-dev" ;; \
		feat/desktop-app*) def_port="18894"; def_dir="/tmp/maillite-desktop-dev" ;; \
		feat/mobile*)      def_port="18895"; def_dir="/tmp/maillite-mobile-dev" ;; \
		feat/v1.4*)        def_port="18897"; def_dir="/tmp/maillite-v1.4-dev" ;; \
		*)                 def_port="18892"; def_dir="/tmp/maillite-branch-dev" ;; \
	esac; \
	port="$(if $(PORT),$(PORT),$${def_port})"; \
	data_dir="$(if $(DATA_DIR),$(DATA_DIR),$${def_dir})"; \
	if [ "$${port}" = "18888" ] || [ "$${data_dir}" = "$${HOME}/.mailbox-hub" ]; then \
		echo "Error: 'make preview' 严禁使用生产端口 18888 或真实数据目录 ~/.mailbox-hub" >&2; \
		exit 1; \
	fi; \
	if [ "$(SKIP_BUILD)" != "1" ] || [ ! -x "./$(BINARY)" ]; then \
		$(MAKE) build-full; \
	fi; \
	pid_file="/tmp/maillite-preview-$${port}.pid"; \
	log_file="/tmp/maillite-preview-$${port}.log"; \
	old_pids="$$(lsof -tiTCP:$${port} -sTCP:LISTEN 2>/dev/null || true)"; \
	if [ -n "$${old_pids}" ]; then \
		kill $${old_pids} 2>/dev/null || true; \
		j=0; \
		while [ "$${j}" -lt 25 ]; do \
			if ! lsof -tiTCP:$${port} -sTCP:LISTEN >/dev/null 2>&1; then break; fi; \
			sleep 0.2; \
			j=$$((j + 1)); \
		done; \
	fi; \
	nohup ./$(BINARY) serve --port "$${port}" --data-dir "$${data_dir}" --seed-demo >"$${log_file}" 2>&1 </dev/null & \
	new_pid=$$!; \
	echo "$${new_pid}" >"$${pid_file}"; \
	i=0; \
	while [ "$${i}" -lt 40 ]; do \
		if ! kill -0 "$${new_pid}" 2>/dev/null; then \
			echo "Error: 隔离预览进程提前退出（分支: $${branch}, 端口: $${port}），日志如下:" >&2; \
			cat "$${log_file}" >&2 || true; \
			exit 1; \
		fi; \
		if curl -fsS "http://127.0.0.1:$${port}/api/health" >/dev/null 2>&1; then \
			echo "==> [OK] 隔离预览环境已就绪 (branch=$${branch}, pid=$${new_pid})"; \
			echo "    预览地址: http://127.0.0.1:$${port}"; \
			echo "    数据目录: $${data_dir}"; \
			echo "    运行日志: $${log_file}"; \
			exit 0; \
		fi; \
		sleep 0.25; \
		i=$$((i + 1)); \
	done; \
	echo "Error: 隔离预览 127.0.0.1:$${port} 未在 10s 内通过 /api/health 健康检查，日志如下:" >&2; \
	cat "$${log_file}" >&2 || true; \
	exit 1

# 停止当前工作树专属隔离预览环境（用法: make preview-stop [PORT=18891]）
preview-stop:
	@set -eu; \
	branch="$$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)"; \
	case "$${branch}" in \
		dev)               def_port="18891" ;; \
		fix/*)             def_port="18892" ;; \
		feat/ui-polish*)   def_port="18893" ;; \
		feat/desktop-app*) def_port="18894" ;; \
		feat/mobile*)      def_port="18895" ;; \
		feat/v1.4*)        def_port="18897" ;; \
		*)                 def_port="18892" ;; \
	esac; \
	port="$(if $(PORT),$(PORT),$${def_port})"; \
	if [ "$${port}" = "18888" ]; then \
		echo "Error: 'make preview-stop' 严禁操作生产端口 18888" >&2; \
		exit 1; \
	fi; \
	pids="$$(lsof -tiTCP:$${port} -sTCP:LISTEN 2>/dev/null || true)"; \
	if [ -n "$${pids}" ]; then \
		kill $${pids} 2>/dev/null || true; \
		rm -f "/tmp/maillite-preview-$${port}.pid"; \
		echo "==> [OK] 已停止隔离预览环境 (127.0.0.1:$${port})"; \
	else \
		echo "==> [SKIP] 端口 $${port} 当前未运行隔离预览进程"; \
	fi

# 为指定隔离预览数据目录幂等预置可交互示例邮箱与模板邮件（用法: make seed-demo DATA_DIR=/tmp/maillite-ui-dev [STRESS_SENDERS=220 STRESS_RICH_MSGS=36]）
seed-demo:
	@test -n "$(DATA_DIR)" || { echo "用法: make seed-demo DATA_DIR=/tmp/maillite-xxx [FORCE=1] [STRESS_SENDERS=220] [STRESS_RICH_MSGS=36]"; exit 1; }
	@if [ ! -x ./$(BINARY) ]; then $(MAKE) build-full; fi
	@./$(BINARY) seed-demo --data-dir "$(DATA_DIR)" $(if $(FORCE),--force,) $(if $(STRESS_SENDERS),--stress-senders "$(STRESS_SENDERS)",) $(if $(STRESS_RICH_MSGS),--stress-rich-msgs "$(STRESS_RICH_MSGS)",)

# 生产级真机 UI 压测门禁（220+ 发件人 + 36 封复杂 HTML 长对话 + macOS 交通灯窗口态 + 滚屏 120 行拖拽 + 120Hz 帧率校验）
ui-perf-gate: build-full
	@set -eu; \
	gate_dir="/tmp/maillite-ui-perf-gate"; \
	gate_port="18896"; \
	gate_log="/tmp/maillite-ui-perf-gate.log"; \
	./$(BINARY) seed-demo --data-dir "$${gate_dir}" --stress-senders 220 --stress-rich-msgs 36; \
	./$(BINARY) serve --port "$${gate_port}" --data-dir "$${gate_dir}" >"$${gate_log}" 2>&1 & \
	srv_pid=$$!; \
	trap 'kill "$${srv_pid}" 2>/dev/null || true; wait "$${srv_pid}" 2>/dev/null || true' EXIT INT TERM; \
	i=0; \
	ready=0; \
	while [ "$${i}" -lt 40 ]; do \
		if ! kill -0 "$${srv_pid}" 2>/dev/null; then \
			echo "[ui-perf-gate] 门禁后端进程提前退出（端口 $${gate_port} 可能已被占用），启动日志:" >&2; \
			cat "$${gate_log}" >&2 || true; \
			exit 1; \
		fi; \
		if curl -fsS "http://127.0.0.1:$${gate_port}/api/health" >/dev/null 2>&1; then \
			if kill -0 "$${srv_pid}" 2>/dev/null; then ready=1; break; fi; \
		fi; \
		sleep 0.15; \
		i=$$((i + 1)); \
	done; \
	if [ "$${ready}" -ne 1 ]; then \
		echo "[ui-perf-gate] 等待端口 $${gate_port} 健康探针超时，启动日志:" >&2; \
		cat "$${gate_log}" >&2 || true; \
		exit 1; \
	fi; \
	node ./scripts/verify-ui-production-gate.mjs --url "http://127.0.0.1:$${gate_port}/tg" $(if $(SHOT_DIR),--shot-dir "$(SHOT_DIR)",)

# 同步全仓版本号: make bump V=patch | make bump V=minor | make bump V=v1.2.0
bump:
	@if [ -z "$(V)" ]; then echo "Usage: make bump V=<patch|minor|major|vX.Y.Z>"; exit 1; fi
	./scripts/bump-version.sh "$(V)"

version-check:
	./scripts/bump-version.sh --check

doc-check:
	./scripts/check-doc-tone.sh

# 基于 cliff.toml (git-cliff) 从 Conventional Commits 生成无装饰 Emoji 的变更草稿（未装 git-cliff 时回退 release-radar）
changelog-draft:
	@if command -v git-cliff >/dev/null 2>&1; then \
		git-cliff --config cliff.toml $(if $(RANGE),$(RANGE),--unreleased); \
	else \
		echo "[INFO] 本机未检测到 git-cliff（可通过 'brew install git-cliff' 安装），回退至 release-radar 增量分拣预览："; \
		./scripts/release-radar.sh preview $(RANGE); \
	fi

# 更新日志四栏审计表：结合 .changelog/*.yml 与 git blame 拦截漏加、伪 Fixed（未发布新功能返工）与伪 Added（Bug 修复包装成新增）
# 用法: make changelog-audit [BASE=v1.3.24] [HEAD=v1.3.25] [STRICT=1]
changelog-audit:
	@python3 ./scripts/changelog-audit.py audit \
		$(if $(BASE),--base "$(BASE)",) \
		$(if $(HEAD),--head "$(HEAD)",) \
		$(if $(filter 1 true yes,$(STRICT)),--strict,)

# 将 .changelog/*.yml 碎片按四类 origin 拼装写入 CHANGELOG.md [Unreleased] 并执行 doc-check（默认保留碎片直至 make bump 正式盖章消费）
# 用法: make changelog-assemble [DRY_RUN=1] [OVERWRITE=1] [CONSUME=1]
changelog-assemble:
	@python3 ./scripts/changelog-audit.py assemble \
		$(if $(BASE),--base "$(BASE)",) \
		$(if $(HEAD),--head "$(HEAD)",) \
		$(if $(filter 1 true yes,$(DRY_RUN)),--dry-run,) \
		$(if $(filter 1 true yes,$(OVERWRITE)),--overwrite,) \
		$(if $(filter 1 true yes,$(CONSUME)),--consume,)
	@if [ "$(DRY_RUN)" != "1" ]; then ./scripts/check-doc-tone.sh CHANGELOG.md; fi

# 手动消费已拼装的 .changelog/*.yml 碎片（移入系统回收站清空）
changelog-consume:
	@python3 ./scripts/changelog-audit.py consume

# 预览即将写入 GitHub Release 的完整双语更新说明并通过 doc-check 体检（用法: make release-notes-preview V=v1.3.1）
release-notes-preview:
	@tmp_notes="$$(mktemp -t maillite-release-notes.XXXXXX)"; \
	trap 'if [ -d "$$HOME/.Trash" ]; then mv -f "$$tmp_notes" "$$HOME/.Trash/" 2>/dev/null || true; fi' EXIT INT TERM; \
	./scripts/extract-release-notes.sh "$(if $(V),$(V),$(VERSION))" > "$$tmp_notes"; \
	cat "$$tmp_notes"; \
	echo ""; \
	./scripts/check-doc-tone.sh "$$tmp_notes"

sync-formula:
	./scripts/bump-version.sh --sync-formula $(V)

# 1秒巡检5大工作树未提交状态、领先/落后偏离度、端口探针与三栏版本篮子
status:
	@./scripts/release-radar.sh status

# 自动按 feat / perf / fix / 模块热力 汇总待发版增量账单 (支持 RANGE=v1.2.2..v1.2.3 回顾历史)
release-preview:
	@./scripts/release-radar.sh preview $(RANGE)

# 安全快进对齐所有无脏改动且无未合入提交的空闲子工作树至最新 dev
wt-sync:
	@./scripts/release-radar.sh sync

# 启动并打开本地「新版本统筹可视化驾驶舱」面板 (http://127.0.0.1:18899)
cockpit:
	@python3 ./scripts/release-cockpit.py

# 在 Tern 内作为独立常驻「发版工作台」标签页打开/聚焦
cockpit-tern:
	@python3 ./scripts/release-cockpit.py --tern

# 在 Tern 当前终端右侧同屏分屏侧栏挂载发版工作台
cockpit-sidecar:
	@python3 ./scripts/release-cockpit.py --tern-split

# 在 Tern 右上角以画中画悬浮小窗 (PiP) 挂载发版工作台
cockpit-pip:
	@python3 ./scripts/release-cockpit.py --tern-pip

cockpit-stop:
	@python3 ./scripts/release-cockpit.py --stop

# 拉取 feedback@maillite.dev 的新邮件并落成看板待办（--watch 常驻，--install 装 launchd 定时）
feedback-intake:
	@python3 ./scripts/feedback-intake.py --once

feedback-intake-watch:
	@python3 ./scripts/feedback-intake.py --watch

feedback-intake-install:
	@python3 ./scripts/feedback-intake.py --install

# 把反馈拉取切到真实邮箱（Purelymail 等）：make feedback-intake-imap IMAP_USER=feedback@maillite.dev IMAP_PASS=***
feedback-intake-imap:
	@test -n "$(IMAP_USER)" || { echo "用法: make feedback-intake-imap IMAP_USER=feedback@maillite.dev IMAP_PASS=*** [IMAP_HOST=imap.purelymail.com]"; exit 1; }
	@python3 ./scripts/feedback-intake.py \
		--imap-host "$${IMAP_HOST:-imap.purelymail.com}" \
		--imap-user "$(IMAP_USER)" \
		--imap-password "$(IMAP_PASS)" \
		--source imap --status

# ---------- 独立 Wails v3 桌面子模块（隔离于根模块，保持根模块 100% 纯 Go 无 CGO） ----------
desktop-icons:
	python3 ./scripts/generate-desktop-icons.py

desktop-test:
	cd desktop && go test -race -v ./...

desktop-build: desktop-build-full

desktop-build-full:
	sh ./scripts/build-desktop-macos.sh full $(shell go env GOARCH) $(VERSION)

desktop-build-lite:
	sh ./scripts/build-desktop-macos.sh lite $(shell go env GOARCH) $(VERSION)

desktop-build-both: desktop-build-lite desktop-build-full

desktop-dmg:
	sh ./scripts/build-desktop-macos.sh full $(shell go env GOARCH) $(VERSION) --dmg

desktop-dmg-both:
	sh ./scripts/build-desktop-macos.sh lite $(shell go env GOARCH) $(VERSION) --dmg
	sh ./scripts/build-desktop-macos.sh full $(shell go env GOARCH) $(VERSION) --dmg

desktop-run: desktop-build-full
	open desktop/dist/MailLite.app

# ---------- 浏览器悬浮接码扩展（Chrome / Edge MV3，复用 web/node_modules 中 esbuild） ----------
extension-build:
	cd extension && npm run build

extension-test:
	cd extension && npm test && npm run typecheck

extension-package: extension-build
	@mkdir -p dist
	@ext_ver="$$(node -p "require('./extension/manifest.json').version")"; \
	out="$$(pwd)/dist/maillite-onlyin-extension-v$${ext_ver}.zip"; \
	rm -f "$${out}"; \
	(cd extension/dist && zip -qr "$${out}" .); \
	echo "==> [OK] 已打包浏览器扩展: $${out}"
