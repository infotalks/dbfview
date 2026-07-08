# T-20260707-kbd-drop-table

task_id: T-20260707-kbd-drop-table
tier: HEAVY
分支: main
base commit: 6988196

## Goal
侧边栏选中某张表后，按 Delete 或 Backspace 弹出现有删除确认弹窗（`DropConfirmModal`），
不直接删除，仍需在弹窗里点「确认删除」。

## Context
- 前端 React（`src/App.tsx`），Tauri 应用。
- 现有链路：工具栏「✕ 删除」/ 右键菜单「删除」→ `setDropModal(true)` → `DropConfirmModal` → `handleDrop` → `invoke("drop_table")`。
- 选中态由 `activeTable: string | null` 表示；侧边栏表项 `.table-item` 点击设置 `activeTable`。
- 已有 modal 状态：`dropModal` / `renameModal` / `exportModal` / `reEncodeModal`。
- 当前 `src/App.tsx` 不含 `"Delete"`/`"Backspace"` KeyboardEvent.key 字符串。

## Approved architecture decisions（不可违反）
- D-0001 破坏性删除的键盘触发必须经二次确认：Delete/Backspace 只 `setDropModal(true)`，
  键盘路径不得直接 `invoke("drop_table")`。（机检 kbd-delete-goes-through-confirm）
- D-0002 全局删除键监听必须带焦点与弹窗护栏：焦点在可编辑元素
  （input/textarea/select/contenteditable）或任一 modal 打开时不触发。（机检 kbd-delete-has-focus-guard）

## Allowed files
- src/**

## Forbidden files
- src-tauri/**（Rust 后端不改）
- CLAUDE.md, .codexallow, .ai-dev/**, scripts/**（工作流/决策文件）

## Acceptance criteria
1. 侧边栏有选中表（activeTable 非空）时，按 Delete 或 Backspace 打开 DropConfirmModal。
2. 焦点在 input/textarea/select/contenteditable 时，按 Backspace/Delete **不**触发删表（正常编辑文本）。
3. 任一 modal 已打开时，按 Delete/Backspace 不再叠开删表框。
4. activeTable 为空时按键静默无操作。
5. 键盘路径不直接调用 drop_table；仍走确认弹窗。
6. `make verify` 通过（含 decisions-gate 的 D-0001/D-0002 两条机检）。

## Tests to run
- make verify（tsc+vite build、cargo build/test、git diff --check、decisions-gate）

## Stop conditions
- 超出 src/** 范围、需要改 Rust 或数据模型 → 停止上报。
- 3 轮返修仍不过 → 停止上报。
