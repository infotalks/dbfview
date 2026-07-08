# T-20260707-schema-copy

## 用户请求
表结构（📐 结构 标签页）字段名应可复制。现在鼠标不能选中字段名，无法复制。

## 上下文
- 分支: main
- base commit: 8a8a647
- git status: 见下方 run 记录（初始为 at-handoff/at-gate 新增的未跟踪文件）

## 根因分析
- `src/index.css` 中 `body` 设了全局 `user-select: none`（index.css:69-70），用于禁止 UI chrome 的文本选中。
- 需要可选中的区域（数据单元格、SQL、状态栏等）都显式用 `user-select: text` 恢复（405/531/665/881 行）。
- `SchemaView` 渲染的 `.schema-table`（index.css:465 起）**没有**恢复 `user-select: text`，因此字段名及其它单元格继承了 `none`，无法用鼠标选中复制。

## 修复范围
- 单文件 CSS 改动：`src/index.css`
- 给 `.schema-table th, .schema-table td`（或 `.schema-table`）恢复 `user-select: text; -webkit-user-select: text;`
- 不改动组件逻辑、不改数据模型、不涉及 Rust 后端。FAST 档。

## git status (run 开始时)
```
?? .ai-dev/
?? .claude/
?? .codexallow
?? CLAUDE.md
?? Makefile
?? scripts/
```
