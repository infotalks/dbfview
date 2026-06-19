# DBFView

**Mac 上好用的 DBF 文件查看与编辑工具**，原生支持 GBK/GB18030 中文编码，彻底告别乱码。

[English](README.md) | 中文文档

![Platform](https://img.shields.io/badge/platform-macOS-lightgrey)
![License](https://img.shields.io/badge/license-MIT-blue)
![Stack](https://img.shields.io/badge/stack-Tauri%20%2B%20Rust%20%2B%20React-orange)

---

## 背景与痛点

DBF（dBASE）格式至今仍大量活跃于政务系统、财务软件、工商数据、地理信息等场景。然而在 Mac 上打开这类文件，长期面临两个困境：

- **没有趁手的工具**：Windows 上尚有各种 DBF 浏览器，Mac 上几乎是空白。LibreOffice 可以打开，但操作笨重，不支持 SQL 查询。
- **中文必然乱码**：国内 DBF 文件绝大多数以 GBK/GB2312 编码存储，Mac 上的通用工具默认按 UTF-8 读取，汉字全变问号或方块。

DBFView 就是为解决这两个问题而生的：**一个专为 Mac 打造、默认 GBK 的 DBF 查看与编辑工具**，定位类似简化版 Navicat，但专注 DBF 格式，开箱即用。

---

## 功能特性

### 导入与管理
- 拖拽或通过文件选择器导入 `.dbf` 文件，实时显示导入进度
- 支持导入多个文件，每个文件对应一张独立的表
- 数据持久化存储，重启应用后所有已导入的表仍然保留
- 自动处理表名冲突（同名文件自动添加数字后缀）
- 支持重命名、删除已导入的表
- 支持对已导入的表重新按其他编码解析，无需重新导入

### 数据浏览
- 虚拟滚动，大文件流畅浏览无卡顿
- 全表关键词搜索，即时高亮匹配行
- 点击列头正序/倒序排序
- 显示总行数、字段名及 DBF 字段类型

### 数据编辑
- **新增行**：点击工具栏"+ 新增"，在弹窗中逐字段填写后提交
- **编辑行**：**双击**任意行打开编辑弹窗，修改后保存
- **删除行**：**单击**选中行（支持多选，高亮蓝色），点击"删除选中 (N)"批量删除

### SQL 查询
- 内置 SQL 编辑器，支持跨表 `SELECT` 查询
- 结果集分页展示，可复制单元格内容

### 导出
- **CSV**：通用格式，兼容 Excel 直接打开
- **Excel**（`.xlsx`）：保留字段类型，适合进一步数据处理
- **SQL**：生成可直接导入 MySQL 的建表和 INSERT 语句
- **DBF**：重新导出为 `.dbf` 文件，字段类型与原文件完全一致

### 编码支持

| 编码 | 说明 |
|------|------|
| GBK（默认）| 覆盖绝大多数国内 DBF 文件 |
| GB18030 | 扩展汉字集 |
| UTF-8 | 国际化或新版软件输出 |
| Big5 | 繁体中文（港台） |

---

## 快速上手

### 安装

1. 从 [Releases](https://github.com/infotalks/dbfview/releases) 下载最新的 `.dmg` 文件
2. 打开 `.dmg`，将 `DBFView.app` 拖入 Applications 文件夹
3. 首次打开时如遇安全提示，在**系统设置 → 隐私与安全性**中点击**仍要打开**

### 导入 DBF 文件

1. 打开 DBFView，点击左侧栏的**"导入 DBF"**按钮
2. 选择文件，确认编码（默认 GBK，如有乱码可切换为 GB18030 或 UTF-8）
3. 等待进度条完成，文件即出现在左侧表列表中

### 浏览与搜索数据

- 点击左侧任意表名，右侧展示数据预览
- 顶部搜索框输入关键词，实时过滤匹配行
- 点击列头可正序/倒序排序

### 编辑数据

- **新增**：点击工具栏 **"+ 新增"**，填写字段后保存
- **编辑**：**双击**某一行，弹窗中修改字段后保存
- **删除**：**单击**选中行（高亮蓝色），点击 **"删除选中 (N)"**

### SQL 查询

切换到 **"SQL 查询"** 标签，输入标准 SQL 后执行：

```sql
SELECT * FROM 客户信息 WHERE 城市 = '上海' LIMIT 100
```

### 导出数据

点击工具栏**"导出"**按钮，选择格式（CSV / Excel / SQL / DBF）及编码，指定保存路径即可。

---

## 技术栈

| 层次 | 技术 |
|------|------|
| 桌面框架 | [Tauri 2.x](https://tauri.app/)（Rust + WebView） |
| 数据存储 | SQLite（via rusqlite） |
| DBF 解析 / 写入 | [dbase 0.7](https://crates.io/crates/dbase) |
| 编码转换 | encoding_rs |
| 前端 | React 19 + TypeScript + Vite |
| Excel 导出 | rust_xlsxwriter |

数据完全存储在本地，不联网，不上传任何文件内容。

---

## 开发构建

```bash
# 安装依赖
npm install

# 开发模式（热重载）
npm run tauri dev

# 打包 .dmg 安装包
PATH="$HOME/.cargo/bin:$PATH" npm run tauri build
```

**环境要求**：Node.js 18+、Rust 1.75+、Xcode Command Line Tools

---

## License

MIT
