#!/usr/bin/env bash
#
# quality-gate —— DBFView (Tauri: React+TS+Vite 前端 / Rust 后端) 的确定性验证门。
#
# 目的: AI 编码产出以"证据"判定，而非模型自述。任一硬性检查失败则整体失败。
#
# 用法:
#     bash scripts/quality-gate.sh
#   或
#     make verify
#
# 硬性门(失败即 exit 1):
#   1) 前端类型检查 + 构建:  npm run build   (tsc --noEmit && vite build)
#   2) Rust 编译:            cargo build     (src-tauri)
#   3) Rust 测试:            cargo test      (src-tauri)
#   4) git diff --check:     空白错误 / 冲突标记
#   5) decisions-gate:       已批准的架构决策机检
#
# 建议项(仅告警，不阻断门): cargo fmt --check、cargo clippy
#   —— 当前仓库 Rust 代码尚未 rustfmt 化、clippy 有若干 lint 建议，
#      故不作硬性要求，避免"出生即红"。清理后可自行升级为硬性门。
#
# 兼容 macOS bash 3.2 / BSD 工具。
set -u

# 切到仓库根目录 (本脚本位于 <root>/scripts/)
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

TAURI_DIR="src-tauri"

# ── 输出辅助 (无 tty 时降级为纯文本) ─────────────────────────────
if [ -t 1 ]; then
  C_RED=$'\033[31m'; C_GRN=$'\033[32m'; C_YEL=$'\033[33m'; C_BLU=$'\033[34m'; C_RST=$'\033[0m'
else
  C_RED=; C_GRN=; C_YEL=; C_BLU=; C_RST=
fi

fail=0
step() { printf '\n%s==> %s%s\n' "$C_BLU" "$1" "$C_RST"; }
ok()   { printf '%s  ✓ %s%s\n' "$C_GRN" "$1" "$C_RST"; }
bad()  { printf '%s  ✗ %s%s\n' "$C_RED" "$1" "$C_RST"; fail=1; }
warn() { printf '%s  ! %s%s\n' "$C_YEL" "$1" "$C_RST"; }

run_hard() { # run_hard <描述> <命令...>
  local desc="$1"; shift
  step "$desc"
  if "$@"; then ok "$desc"; else bad "$desc 失败"; fi
}

# ── 前置依赖 ────────────────────────────────────────────────────
if [ ! -d node_modules ]; then
  step "安装前端依赖 (node_modules 缺失)"
  if [ -f package-lock.json ]; then npm ci || bad "npm ci 失败"; else npm install || bad "npm install 失败"; fi
fi

# ── 1. 前端: 类型检查 + 构建 ────────────────────────────────────
run_hard "前端类型检查 + 构建 (npm run build)" npm run build

# ── 2. Rust: 编译 ───────────────────────────────────────────────
run_hard "Rust 编译 (cargo build)" cargo build --manifest-path "$TAURI_DIR/Cargo.toml"

# ── 3. Rust: 测试 ───────────────────────────────────────────────
run_hard "Rust 测试 (cargo test)" cargo test --manifest-path "$TAURI_DIR/Cargo.toml"

# ── 4. git diff --check: 空白错误 / 冲突标记 ────────────────────
run_hard "git diff --check (空白/冲突标记)" git diff --check

# ── 建议项 (非阻断): fmt / clippy ───────────────────────────────
step "建议项: Rust 格式与 clippy (仅告警，不阻断)"
if cargo fmt --manifest-path "$TAURI_DIR/Cargo.toml" --check >/dev/null 2>&1; then
  ok "cargo fmt --check"
else
  warn "cargo fmt --check 未通过 —— 运行 'cargo fmt --manifest-path $TAURI_DIR/Cargo.toml' 可修复"
fi
if cargo clippy --manifest-path "$TAURI_DIR/Cargo.toml" >/dev/null 2>&1; then
  ok "cargo clippy (无错误)"
else
  warn "cargo clippy 报告了错误/警告 —— 运行 'cargo clippy --manifest-path $TAURI_DIR/Cargo.toml' 查看"
fi

# ── 5. 架构决策门 ───────────────────────────────────────────────
step "架构决策门 (decisions-gate)"
bash scripts/decisions-gate.sh || fail=1

# ── 汇总 ────────────────────────────────────────────────────────
printf '\n'
if [ "$fail" -ne 0 ]; then
  printf '%s质量门失败。请修复上述硬性检查后重试。%s\n' "$C_RED" "$C_RST"
  exit 1
fi
printf '%s质量门通过。%s\n' "$C_GRN" "$C_RST"
exit 0
