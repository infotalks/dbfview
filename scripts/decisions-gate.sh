#!/usr/bin/env bash
#
# decisions-gate —— 把"可机检的架构决策"变成确定性检查，作为质量门的一部分。
#
# 用法(在项目 scripts/quality-gate.sh 里加一行):
#     bash scripts/decisions-gate.sh || exit 1
#
# 工作方式:
#   遍历 .ai-dev/decisions/D-*.md 中 status=active 且 checkable=true 的决策,
#   对每条按其 check_id 调用同名检查函数 dgate__<check_id>。
#   - 函数返回非 0 → 该决策被违反, 整个门失败, 并打印是哪条 (D-id / check_id)。
#   - 决策标了 checkable=true 但没有对应函数 → 默认失败，避免假安全感。
#     如确需临时放行，可设置 AT_DECISIONS_GATE_ALLOW_MISSING=1。
#
# 新增一条机检决策时:
#   1) 在 .ai-dev/decisions/ 里写决策记录, checkable: true, check_id: <名字>
#   2) 在本文件下方 CHECKS 区加一个 dgate__<名字>() 函数, 违反则 return 1
#   3) 跑 at-decisions-sync 让它进 index.json / CLAUDE.md
#
# 兼容 macOS bash 3.2 / BSD 工具。
set -eu

DEC_DIR=".ai-dev/decisions"

fm() { # fm <file> <key>
  awk -v k="$2" '
    NR==1 && $0=="---" { infm=1; next }
    infm && $0=="---" { exit }
    infm {
      i=index($0,":"); if(i<=0) next
      key=substr($0,1,i-1); val=substr($0,i+1)
      gsub(/^[ \t]+|[ \t]+$/,"",key); gsub(/^[ \t]+|[ \t]+$/,"",val)
      if(key==k){ print val; exit }
    }' "$1"
}

# ─────────────────────────── CHECKS 区 ───────────────────────────
# 每个 check_id 对应一个 dgate__<check_id> 函数。违反 return 1，否则 return 0。
# 下面是随决策模板附带的示例检查。真实项目按需增删。

# D-0001 / no-direct-mongo-in-cache:
#   缓存层(src/cache/**)不得直接 import/require mongo 客户端。
dgate__no-direct-mongo-in-cache() {
  local dir="src/cache"
  [ -d "$dir" ] || return 0
  local hit
  hit="$(mktemp)"
  if grep -RInE "(require\(['\"]mongo|from ['\"]mongo|import .*mongo)" "$dir" >"$hit" 2>/dev/null; then
    echo "  违反: 缓存层直接引用了 mongo —"
    sed 's/^/    /' "$hit"
    rm -f "$hit"
    return 1
  fi
  rm -f "$hit"
  return 0
}

# ── 键盘删除功能探针 ──
# src/App.tsx 是否已实现"按 Delete/Backspace 触发删表"(以 KeyboardEvent.key 字符串为标志)。
# 功能未落地时,下面两条检查 vacuously 通过,不让质量门提前变红;
# 功能一旦落地,即强制校验 confirm 走向(D-0001)与焦点护栏(D-0002)。
_kbd_delete_feature_present() {
  [ -f src/App.tsx ] || return 1
  grep -qE '"(Delete|Backspace)"' src/App.tsx
}

# D-0001 / kbd-delete-goes-through-confirm:
#   键盘删除只能打开二次确认弹窗,不得在键盘路径直接调用 drop_table。
dgate__kbd-delete-goes-through-confirm() {
  _kbd_delete_feature_present || return 0
  if ! grep -q "setDropModal(" src/App.tsx; then
    echo "  违反: 已有 Delete/Backspace 键处理,但未见 setDropModal( —— 键盘删除必须经确认弹窗。"
    return 1
  fi
  return 0
}

# D-0002 / kbd-delete-has-focus-guard:
#   全局删除键监听必须带焦点/弹窗护栏,防止在输入框内(尤其 Backspace)误触发。
dgate__kbd-delete-has-focus-guard() {
  _kbd_delete_feature_present || return 0
  if grep -q "isContentEditable" src/App.tsx; then return 0; fi
  if grep -q "tagName" src/App.tsx && grep -qE "INPUT|TEXTAREA|SELECT" src/App.tsx; then return 0; fi
  echo "  违反: 已有 Delete/Backspace 键处理,但未见焦点护栏(tagName/isContentEditable 判断) —— 可能在输入框内误触发删表。"
  return 1
}

# ─────────────────────────── 运行器 ───────────────────────────
[ -d "$DEC_DIR" ] || { echo "decisions-gate: 无 $DEC_DIR ，跳过。"; exit 0; }

fail=0; checked=0
for f in "$DEC_DIR"/D-*.md; do
  [ -e "$f" ] || continue
  [ "$(fm "$f" status)" = "active" ] || continue
  [ "$(fm "$f" checkable)" = "true" ] || continue
  cid="$(fm "$f" check_id)"; did="$(fm "$f" id)"
  [ -n "$cid" ] && [ "$cid" != "-" ] || continue

  if command -v "dgate__$cid" >/dev/null 2>&1 || type "dgate__$cid" >/dev/null 2>&1; then
    checked=$((checked+1))
    if ! "dgate__$cid"; then
      echo "决策门失败: $did ($cid)"
      fail=1
    fi
  else
    echo "决策门失败: $did 标了 checkable 但缺少 dgate__$cid，检查未实现。" >&2
    echo "  若需临时放行，设置 AT_DECISIONS_GATE_ALLOW_MISSING=1。" >&2
    if [ "${AT_DECISIONS_GATE_ALLOW_MISSING:-0}" = "1" ]; then
      echo "  已按 AT_DECISIONS_GATE_ALLOW_MISSING=1 临时放行。"
    else
      fail=1
    fi
  fi
done

if [ "$fail" -ne 0 ]; then
  echo "decisions-gate: 有决策被违反。"
  exit 1
fi
echo "decisions-gate: $checked 条决策检查通过。"
exit 0
