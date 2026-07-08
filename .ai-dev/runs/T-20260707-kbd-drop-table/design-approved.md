---
task_id: T-20260707-kbd-drop-table
tier: HEAVY
approved_at: 2026-07-07
approved_by: human
arch_change: true
decisions: D-0001, D-0002
---

# 架构批准 — 表删除的键盘触发

用户于 2026-07-07 逐条批准（"确认"）以下决策，授权进入 at-loop 实现：

- D-0001 破坏性删除的键盘触发必须经二次确认（checkable: kbd-delete-goes-through-confirm）
- D-0002 全局删除键监听必须带焦点与弹窗护栏（checkable: kbd-delete-has-focus-guard）

## 已批准方案要点
- 侧边栏选中表后，按 Delete 或 Backspace 打开现有 `DropConfirmModal`，不直接删除。
- 全局 keydown 监听，命中即 `setDropModal(true)`。
- 护栏：焦点在可编辑元素（input/textarea/select/contenteditable）或任一 modal 打开时不触发；`activeTable == null` 时静默忽略。
- 单文件 `src/App.tsx`，不动 Rust 后端与数据模型。
