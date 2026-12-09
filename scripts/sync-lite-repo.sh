#!/bin/sh
# 一键将主仓库最新收信内核与 UI 修复物理裁剪（剥离全部 SMTP/翻译/推送/自更新源码）同步至独立纯收件仓库 maillite-onlyin，
# 并自动完成前端依赖就绪、版本锚点与去 AI 味文档体检、TypeScript/Vite 构建、Go 二进制编译与零外联符号审计。
#
# 用法：
#   ./scripts/sync-lite-repo.sh [/path/to/maillite-onlyin] [--skip-verify]

set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ROOT_DIR="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
DEFAULT_DST="$(CDPATH= cd -- "${ROOT_DIR}/.." && pwd)/maillite-onlyin"

DST_DIR="$DEFAULT_DST"
SKIP_VERIFY=0

while [ $# -gt 0 ]; do
  case "$1" in
    --skip-verify)
      SKIP_VERIFY=1
      shift
      ;;
    -h|--help)
      echo "Usage: ./scripts/sync-lite-repo.sh [target_repo_dir] [--skip-verify]"
      exit 0
      ;;
    *)
      DST_DIR="$1"
      shift
      ;;
  esac
done

python3 "${SCRIPT_DIR}/sync-lite-repo.py" --src "$ROOT_DIR" --dst "$DST_DIR"

if [ "$SKIP_VERIFY" -eq 1 ]; then
  exit 0
fi

echo "==> Verifying standalone maillite-onlyin repository in ${DST_DIR} ..."
(
  cd "$DST_DIR"
  if [ ! -d "web/node_modules" ]; then
    echo "==> Installing frontend dependencies in ${DST_DIR}/web ..."
    (cd web && npm ci --prefer-offline --no-audit --no-fund)
  fi
  if [ -f "web/node_modules/esbuild/install.js" ] && [ ! -f "web/node_modules/esbuild/bin/esbuild" ] && [ ! -d "web/node_modules/@esbuild" ]; then
    (cd web && node node_modules/esbuild/install.js)
  fi
  sh ./scripts/bump-version.sh --check
  sh ./scripts/check-doc-tone.sh
  (cd web && npm test)
  make build
  touch internal/server/dist/.gitkeep
  ./bin/maillite-onlyin version
)
echo "==> [OK] maillite-onlyin standalone repository synced & verified at ${DST_DIR}"
