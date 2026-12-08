#!/bin/sh
set -eu

# 若首参为空、以 "-" 开头或为常见子命令，自动前置 mailbox-hub 可执行文件名
case "${1:-}" in
  --version|-v|serve|update|upgrade|service|version|help)
    set -- mailbox-hub "$@"
    ;;
  ""|-*)
    set -- mailbox-hub serve "$@"
    ;;
esac

# 若用户在 Docker / Compose / K8s 中已显式指定非 root 运行用户（如 user: "1000:1000"），直接执行
if [ "$(id -u)" != "0" ]; then
  exec "$@"
fi

# 提取 --data-dir 参数（默认 /data），自动对齐宿主机挂载目录（飞牛 fnOS / 群晖 / 绿联 NAS 等）读写权限
DATA_DIR="/data"
prev=""
for arg in "$@"; do
  if [ "$prev" = "--data-dir" ]; then
    DATA_DIR="$arg"
    prev=""
    continue
  fi
  case "$arg" in
    --data-dir=*)
      DATA_DIR="${arg#--data-dir=}"
      ;;
  esac
  prev="$arg"
done

mkdir -p "$DATA_DIR"

DEFAULT_UID="$(id -u mailbox 2>/dev/null || echo 100)"
DEFAULT_GID="$(id -g mailbox 2>/dev/null || echo 101)"

DIR_UID="$(stat -c '%u' "$DATA_DIR" 2>/dev/null || echo 0)"
DIR_GID="$(stat -c '%g' "$DATA_DIR" 2>/dev/null || echo 0)"

TARGET_UID="${PUID:-}"
TARGET_GID="${PGID:-}"

is_uint() {
  case "$1" in
    ''|*[!0-9]*) return 1 ;;
    *) return 0 ;;
  esac
}

if ! is_uint "$TARGET_UID"; then
  if [ "$DIR_UID" != "0" ]; then
    TARGET_UID="$DIR_UID"
  else
    TARGET_UID="$DEFAULT_UID"
  fi
fi

if ! is_uint "$TARGET_GID"; then
  if [ "$DIR_UID" != "0" ] && [ "$DIR_GID" != "0" ]; then
    TARGET_GID="$DIR_GID"
  elif [ "$DIR_GID" != "0" ]; then
    TARGET_GID="$DIR_GID"
  else
    TARGET_GID="$DEFAULT_GID"
  fi
fi

# 除非显式传入 PUID=0，否则始终降权为非 root 用户运行业务进程
if [ "$TARGET_UID" = "0" ] && [ "${PUID:-}" != "0" ]; then
  TARGET_UID="$DEFAULT_UID"
fi
if [ "$TARGET_GID" = "0" ] && [ "${PGID:-}" != "0" ]; then
  TARGET_GID="$DEFAULT_GID"
fi

if [ ! -L "$DATA_DIR" ] && { [ "$DIR_UID" != "$TARGET_UID" ] || [ "$DIR_GID" != "$TARGET_GID" ]; }; then
  find "$DATA_DIR" -xdev -exec chown -h "${TARGET_UID}:${TARGET_GID}" {} + 2>/dev/null || true
fi

if [ "$TARGET_UID" = "0" ] && [ "$TARGET_GID" = "0" ]; then
  exec "$@"
fi

exec su-exec "${TARGET_UID}:${TARGET_GID}" "$@"
