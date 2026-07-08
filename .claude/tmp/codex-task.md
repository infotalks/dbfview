# 任务: 让表结构字段名可选中复制

## 背景
DBFView 的「📐 结构」标签页由 `SchemaView` 组件渲染，输出 `.schema-table` 表格，其中第二列是字段名（`<td style="font-family: monospace">{col.name}</td>`）。

用户反馈：鼠标无法选中字段名，无法复制。

## 根因（已定位，勿改动）
`src/index.css` 里 `body` 全局设了 `user-select: none` / `-webkit-user-select: none`。项目其它可选区域都显式用 `user-select: text` 恢复，但 `.schema-table` 没有，导致字段名继承 `none`。

## 要求的改动（仅此一处）
在 `src/index.css` 的 `.schema-table th, .schema-table td` 规则块（约 471 行）内，追加两行以恢复文本选中：

```css
.schema-table th,
.schema-table td {
  border: 1px solid var(--border);
  padding: 5px 10px;
  text-align: left;
  user-select: text;
  -webkit-user-select: text;
}
```

## 约束
- 只改 `src/index.css` 一个文件。
- 不改 `src/App.tsx`、不改任何 Rust 代码、不改数据模型。
- 不引入新依赖。
- 保持现有其它样式不变。

## 验收
- 「📐 结构」标签页中，字段名及其它单元格文本可用鼠标选中并复制。
- `npm run build` 通过（tsc + vite build）。
- 不破坏既有质量门。
