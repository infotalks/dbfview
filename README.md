# DBFView

**A native macOS DBF file viewer and editor with first-class GBK/Chinese encoding support.**

[中文文档](README.zh.md) | English

![Platform](https://img.shields.io/badge/platform-macOS-lightgrey)
![License](https://img.shields.io/badge/license-MIT-blue)
![Stack](https://img.shields.io/badge/stack-Tauri%20%2B%20Rust%20%2B%20React-orange)

---

## The Problem

DBF (dBASE) files are still widely used in government systems, accounting software, business registries, and GIS data in China. Opening them on a Mac has always been painful:

- **No good tool exists on macOS.** Windows has plenty of DBF browsers; macOS has almost nothing. LibreOffice can open DBF files, but it's clunky and offers no SQL querying.
- **Chinese characters are always garbled.** Most DBF files produced in China are encoded in GBK/GB2312. Generic tools on macOS assume UTF-8 and render every Chinese character as mojibake (??? or □□□).

DBFView was built to solve both problems: **a macOS-native DBF viewer and editor that defaults to GBK**, feels like a lightweight Navicat, and just works out of the box.

---

## Features

### Import & Management
- Import `.dbf` files via drag-and-drop or file picker, with a real-time progress bar
- Each file becomes an independent table; import multiple files in one session
- Data persists across restarts — all previously imported tables are available when you reopen the app
- Automatic table name conflict resolution (appends a numeric suffix)
- Rename or delete imported tables at any time
- Re-encode a table with a different encoding without re-importing (e.g. switch from GBK to GB18030)

### Data Browsing
- Virtual scrolling — large files scroll smoothly without lag
- Full-table keyword search with instant row filtering
- Click any column header to sort ascending / descending
- Displays row count, field names, and DBF field types

### Data Editing
- **Insert row**: click "+ New" in the toolbar, fill in fields, save
- **Edit row**: double-click any row to open an edit modal, modify fields, save
- **Delete rows**: single-click to select (multi-select supported), then click "Delete selected (N)"

### SQL Query
- Built-in SQL editor supporting cross-table `SELECT` queries
- Paginated result set; copy individual cell values

### Export
- **CSV** — universal format, opens directly in Excel
- **Excel** (`.xlsx`) — preserves field types
- **SQL** — generates `CREATE TABLE` + `INSERT` statements ready to import into MySQL
- **DBF** — re-exports as `.dbf` with field types identical to the original

### Encoding Support

| Encoding | Use case |
|----------|----------|
| GBK (default) | Covers the vast majority of Chinese DBF files |
| GB18030 | Extended CJK character set |
| UTF-8 | Internationalized or modern software output |
| Big5 | Traditional Chinese (Hong Kong / Taiwan) |

---

## Getting Started

### Install

1. Download the latest `.dmg` from [Releases](https://github.com/infotalks/dbfview/releases)
2. Open the `.dmg` and drag `DBFView.app` into your Applications folder
3. On first launch, if macOS shows a security warning, go to **System Settings → Privacy & Security** and click **Open Anyway**

### Import a DBF file

1. Open DBFView and click **"Import DBF"** in the left sidebar
2. Select your file and confirm the encoding (GBK by default; switch if characters look wrong)
3. Wait for the progress bar to complete — the table appears in the left panel

### Browse and search data

- Click any table name in the sidebar to preview its data
- Type in the search box to filter rows in real time
- Click a column header to sort

### Edit data

- **Insert**: click **"+ New"** in the toolbar, fill in each field, then save
- **Edit**: **double-click** a row to open the edit modal
- **Delete**: **single-click** to select rows (highlighted in blue), then click **"Delete selected (N)"**

### Run a SQL query

Switch to the **"SQL Query"** tab and execute standard SQL:

```sql
SELECT * FROM customers WHERE city = 'Shanghai' LIMIT 100
```

### Export data

Click **"Export"** in the toolbar, choose a format (CSV / Excel / SQL / DBF) and encoding, then pick a save location.

---

## Tech Stack

| Layer | Technology |
|-------|------------|
| Desktop framework | [Tauri 2.x](https://tauri.app/) (Rust + WebView) |
| Data storage | SQLite via rusqlite |
| DBF parse / write | [dbase 0.7](https://crates.io/crates/dbase) |
| Encoding conversion | encoding_rs |
| Frontend | React 19 + TypeScript + Vite |
| Excel export | rust_xlsxwriter |

All data stays on your machine. The app is fully offline and never uploads any file content.

---

## Build from Source

```bash
# Install dependencies
npm install

# Development mode (hot reload)
npm run tauri dev

# Build a .dmg installer
PATH="$HOME/.cargo/bin:$PATH" npm run tauri build
```

**Requirements**: Node.js 18+, Rust 1.75+, Xcode Command Line Tools

---

## License

MIT
