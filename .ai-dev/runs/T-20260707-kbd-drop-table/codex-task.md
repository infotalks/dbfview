task_id: T-20260707-kbd-drop-table

# 任务: 数据库表删除支持键盘（Delete / Backspace）

## Goal
在 DBFView 前端，侧边栏选中某张表后，按 **Delete 或 Backspace** 弹出**现有**删除确认弹窗
（`DropConfirmModal`），**不直接删除**，仍需在弹窗里点「确认删除」。

## Context（`src/App.tsx`）
- `App` 组件持有：`activeTable: string | null`（当前选中表）、modal 状态
  `dropModal` / `renameModal` / `exportModal` / `reEncodeModal`，以及 `setDropModal`。
- 现有删除链路：`setDropModal(true)` → `DropConfirmModal`（tableName=activeTable）
  → `handleDrop` → `invoke("drop_table")`。
- 侧边栏表项 `.table-item` 点击设置 `activeTable`。
- 组件内已有其它 `useEffect`（如 onDragDropEvent、loadTables）。
- 当前文件**不含** `"Delete"` / `"Backspace"` 这两个 KeyboardEvent.key 字符串。

## 要求的改动（仅 `src/App.tsx`，加一个 useEffect 全局 keydown 监听）
在 `App` 组件内新增一个 `useEffect`，注册 `document.addEventListener("keydown", handler)`，
并在卸载时 `removeEventListener`。handler 逻辑：

1. **护栏优先（D-0002）**：若满足任一，直接 return，不做任何事：
   - 焦点在可编辑元素：判断 `document.activeElement`（或 `e.target`）的 `tagName` 为
     `INPUT` / `TEXTAREA` / `SELECT`，或其 `isContentEditable` 为真。
   - 任一 modal 打开：`dropModal || renameModal || exportModal || reEncodeModal`。
2. 若 `e.key` 不是 `"Delete"` 也不是 `"Backspace"` → return。
3. 若 `activeTable` 为空（null）→ return（静默）。
4. 否则：`e.preventDefault()` 后 `setDropModal(true)`（**只开确认弹窗，D-0001**）。

useEffect 依赖数组需包含用到的状态：
`activeTable, dropModal, renameModal, exportModal, reEncodeModal`（setDropModal 稳定可省）。

## 约束（不可违反的已批准架构决策）
- **D-0001**：键盘删除只能 `setDropModal(true)`；键盘 handler 中**不得**直接
  `invoke("drop_table")` 或直接调用 `handleDrop`。必须经确认弹窗。
- **D-0002**：keydown handler 开头必须有焦点/弹窗护栏（见上第 1 点）。
- 只改 `src/App.tsx`。不改 Rust（`src-tauri/**`）、不改数据模型、不加依赖。

## 验收
1. 有选中表时，按 Delete 或 Backspace 打开 DropConfirmModal。
2. 焦点在输入框/文本域时按 Backspace/Delete 不触发删表（能正常删字）。
3. 已有 modal 打开时按 Delete/Backspace 不叠开删表框。
4. 无选中表时按键无操作。
5. `npm run build`（tsc + vite build）通过。
6. `bash scripts/decisions-gate.sh` 的 D-0001/D-0002 两条机检通过。
