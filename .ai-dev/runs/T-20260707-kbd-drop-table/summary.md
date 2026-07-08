# Summary — T-20260707-kbd-drop-table

## 任务
数据库表删除支持键盘：侧边栏选中表后按 Delete / Backspace 弹出现有删除确认弹窗（不直接删）。

## 档位与门
HEAVY → at-design（人工批准 D-0001/D-0002）→ at-loop-preflight 通过 → Codex 实现 → 质量门通过。

## 改动文件
- `src/App.tsx`（+22/-0）：`App` 组件内新增全局 `keydown` `useEffect`。
  - 护栏（D-0002）：焦点在 INPUT/TEXTAREA/SELECT/contentEditable，或任一 modal
    （dropModal/renameModal/exportModal/reEncodeModal）打开时直接 return。
  - 仅响应 `"Delete"` / `"Backspace"`；`activeTable` 为空时静默 return。
  - 命中即 `e.preventDefault()` + `setDropModal(true)`（D-0001：只开确认弹窗，不直接删）。
  - 依赖数组：[activeTable, dropModal, renameModal, exportModal, reEncodeModal]，卸载时移除监听。

Codex 唯一产品改动即 src/App.tsx，落在 `.codexallow` 的 `src/**` 内。未动 Rust / 数据模型 / 依赖。

## 已批准架构决策落地
- D-0001 破坏性删除的键盘触发必须经二次确认 → 机检 `kbd-delete-goes-through-confirm` ✅
- D-0002 全局删除键监听必须带焦点与弹窗护栏 → 机检 `kbd-delete-has-focus-guard` ✅
两条已写入 `.ai-dev/decisions/`、同步进 CLAUDE.md 受管块、落成 `scripts/decisions-gate.sh` 检查。

## 验证证据（gate.log）
`make verify` 通过：
- 前端 tsc + vite build ✓
- Rust 编译 ✓ / 测试 ✓（0 个）
- git diff --check ✓
- decisions-gate：2 条机检通过 ✓
- 建议项：clippy ✓；fmt 未通过（既有状态，非本次引入，非阻断）

## codex-guard 标志
`out-of-bounds` 列出的均为 at-design 阶段 Claude 创建的工作流文件（决策/runs/CLAUDE.md/scripts/.claude），
非 Codex 产品代码；属 preexisting-dirty。无阻断性违规。

## 剩余风险
- 未做真机 GUI 手动验证（Tauri dev 未启动，为 GUI 桌面应用）。构建通过 + 决策机检 + 代码核验，
  逻辑直接，风险低。如需目视确认：`npm run tauri dev`，选中表后分别在「空白处 / 输入框内」按 Backspace 对比。
- Backspace 在非编辑上下文被 preventDefault：Tauri 内无浏览器后退语义，无副作用。

## 状态
✅ done（HEAVY 全链路：at-design → at-loop）。改动未提交，等待用户决定提交时机。
