#!/usr/bin/env bash
# MailLite 多工作树全局雷达、待发版增量账单与空闲工作树安全对齐工具
# 兼容 macOS 默认 Bash 3.2，零外部第三方依赖
#
# 用法:
#   ./scripts/release-radar.sh status                  # 1秒巡检5大工作树、端口探针、待发版统计与三栏版本篮子
#   ./scripts/release-radar.sh preview [base..head]    # 按 feat/perf/fix/模块 自动汇总待发版账单
#   ./scripts/release-radar.sh sync                    # 安全快进对齐所有无脏改动且无未合入提交的空闲子工作树

set -euo pipefail

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ROOT_DIR="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
cd "$ROOT_DIR"

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RESET=$'\033[0m'
  C_BOLD=$'\033[1m'
  C_DIM=$'\033[2m'
  C_GREEN=$'\033[32m'
  C_YELLOW=$'\033[33m'
  C_RED=$'\033[31m'
  C_BLUE=$'\033[34m'
  C_CYAN=$'\033[36m'
  C_MAGENTA=$'\033[35m'
else
  C_RESET=""
  C_BOLD=""
  C_DIM=""
  C_GREEN=""
  C_YELLOW=""
  C_RED=""
  C_BLUE=""
  C_CYAN=""
  C_MAGENTA=""
fi

latest_tag() {
  git tag --list 'v*' --sort=-version:refname | head -n 1
}

current_code_version() {
  sed -n 's/^[[:space:]]*var[[:space:]]*version[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "${ROOT_DIR}/cmd/mailbox-hub/main.go" | head -n 1
}

next_semver() {
  local ver="${1#v}"
  local bump="$2"
  local major minor patch
  IFS='.' read -r major minor patch <<EOF
${ver:-0.0.0}
EOF
  major="${major:-0}"
  minor="${minor:-0}"
  patch="${patch:-0}"
  case "$bump" in
    major) printf 'v%d.0.0' "$((major + 1))" ;;
    minor) printf 'v%d.%d.0' "$major" "$((minor + 1))" ;;
    *)     printf 'v%d.%d.%d' "$major" "$minor" "$((patch + 1))" ;;
  esac
}

# 根据分支/目录映射专属调试端口 (遵循 AGENTS.md)
worktree_ports() {
  local branch="$1"
  case "$branch" in
    main)             printf '18888:-' ;;
    dev)              printf '18888/18891:5173' ;;
    fix/hotfix|fix/*) printf '18892:5174' ;;
    feat/ui-polish)   printf '18893:5175' ;;
    feat/desktop-app) printf '18894:-' ;;
    feat/mobile-app)  printf '18895:5176' ;;
    *)                printf '-:-' ;;
  esac
}

probe_port_online() {
  local port="$1"
  if [ -z "$port" ] || [ "$port" = "-" ]; then
    return 1
  fi
  curl -fsS --max-time 0.25 "http://127.0.0.1:${port}/api/health" >/dev/null 2>&1 || \
    curl -fsS --max-time 0.25 -o /dev/null "http://127.0.0.1:${port}/" >/dev/null 2>&1
}

format_port_status() {
  local mapping="$1"
  local api_ports="${mapping%%:*}"
  local vite_port="${mapping##*:}"
  local out=""
  local p

  if [ "$api_ports" != "-" ]; then
    IFS='/' read -r p1 p2 <<EOF
$api_ports
EOF
    for p in $p1 ${p2:-}; do
      [ -z "$p" ] && continue
      if probe_port_online "$p"; then
        out="${out}${C_GREEN}●${p}${C_RESET} "
      else
        out="${out}${C_DIM}○${p}${C_RESET} "
      fi
    done
  fi
  if [ "$vite_port" != "-" ]; then
    if probe_port_online "$vite_port"; then
      out="${out}${C_CYAN}●${vite_port}(vite)${C_RESET}"
    else
      out="${out}${C_DIM}○${vite_port}${C_RESET}"
    fi
  fi
  [ -z "$out" ] && out="${C_DIM}-${C_RESET}"
  printf '%s' "${out% }"
}

suggest_bump_for_range() {
  local range="$1"
  local has_feat=0
  local count=0
  local subj
  while IFS= read -r subj; do
    [ -z "$subj" ] && continue
    case "$subj" in
      "chore(release): bump version"*|"chore(formula): sync Homebrew"*) continue ;;
    esac
    count=$((count + 1))
    case "$subj" in
      feat:*|feat\(*) has_feat=1 ;;
    esac
  done <<EOF
$(git log --no-merges --format='%s' "$range" 2>/dev/null || true)
EOF

  if [ "$count" -eq 0 ]; then
    printf 'none:0'
  elif [ "$has_feat" -eq 1 ]; then
    printf 'minor:%d' "$count"
  else
    printf 'patch:%d' "$count"
  fi
}

print_todo_summary() {
  local todo_file="${ROOT_DIR}/TODO.md"
  [ -f "$todo_file" ] || return 0

  printf '\n%s📋 三栏版本篮子速览 (TODO.md)%s\n' "$C_BOLD" "$C_RESET"
  awk -v g="$C_GREEN" -v y="$C_YELLOW" -v c="$C_CYAN" -v d="$C_DIM" -v r="$C_RESET" '
    /^## / {
      if (sec != "") {
        printf "  %-34s  已完成: %s%d%s  |  待办: %s%d%s\n", sec, g, done, r, (open > 0 ? y : d), open, r
      }
      sec = substr($0, 4)
      done = 0
      open = 0
      next
    }
    /^[[:space:]]*-[[:space:]]*\[[xX]\]/ { done++; next }
    /^[[:space:]]*-[[:space:]]*\[[[:space:]]\]/ { open++; next }
    END {
      if (sec != "") {
        printf "  %-34s  已完成: %s%d%s  |  待办: %s%d%s\n", sec, g, done, r, (open > 0 ? y : d), open, r
      }
    }
  ' "$todo_file"
}

cmd_status() {
  local tag code_ver base_ref bump_info bump_kind pending_commits rec_ver
  tag="$(latest_tag)"
  code_ver="$(current_code_version)"
  base_ref="${tag:-main}"

  bump_info="$(suggest_bump_for_range "${base_ref}..dev")"
  bump_kind="${bump_info%%:*}"
  pending_commits="${bump_info##*:}"

  printf '%s==============================================================================%s\n' "$C_DIM" "$C_RESET"
  printf '  🚀 %sMailLite 多工作树与版本班车全局雷达%s\n' "$C_BOLD" "$C_RESET"
  printf '%s==============================================================================%s\n' "$C_DIM" "$C_RESET"
  printf '  当前线上标签 : %s%s%s   (源码锚点: %s)\n' "$C_GREEN" "${tag:-未打标}" "$C_RESET" "${code_ver:-未知}"

  if [ "$pending_commits" -eq 0 ]; then
    printf '  主线待发状态 : %s✓ dev 与 %s 完全对齐（暂无待发版增量提交）%s\n' "$C_GREEN" "$base_ref" "$C_RESET"
  else
    rec_ver="$(next_semver "${tag:-$code_ver}" "$bump_kind")"
    printf '  主线待发状态 : %s⚡ dev 累积 %d 个有效提交待发版%s  ➔  建议下一版本: %s%s (%s)%s\n' \
      "$C_YELLOW" "$pending_commits" "$C_RESET" "$C_BOLD$C_CYAN" "$rec_ver" "$bump_kind" "$C_RESET"
  fi

  printf '\n%s🌿 五大工作树实时态势%s\n' "$C_BOLD" "$C_RESET"
  printf '  %s%-18s %-18s %-14s %-16s %-18s %s%s\n' \
    "$C_DIM" "工作树" "分支" "工作区状态" "相对 dev" "端口探针" "统筹建议" "$C_RESET"
  printf '  %s------------------------------------------------------------------------------------------------------%s\n' "$C_DIM" "$C_RESET"

  local wt_path branch name modified untracked total_dirty lr behind ahead
  local dirty_str rel_str port_str advice

  while IFS= read -r wt_path; do
    [ -z "$wt_path" ] && continue
    name="$(basename "$wt_path")"
    branch="$(git -C "$wt_path" rev-parse --abbrev-ref HEAD 2>/dev/null || printf 'detached')"

    modified="$(git -C "$wt_path" status --porcelain 2>/dev/null | grep -cv '^??' || true)"
    untracked="$(git -C "$wt_path" status --porcelain 2>/dev/null | grep -c '^??' || true)"
    total_dirty=$((modified + untracked))

    lr="$(git -C "$wt_path" rev-list --left-right --count dev...HEAD 2>/dev/null || printf '0\t0')"
    behind="$(printf '%s' "$lr" | awk '{print $1}')"
    ahead="$(printf '%s' "$lr" | awk '{print $2}')"

    if [ "$total_dirty" -eq 0 ]; then
      dirty_str="${C_GREEN}干净 (0)${C_RESET}"
    else
      dirty_str="${C_YELLOW}脏 (${modified}改/${untracked}新)${C_RESET}"
    fi

    if [ "$branch" = "dev" ]; then
      rel_str="${C_CYAN}主集成线${C_RESET}"
    elif [ "$ahead" -eq 0 ] && [ "$behind" -eq 0 ]; then
      rel_str="${C_GREEN}已对齐 (0/0)${C_RESET}"
    elif [ "$ahead" -gt 0 ] && [ "$behind" -eq 0 ]; then
      rel_str="${C_MAGENTA}+${ahead} 待合入${C_RESET}"
    elif [ "$ahead" -eq 0 ] && [ "$behind" -gt 0 ]; then
      rel_str="${C_YELLOW}-${behind} 落后${C_RESET}"
    else
      rel_str="${C_RED}+${ahead} / -${behind} 分叉${C_RESET}"
    fi

    port_str="$(format_port_status "$(worktree_ports "$branch")")"

    if [ "$branch" = "dev" ]; then
      if [ "$total_dirty" -gt 0 ]; then
        advice="${C_YELLOW}请保持 dev 候车室干净，长线功能移步 feat/*${C_RESET}"
      elif [ "$pending_commits" -gt 0 ]; then
        advice="${C_CYAN}可执行 make release-preview 核对发版账单${C_RESET}"
      else
        advice="${C_GREEN}准发版候车室就绪${C_RESET}"
      fi
    else
      if [ "$total_dirty" -eq 0 ] && [ "$ahead" -eq 0 ] && [ "$behind" -gt 0 ]; then
        advice="${C_CYAN}可执行 make wt-sync 一键快进对齐 dev${C_RESET}"
      elif [ "$total_dirty" -gt 0 ] && [ "$behind" -gt 0 ]; then
        advice="${C_YELLOW}⚠️ 先小步 commit 存盘，再 rebase dev 防大冲突${C_RESET}"
      elif [ "$total_dirty" -gt 0 ]; then
        advice="在途开发中（完工后 commit 并审核合入 dev）"
      elif [ "$ahead" -gt 0 ] && [ "$behind" -eq 0 ]; then
        advice="${C_MAGENTA}🚀 已有 ${ahead} 个提交可审核合入 dev${C_RESET}"
      elif [ "$ahead" -gt 0 ] && [ "$behind" -gt 0 ]; then
        advice="${C_RED}⚠️ 建议 git rebase dev 消解分叉后再合入${C_RESET}"
      else
        advice="${C_DIM}空闲待命${C_RESET}"
      fi
    fi

    printf '  %-18s %-18s %-23s %-25s %-27s %s\n' \
      "$name" "$branch" "$dirty_str" "$rel_str" "$port_str" "$advice"
  done <<EOF
$(git worktree list --porcelain | sed -n 's/^worktree //p')
EOF

  print_todo_summary

  printf '\n%s💡 快捷指令:%s  %smake release-preview%s (待发版账单) | %smake wt-sync%s (对齐空闲工作树) | %smake cockpit%s (可视化驾驶舱)\n' \
    "$C_DIM" "$C_RESET" "$C_CYAN" "$C_RESET" "$C_CYAN" "$C_RESET" "$C_CYAN" "$C_RESET"
}

cmd_preview() {
  local tag default_base range
  tag="$(latest_tag)"
  default_base="${tag:-main}"
  range="${1:-${RANGE:-${default_base}..dev}}"

  printf '%s==============================================================================%s\n' "$C_DIM" "$C_RESET"
  printf '  📦 %sMailLite 版本增量分拣账单%s   区间: %s%s%s\n' "$C_BOLD" "$C_RESET" "$C_CYAN" "$range" "$C_RESET"
  printf '%s==============================================================================%s\n' "$C_DIM" "$C_RESET"

  local feat_list="" perf_list="" fix_list="" other_list=""
  local feat_n=0 perf_n=0 fix_n=0 other_n=0
  local line sha subj

  while IFS= read -r line; do
    [ -z "$line" ] && continue
    sha="${line%%|*}"
    subj="${line#*|}"
    case "$subj" in
      "chore(release): bump version"*|"chore(formula): sync Homebrew"*) continue ;;
    esac

    case "$subj" in
      feat:*|feat\(*)
        feat_n=$((feat_n + 1))
        feat_list="${feat_list}  ${C_GREEN}•${C_RESET} ${C_DIM}${sha}${C_RESET} ${subj}"$'\n'
        ;;
      perf:*|perf\(*|refactor:*|refactor\(*|style:*|style\(*)
        perf_n=$((perf_n + 1))
        perf_list="${perf_list}  ${C_CYAN}•${C_RESET} ${C_DIM}${sha}${C_RESET} ${subj}"$'\n'
        ;;
      fix:*|fix\(*|sec:*|security:*|security\(*)
        fix_n=$((fix_n + 1))
        fix_list="${fix_list}  ${C_YELLOW}•${C_RESET} ${C_DIM}${sha}${C_RESET} ${subj}"$'\n'
        ;;
      *)
        other_n=$((other_n + 1))
        other_list="${other_list}  ${C_DIM}• ${sha} ${subj}${C_RESET}"$'\n'
        ;;
    esac
  done <<EOF
$(git log --no-merges --format='%h|%s' "$range" 2>/dev/null || true)
EOF

  local total_n=$((feat_n + perf_n + fix_n + other_n))

  if [ "$total_n" -eq 0 ]; then
    printf '\n  %s✓ 当前区间 (%s) 暂无待发版提交。%s\n' "$C_GREEN" "$range" "$C_RESET"

    # 贴心检查各子工作树是否有在途未合入工作
    printf '\n%s🔭 子工作树在途孵化扫描（尚未合入 dev）:%s\n' "$C_BOLD" "$C_RESET"
    local wt_path branch name dirty ahead has_inflight=0
    while IFS= read -r wt_path; do
      [ -z "$wt_path" ] && continue
      branch="$(git -C "$wt_path" rev-parse --abbrev-ref HEAD 2>/dev/null || printf '')"
      [ "$branch" = "dev" ] && continue
      name="$(basename "$wt_path")"
      dirty="$(git -C "$wt_path" status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
      ahead="$(git -C "$wt_path" rev-list --count dev..HEAD 2>/dev/null || printf '0')"
      if [ "$dirty" -gt 0 ] || [ "$ahead" -gt 0 ]; then
        has_inflight=1
        printf '  • %-18s [%s]: %s%s 个未合入提交, %s 处未提交文件改动%s\n' \
          "$name" "$branch" "$C_YELLOW" "$ahead" "$dirty" "$C_RESET"
      fi
    done <<EOF
$(git worktree list --porcelain | sed -n 's/^worktree //p')
EOF
    if [ "$has_inflight" -eq 0 ]; then
      printf '  %s所有子工作树均无积压改动。%s\n' "$C_DIM" "$C_RESET"
    fi
    printf '\n  %s提示: 想回顾上一版账单效果可运行:%s make release-preview RANGE=v1.2.1..v1.2.2\n' "$C_DIM" "$C_RESET"
    return 0
  fi

  local bump_type="patch"
  [ "$feat_n" -gt 0 ] && bump_type="minor"
  local base_tag="${range%%..*}"
  local rec_next=""
  case "$base_tag" in
    v*.*.*) rec_next=" ➔ 建议版本号: $(next_semver "$base_tag" "$bump_type") (${bump_type})" ;;
  esac

  printf '\n  📊 有效提交总计: %s%d%s  (✨ 新功能 %d | ⚡ 优化重构 %d | 🐛 修复加固 %d | 🔧 工程杂项 %d)%s%s%s\n' \
    "$C_BOLD" "$total_n" "$C_RESET" "$feat_n" "$perf_n" "$fix_n" "$other_n" "$C_CYAN" "$rec_next" "$C_RESET"

  if [ "$feat_n" -gt 0 ]; then
    printf '\n%s✨ 已添加的新功能 (Features · %d)%s\n%s' "$C_BOLD$C_GREEN" "$feat_n" "$C_RESET" "$feat_list"
  fi
  if [ "$perf_n" -gt 0 ]; then
    printf '\n%s⚡ 体验优化与重构 (Enhancements · %d)%s\n%s' "$C_BOLD$C_CYAN" "$perf_n" "$C_RESET" "$perf_list"
  fi
  if [ "$fix_n" -gt 0 ]; then
    printf '\n%s🐛 已修复的 Bug 与安全加固 (Fixes & Security · %d)%s\n%s' "$C_BOLD$C_YELLOW" "$fix_n" "$C_RESET" "$fix_list"
  fi
  if [ "$other_n" -gt 0 ]; then
    printf '\n%s🔧 构建与杂项 (Chores · %d)%s\n%s' "$C_BOLD" "$other_n" "$C_RESET" "$other_list"
  fi

  printf '\n%s🗂️ 已修改的模块分布 (Changed Modules)%s\n' "$C_BOLD" "$C_RESET"
  git diff --numstat "$range" 2>/dev/null | awk -v c="$C_CYAN" -v g="$C_GREEN" -v r="$C_RED" -v z="$C_RESET" '
    {
      add = ($1 == "-" ? 0 : $1 + 0)
      del = ($2 == "-" ? 0 : $2 + 0)
      f = $3
      if (f ~ /^web\//) mod = "前端界面 (web/)"
      else if (f ~ /^internal\/mail\//) mod = "IMAP 邮件引擎 (internal/mail/)"
      else if (f ~ /^internal\/(server|auth)\//) mod = "HTTP 路由与鉴权 (internal/server,auth/)"
      else if (f ~ /^internal\/store\//) mod = "SQLite 存储层 (internal/store/)"
      else if (f ~ /^internal\/(notify|translate|updater)\//) mod = "外联特性 Full (notify/translate/updater)"
      else if (f ~ /^desktop\//) mod = "桌面客户端 (desktop/)"
      else if (f ~ /^mobile\//) mod = "移动客户端 (mobile/)"
      else if (f ~ /^cmd\//) mod = "CLI 入口 (cmd/)"
      else mod = "构建配置与文档 (root/scripts/docs)"

      files[mod]++
      adds[mod] += add
      dels[mod] += del
      total_f++
      total_a += add
      total_d += del
    }
    END {
      for (m in files) {
        printf "  %-42s %s%3d%s 个文件   %s+%d%s / %s-%d%s\n", m, c, files[m], z, g, adds[m], z, r, dels[m], z
      }
      if (total_f > 0) {
        printf "  ----------------------------------------------------------------------\n"
        printf "  %-42s %3d 个文件   %s+%d%s / %s-%d%s\n", "合计变更", total_f, g, total_a, z, r, total_d, z
      }
    }
  '

  local unrel_lines
  unrel_lines="$(./scripts/extract-release-notes.sh Unreleased 2>/dev/null | grep -v '<details>' | wc -l | tr -d ' ' || printf '0')"
  printf '\n%s📝 发版就绪检查:%s\n' "$C_BOLD" "$C_RESET"
  if [ "${unrel_lines:-0}" -le 12 ]; then
    printf '  • CHANGELOG.md [Unreleased]: %s尚未填写双语更新说明%s（发版前请根据上方清单补齐，再执行 make bump V=%s）\n' \
      "$C_YELLOW" "$C_RESET" "$bump_type"
  else
    printf '  • CHANGELOG.md [Unreleased]: %s✓ 已检测到待发版更新日志草稿%s\n' "$C_GREEN" "$C_RESET"
  fi
  if [ -x "${ROOT_DIR}/scripts/check-doc-tone.sh" ]; then
    if "${ROOT_DIR}/scripts/check-doc-tone.sh" >/dev/null 2>&1; then
      printf '  • 对外文档与日志去 AI 味体检: %s✓ 通过 (make doc-check)%s\n' "$C_GREEN" "$C_RESET"
    else
      printf '  • 对外文档与日志去 AI 味体检: %s⚠️ 存在浮夸词/装饰 Emoji/超长句，请运行 make doc-check 查看详情%s\n' "$C_YELLOW" "$C_RESET"
    fi
  fi
}

cmd_sync() {
  printf '%s🔄 开始扫描并快进对齐空闲子工作树 -> dev ...%s\n' "$C_BOLD" "$C_RESET"
  local wt_path branch name dirty lr behind ahead synced=0 skipped=0

  while IFS= read -r wt_path; do
    [ -z "$wt_path" ] && continue
    name="$(basename "$wt_path")"
    branch="$(git -C "$wt_path" rev-parse --abbrev-ref HEAD 2>/dev/null || printf 'detached')"
    [ "$branch" = "dev" ] && continue

    dirty="$(git -C "$wt_path" status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
    lr="$(git -C "$wt_path" rev-list --left-right --count dev...HEAD 2>/dev/null || printf '0\t0')"
    behind="$(printf '%s' "$lr" | awk '{print $1}')"
    ahead="$(printf '%s' "$lr" | awk '{print $2}')"

    if [ "$dirty" -gt 0 ]; then
      printf '  %s[跳过保护]%s %-18s (%s): 存在 %d 处未提交改动，绝不自动覆盖\n' "$C_YELLOW" "$C_RESET" "$name" "$branch" "$dirty"
      skipped=$((skipped + 1))
    elif [ "$ahead" -gt 0 ]; then
      printf '  %s[跳过保护]%s %-18s (%s): 存在 %d 个未合入 dev 的独立提交，请审核合入或手动 rebase\n' "$C_YELLOW" "$C_RESET" "$name" "$branch" "$ahead"
      skipped=$((skipped + 1))
    elif [ "$behind" -eq 0 ]; then
      printf '  %s[已对齐]%s   %-18s (%s): 已与最新 dev 保持一致\n' "$C_GREEN" "$C_RESET" "$name" "$branch"
    else
      if git -C "$wt_path" merge --ff-only dev >/dev/null 2>&1; then
        printf '  %s[同步成功]%s %-18s (%s): 已安全快进 +%d 个提交对齐至 dev\n' "$C_GREEN" "$C_RESET" "$name" "$branch" "$behind"
        synced=$((synced + 1))
      else
        printf '  %s[需手动处理]%s %-18s (%s): 无法纯快进，请检查历史分叉\n' "$C_RED" "$C_RESET" "$name" "$branch"
        skipped=$((skipped + 1))
      fi
    fi
  done <<EOF
$(git worktree list --porcelain | sed -n 's/^worktree //p')
EOF

  printf '\n%s完成:%s 本次自动快进对齐 %d 个工作树，保护性跳过 %d 个在途工作树。\n' "$C_BOLD" "$C_RESET" "$synced" "$skipped"
}

ACTION="${1:-status}"
shift || true

case "$ACTION" in
  status)          cmd_status "$@" ;;
  preview|notes)   cmd_preview "$@" ;;
  sync|wt-sync)    cmd_sync "$@" ;;
  *)
    printf 'Usage: %s {status|preview [range]|sync}\n' "$0" >&2
    exit 1
    ;;
esac
