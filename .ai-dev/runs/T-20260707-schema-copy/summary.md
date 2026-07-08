# Summary — T-20260707-schema-copy

## 任务
表结构（📐 结构 标签页）字段名无法用鼠标选中复制 → 修复为可选中复制。

## 根因
`src/index.css` 的 `body` 全局 `user-select: none`（禁止 UI chrome 选中）。可选中区域需显式用 `user-select: text` 恢复，但 `.schema-table` 规则块缺失该声明，字段名继承了 `none`。

## 改动文件
- `src/index.css`（+2/-0）：在 `.schema-table th, .schema-table td` 规则块内追加
  ```css
  user-select: text;
  -webkit-user-select: text;
  ```

改动限定单文件，落在 `.codexallow` 的 `src/**` 内。未触碰 `src/App.tsx`、Rust 后端、数据模型或依赖。

## 验证证据
- Codex 执行时 `npm run build`（tsc + vite build）通过。
- 项目质量门 `make verify` 通过（见 `gate.log`）：
  - 前端类型检查 + 构建 ✓
  - Rust 编译 ✓ / Rust 测试 ✓（0 个）
  - git diff --check ✓
  - decisions-gate ✓（0 条）
  - 建议项：clippy ✓；fmt 未通过（既有状态，非本次引入，非阻断）

## codex-guard 标志
`FLAGS: preexisting-dirty uncommitted(9 files) out-of-bounds: .ai-dev/... .claude/... CLAUDE.md Makefile scripts/...`

- `out-of-bounds` 列出的均为 at-handoff / at-gate 两步生成的工作流脚手架文件，**非本任务代码改动**，且属预存未提交项（preexisting-dirty）。
- 本任务唯一代码改动 `src/index.css` 在 `.codexallow` 范围内，无阻断性违规。

## 剩余风险
- 无功能性风险。纯 CSS，恢复文本选中不影响布局与交互。
- 未做真机手动验证（Tauri dev 未启动）；构建通过 + CSS 语义明确，风险极低。若需可 `npm run tauri dev` 目视确认字段名可选中。

## 状态
✅ 完成（FAST / at-codex）。改动未提交，等待用户决定提交时机。
