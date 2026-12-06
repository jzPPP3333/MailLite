.PHONY: all web web-lite build build-full build-lite build-both release-lite release-full release-all test run run-lite bump version-check sync-formula

BINARY      := bin/mailbox-hub
BINARY_LITE := bin/mailbox-hub-lite
VERSION     ?= v1.2.0
LDFLAGS     := -s -w -X main.version=$(VERSION)

all: build-both

web:
	cd web && npm run build

web-lite:
	cd web && npm run build:lite

# 编译完整功能版 (Full Edition)
build-full: web
	@mkdir -p bin
	CGO_ENABLED=0 go build -trimpath -ldflags="$(LDFLAGS)" -o $(BINARY) ./cmd/mailbox-hub

build: build-full

# 编译极简纯收件版 (Lite Edition: 物理剥离 SMTP / 在线翻译 / Bark / TG 外联代码)
build-lite: web-lite
	@mkdir -p bin
	CGO_ENABLED=0 go build -tags lite -trimpath -ldflags="$(LDFLAGS)" -o $(BINARY_LITE) ./cmd/mailbox-hub

# 同时编译极简版与完整版两个独立单文件（最终将 dist 保持在完整版状态）
build-both: build-lite build-full

release-lite: web-lite
	@mkdir -p dist
	CGO_ENABLED=0 GOOS=darwin  GOARCH=arm64 go build -tags lite -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-lite-darwin-arm64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=darwin  GOARCH=amd64 go build -tags lite -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-lite-darwin-amd64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=linux   GOARCH=amd64 go build -tags lite -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-lite-linux-amd64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=linux   GOARCH=arm64 go build -tags lite -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-lite-linux-arm64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -tags lite -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-lite-windows-amd64.exe ./cmd/mailbox-hub

release-full: web
	@mkdir -p dist
	CGO_ENABLED=0 GOOS=darwin  GOARCH=arm64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-full-darwin-arm64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=darwin  GOARCH=amd64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-full-darwin-amd64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=linux   GOARCH=amd64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-full-linux-amd64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=linux   GOARCH=arm64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-full-linux-arm64 ./cmd/mailbox-hub
	CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="$(LDFLAGS)" -o dist/maillite-full-windows-amd64.exe ./cmd/mailbox-hub

# 一次性产出 Lite 极简纯收件版 + Full 完整功能版 全平台共 10 个发行二进制
release-all: release-lite release-full

test:
	go test -race -v ./cmd/... ./internal/...
	go test -tags lite -race -v ./cmd/... ./internal/...

run: build-full
	./$(BINARY) serve --open

run-lite: build-lite
	./$(BINARY_LITE) serve --open

# 一键同步全仓版本号: make bump V=patch | make bump V=minor | make bump V=v1.2.0
bump:
	@if [ -z "$(V)" ]; then echo "Usage: make bump V=<patch|minor|major|vX.Y.Z>"; exit 1; fi
	./scripts/bump-version.sh "$(V)"

version-check:
	./scripts/bump-version.sh --check

sync-formula:
	./scripts/bump-version.sh --sync-formula $(V)
