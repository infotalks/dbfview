import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { invoke, Channel } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";

// ---- 类型定义 ----

interface ColumnMeta {
  name: string;
  dbf_type: string;
  sqlite_type: string;
  length: number;
  decimal_places: number;
}

interface TableMeta {
  table_name: string;
  original_name: string;
  source_path: string;
  encoding: string;
  row_count: number;
  imported_at: string;
  columns: ColumnMeta[];
}

interface QueryResult {
  columns: string[];
  rows: (string | number | null)[][];
  rowids: number[];
  total_rows: number;
  page: number;
  page_size: number;
}

interface Toast {
  id: number;
  type: "success" | "error" | "info";
  message: string;
}

// ---- Toast 组件 ----

function ToastContainer({ toasts, onRemove }: { toasts: Toast[]; onRemove: (id: number) => void }) {
  return (
    <div className="toast-container">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.type}`} onClick={() => onRemove(t.id)}>
          <span>{t.type === "success" ? "✓" : t.type === "error" ? "✕" : "ℹ"}</span>
          <span>{t.message}</span>
        </div>
      ))}
    </div>
  );
}

// ---- DataGrid 组件（虚拟滚动：只渲染视口内可见行，避免大数据集 DOM 爆炸） ----

const ROW_HEIGHT = 26; // 须与 CSS tbody td height 保持一致
const OVERSCAN = 5;    // 视口上下各预渲染 5 行缓冲

/** 根据列名和前 N 行样本估算列宽（px），用于 colgroup */
function computeColWidths(columns: string[], rows: (string | number | null)[][]): number[] {
  const CHAR_PX = 7.5; // 12px monospace 约 7.5px/字符
  const PAD = 20;      // 左右各 10px padding
  const MIN = 60;
  const MAX = 300;
  const SAMPLE = Math.min(rows.length, 50);
  return columns.map((col, ci) => {
    let maxLen = col.length;
    for (let ri = 0; ri < SAMPLE; ri++) {
      const cell = rows[ri][ci];
      const len = cell === null ? 4 : String(cell).length;
      if (len > maxLen) maxLen = len;
    }
    return Math.max(MIN, Math.min(MAX, Math.round(maxLen * CHAR_PX + PAD)));
  });
}

interface GridMatch {
  row: number;
  col: number;
}

function cellText(cell: string | number | null): string {
  return cell === null ? "NULL" : String(cell);
}

function buildGridMatches(result: QueryResult, query: string): GridMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const matches: GridMatch[] = [];
  result.rows.forEach((row, ri) => {
    row.forEach((cell, ci) => {
      if (cellText(cell).toLowerCase().includes(needle)) {
        matches.push({ row: ri, col: ci });
      }
    });
  });
  return matches;
}

function highlightText(text: string, query: string) {
  const needle = query.trim();
  if (!needle) return text;
  const idx = text.toLowerCase().indexOf(needle.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="find-hit-text">{text.slice(idx, idx + needle.length)}</mark>
      {text.slice(idx + needle.length)}
    </>
  );
}

function FindBar({
  query,
  onQueryChange,
  current,
  total,
  onPrev,
  onNext,
  onClose,
  inputRef,
  placeholder = "查找...",
}: {
  query: string;
  onQueryChange: (value: string) => void;
  current: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  placeholder?: string;
}) {
  return (
    <div className="find-bar">
      <input
        ref={inputRef}
        className="input find-input"
        placeholder={placeholder}
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            if (e.shiftKey) onPrev();
            else onNext();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <span className="find-count">
        {query.trim() ? (total > 0 ? `${current + 1} / ${total}` : "0 / 0") : "输入关键词"}
      </span>
      <button className="btn icon-btn" title="上一条" onClick={onPrev} disabled={total === 0}>↑</button>
      <button className="btn icon-btn" title="下一条" onClick={onNext} disabled={total === 0}>↓</button>
      <button className="btn icon-btn" title="关闭" onClick={onClose}>×</button>
    </div>
  );
}

interface DataGridProps {
  result: QueryResult;
  sortCol?: string | null;
  sortDir?: "asc" | "desc";
  onSort?: (col: string) => void;
  selectedRowids?: Set<number>;
  onRowClick?: (rowid: number) => void;
  onRowDoubleClick?: (rowid: number, rowValues: (string | number | null)[], rowIndex: number) => void;
}

const DataGrid = React.memo(function DataGrid({
  result, sortCol, sortDir, onSort,
  selectedRowids, onRowClick, onRowDoubleClick,
}: DataGridProps) {
  const [selectedCell, setSelectedCell] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const [containerHeight, setContainerHeight] = useState(400);
  const [scrollTop, setScrollTop] = useState(0);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);

  useEffect(() => {
    setSelectedCell(null);
    setScrollTop(0);
    if (containerRef.current) containerRef.current.scrollTop = 0;
  }, [result]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setContainerHeight(el.clientHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const handleCellDoubleClick = (e: React.MouseEvent<HTMLTableCellElement>, key: string) => {
    setSelectedCell(key);
    const range = document.createRange();
    range.selectNodeContents(e.currentTarget);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  };

  const colWidths = useMemo(
    () => computeColWidths(result.columns, result.rows),
    [result]
  );
  const matches = useMemo(() => buildGridMatches(result, findQuery), [result, findQuery]);
  const matchKeys = useMemo(
    () => new Set(matches.map((m) => `${m.row}-${m.col}`)),
    [matches]
  );
  const activeMatch = matches[activeMatchIndex] ?? null;

  useEffect(() => {
    setActiveMatchIndex(0);
  }, [findQuery, result]);

  useEffect(() => {
    if (!findOpen) return;
    requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, [findOpen]);

  useEffect(() => {
    if (!activeMatch || !containerRef.current) return;
    const targetTop = activeMatch.row * ROW_HEIGHT;
    const currentTop = containerRef.current.scrollTop;
    const currentBottom = currentTop + containerRef.current.clientHeight - ROW_HEIGHT;
    if (targetTop < currentTop || targetTop > currentBottom) {
      containerRef.current.scrollTop = Math.max(0, targetTop - ROW_HEIGHT * 2);
    }
  }, [activeMatch]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFindOpen(true);
        return;
      }
      if (!findOpen) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setFindOpen(false);
      } else if (e.key === "Enter" && matches.length > 0) {
        e.preventDefault();
        setActiveMatchIndex((i) => e.shiftKey
          ? (i - 1 + matches.length) % matches.length
          : (i + 1) % matches.length
        );
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [findOpen, matches.length]);

  const goPrevMatch = () => {
    if (matches.length === 0) return;
    setActiveMatchIndex((i) => (i - 1 + matches.length) % matches.length);
  };

  const goNextMatch = () => {
    if (matches.length === 0) return;
    setActiveMatchIndex((i) => (i + 1) % matches.length);
  };

  const hasRowEditing = !!onRowClick || !!onRowDoubleClick;
  const rowCount = result.rows.length;
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endIndex = Math.min(rowCount, Math.ceil((scrollTop + containerHeight) / ROW_HEIGHT) + OVERSCAN);
  const paddingTop = startIndex * ROW_HEIGHT;
  const paddingBottom = Math.max(0, (rowCount - endIndex) * ROW_HEIGHT);
  const colSpan = result.columns.length + 1;

  return (
    <div className="data-grid-host">
      {findOpen && (
        <FindBar
          query={findQuery}
          onQueryChange={setFindQuery}
          current={activeMatchIndex}
          total={matches.length}
          onPrev={goPrevMatch}
          onNext={goNextMatch}
          onClose={() => setFindOpen(false)}
          inputRef={findInputRef}
          placeholder="查找当前结果..."
        />
      )}
      <div
        ref={containerRef}
        className="data-grid-wrapper"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        <table className="data-grid">
          <colgroup>
            <col style={{ width: 50 }} />
            {colWidths.map((w, i) => <col key={i} style={{ width: w }} />)}
          </colgroup>
          <thead>
            <tr>
              <th>#</th>
              {result.columns.map((col) => {
                const active = sortCol === col;
                return (
                  <th
                    key={col}
                    title={col}
                    className={`sortable-th${active ? " sort-active" : ""}`}
                    onClick={() => onSort?.(col)}
                  >
                    {col}
                    <span className="sort-icon">
                      {active ? (sortDir === "asc" ? "↑" : "↓") : "↕"}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {paddingTop > 0 && (
              <tr className="virt-spacer">
                <td colSpan={colSpan} style={{ height: paddingTop }} />
              </tr>
            )}
            {result.rows.slice(startIndex, endIndex).map((row, vi) => {
              const ri = startIndex + vi;
              const rowid = result.rowids?.[ri];
              const isSelected = rowid !== undefined && selectedRowids?.has(rowid);
              return (
                <tr
                  key={ri}
                  className={[
                    ri % 2 === 1 ? "row-stripe" : "",
                    isSelected ? "row-selected" : "",
                    hasRowEditing ? "row-clickable" : "",
                  ].filter(Boolean).join(" ")}
                  onClick={() => rowid !== undefined && onRowClick?.(rowid)}
                  onDoubleClick={() => rowid !== undefined && onRowDoubleClick?.(rowid, row, ri)}
                >
                  <td>{(result.page - 1) * result.page_size + ri + 1}</td>
                  {row.map((cell, ci) => {
                    const key = `${ri}-${ci}`;
                    const isMatch = matchKeys.has(`${ri}-${ci}`);
                    const isActiveMatch = activeMatch?.row === ri && activeMatch.col === ci;
                    const cls = [
                      cell === null ? "null-val" : typeof cell === "number" ? "num-val" : "",
                      "selectable",
                      selectedCell === key ? "cell-selected" : "",
                      isMatch ? "find-hit-cell" : "",
                      isActiveMatch ? "find-hit-active" : "",
                    ].filter(Boolean).join(" ");
                    const text = cellText(cell);
                    return (
                      <td
                        key={ci}
                        className={cls}
                        title={text}
                        onDoubleClick={(e) => {
                          if (hasRowEditing) return;
                          e.stopPropagation();
                          handleCellDoubleClick(e, key);
                        }}
                      >
                        {isMatch ? highlightText(text, findQuery) : text}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {paddingBottom > 0 && (
              <tr className="virt-spacer">
                <td colSpan={colSpan} style={{ height: paddingBottom }} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
});

// ---- RowEditModal（新增 / 编辑行） ----

function RowEditModal({
  tableName,
  columns,
  initialValues,
  rowid,
  onSave,
  onClose,
  addToast,
}: {
  tableName: string;
  columns: ColumnMeta[];
  initialValues: Record<string, string | boolean>;
  rowid: number | null;
  onSave: () => void;
  onClose: () => void;
  addToast: (type: Toast["type"], msg: string) => void;
}) {
  const [values, setValues] = useState<Record<string, string | boolean>>(initialValues);
  const [saving, setSaving] = useState(false);

  const editableCols = columns.filter((c) => c.dbf_type !== "M");

  const setValue = (name: string, val: string | boolean) =>
    setValues((prev) => ({ ...prev, [name]: val }));

  const doSave = async () => {
    setSaving(true);
    try {
      const payload: Record<string, string | boolean | null> = {};
      for (const col of editableCols) {
        const v = values[col.name];
        if (col.dbf_type === "L") {
          payload[col.name] = typeof v === "boolean" ? v : false;
        } else {
          payload[col.name] = (v as string) || null;
        }
      }

      if (rowid === null) {
        await invoke("insert_row", { tableName, values: payload });
        addToast("success", "新行已插入");
      } else {
        await invoke("update_row", { tableName, rowid, values: payload });
        addToast("success", "已保存更改");
      }
      onSave();
      onClose();
    } catch (e: any) {
      addToast("error", `保存失败：${e}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-wide">
        <h3>{rowid === null ? "新增行" : `编辑行 #${rowid}`}</h3>
        <div className="edit-form">
          {editableCols.map((col) => {
            const val = values[col.name];
            const dbfType = col.dbf_type;
            return (
              <div key={col.name} className="edit-field-row">
                <label className="edit-field-label" title={`${col.dbf_type}(${col.length})`}>
                  {col.name}
                  <span className="edit-field-type">{col.dbf_type}</span>
                </label>
                {dbfType === "L" ? (
                  <input
                    type="checkbox"
                    checked={typeof val === "boolean" ? val : val === "1" || val === "true"}
                    onChange={(e) => setValue(col.name, e.target.checked)}
                    style={{ marginLeft: 4 }}
                  />
                ) : dbfType === "D" ? (
                  <input
                    className="input edit-field-input"
                    type="date"
                    value={typeof val === "string" ? val : ""}
                    onChange={(e) => setValue(col.name, e.target.value)}
                  />
                ) : dbfType === "N" || dbfType === "F" || dbfType === "I" || dbfType === "B" || dbfType === "Y" ? (
                  <input
                    className="input edit-field-input"
                    type="text"
                    inputMode="numeric"
                    value={typeof val === "string" ? val : ""}
                    onChange={(e) => setValue(col.name, e.target.value)}
                    placeholder="留空为 NULL"
                  />
                ) : (
                  <input
                    className="input edit-field-input"
                    type="text"
                    value={typeof val === "string" ? val : ""}
                    onChange={(e) => setValue(col.name, e.target.value)}
                    placeholder="留空为 NULL"
                  />
                )}
              </div>
            );
          })}
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" onClick={doSave} disabled={saving}>
            {saving ? <span className="loading-spinner" /> : null}
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

// ---- TableView 组件（数据预览 + 搜索 + 分页 + 行编辑） ----

function TableView({
  table,
  addToast,
}: {
  table: TableMeta;
  addToast: (type: Toast["type"], msg: string) => void;
}) {
  const [result, setResult] = useState<QueryResult | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(100);
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [selectedRowids, setSelectedRowids] = useState<Set<number>>(new Set());
  const [editModal, setEditModal] = useState<{
    rowid: number | null;
    initialValues: Record<string, string | boolean>;
  } | null>(null);
  const pageRef = useRef(page);
  const searchRef = useRef(search);
  const sortColRef = useRef(sortCol);
  const sortDirRef = useRef(sortDir);

  const load = useCallback(async (p: number, kw: string, sc: string | null, sd: "asc" | "desc") => {
    setLoading(true);
    try {
      const r = await invoke<QueryResult>("get_table_data", {
        tableName: table.table_name,
        page: p,
        pageSize,
        search: kw || null,
        sortCol: sc,
        sortDir: sc ? sd : null,
      });
      setResult(r);
      pageRef.current = p;
      searchRef.current = kw;
      sortColRef.current = sc;
      sortDirRef.current = sd;
    } finally {
      setLoading(false);
    }
  }, [table.table_name, pageSize]);

  useEffect(() => {
    setPage(1);
    setSearch("");
    setSearchInput("");
    setSortCol(null);
    setSortDir("asc");
    setSelectedRowids(new Set());
    load(1, "", null, "asc");
  }, [table.table_name]);

  const reload = () =>
    load(pageRef.current, searchRef.current, sortColRef.current, sortDirRef.current);

  const handleSearch = () => {
    setPage(1);
    setSearch(searchInput);
    load(1, searchInput, sortCol, sortDir);
  };

  const handleSort = (col: string) => {
    let newCol: string | null;
    let newDir: "asc" | "desc";
    if (sortCol === col) {
      if (sortDir === "asc") { newCol = col; newDir = "desc"; }
      else { newCol = null; newDir = "asc"; }
    } else {
      newCol = col; newDir = "asc";
    }
    setSortCol(newCol);
    setSortDir(newDir);
    setPage(1);
    load(1, search, newCol, newDir);
  };

  const handleRowClick = useCallback((rowid: number) => {
    setSelectedRowids((prev) => {
      const next = new Set(prev);
      if (next.has(rowid)) next.delete(rowid);
      else next.add(rowid);
      return next;
    });
  }, []);

  const handleRowDoubleClick = useCallback((
    rowid: number,
    rowValues: (string | number | null)[],
  ) => {
    const init: Record<string, string | boolean> = {};
    table.columns.forEach((col, ci) => {
      const val = rowValues[ci];
      if (col.dbf_type === "L") {
        init[col.name] = val === 1 || val === "1";
      } else {
        init[col.name] = val === null ? "" : String(val);
      }
    });
    setEditModal({ rowid, initialValues: init });
  }, [table.columns]);

  const handleInsert = () => {
    const init: Record<string, string | boolean> = {};
    table.columns.forEach((col) => {
      init[col.name] = col.dbf_type === "L" ? false : "";
    });
    setEditModal({ rowid: null, initialValues: init });
  };

  const handleDeleteSelected = async () => {
    if (selectedRowids.size === 0) return;
    try {
      const deleted = await invoke<number>("delete_rows", {
        tableName: table.table_name,
        rowids: Array.from(selectedRowids),
      });
      addToast("success", `已删除 ${deleted} 行`);
      setSelectedRowids(new Set());
      reload();
    } catch (e: any) {
      addToast("error", `删除失败：${e}`);
    }
  };

  const totalPages = result ? Math.max(1, Math.ceil(result.total_rows / pageSize)) : 1;

  const goPage = (p: number) => {
    if (loading) return;
    const np = Math.max(1, Math.min(p, totalPages));
    setPage(np);
    load(np, search, sortCol, sortDir);
  };

  return (
    <>
      <div className="toolbar">
        <input
          className="input"
          placeholder="搜索全部列..."
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && handleSearch()}
          style={{ width: 220 }}
        />
        <button className="btn" onClick={handleSearch} disabled={loading}>搜索</button>
        {search && (
          <button className="btn" onClick={() => { setSearchInput(""); setSearch(""); load(1, "", sortCol, sortDir); setPage(1); }}>
            清除
          </button>
        )}
        {sortCol && (
          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
            排序：{sortCol} {sortDir === "asc" ? "↑" : "↓"}
          </span>
        )}
        <div className="toolbar-spacer" />
        {selectedRowids.size > 0 && (
          <button className="btn danger" style={{ fontSize: 11, padding: "2px 8px" }} onClick={handleDeleteSelected}>
            删除选中 ({selectedRowids.size})
          </button>
        )}
        <button className="btn" style={{ fontSize: 11, padding: "2px 8px" }} onClick={handleInsert}>
          + 新增
        </button>
      </div>
      <div style={{ flex: 1, overflow: "hidden", display: "flex", flexDirection: "column", position: "relative" }}>
        {loading && (
          <div className="loading-overlay">
            <div className="loading-overlay-spinner" />
            <div className="loading-overlay-text">加载中…</div>
          </div>
        )}
        {result && (
          <DataGrid
            result={result}
            sortCol={sortCol}
            sortDir={sortDir}
            onSort={handleSort}
            selectedRowids={selectedRowids}
            onRowClick={handleRowClick}
            onRowDoubleClick={handleRowDoubleClick}
          />
        )}
      </div>
      {result && (
        <div className="pagination">
          <span className="pagination-info">
            共 {result.total_rows.toLocaleString()} 行
            {search && ` (筛选中)`}
            {selectedRowids.size > 0 && ` · 已选 ${selectedRowids.size}`}
          </span>
          <button className="btn" onClick={() => goPage(1)} disabled={page === 1 || loading}>«</button>
          <button className="btn" onClick={() => goPage(page - 1)} disabled={page === 1 || loading}>‹</button>
          <span style={{ fontSize: 12 }}>第 {page} / {totalPages} 页</span>
          <button className="btn" onClick={() => goPage(page + 1)} disabled={page >= totalPages || loading}>›</button>
          <button className="btn" onClick={() => goPage(totalPages)} disabled={page >= totalPages || loading}>»</button>
        </div>
      )}
      {editModal && (
        <RowEditModal
          tableName={table.table_name}
          columns={table.columns}
          initialValues={editModal.initialValues}
          rowid={editModal.rowid}
          onSave={reload}
          onClose={() => setEditModal(null)}
          addToast={addToast}
        />
      )}
    </>
  );
}

// ---- SchemaView 组件 ----

function SchemaView({ table }: { table: TableMeta }) {
  const findInputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<(HTMLTableRowElement | null)[]>([]);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);

  const typeClass = (t: string) =>
    t === "TEXT" ? "text" : t === "INTEGER" ? "integer" : t === "REAL" ? "real" : "text";

  const schemaRows = useMemo(
    () => table.columns.map((col, i) => [
      String(i + 1),
      col.name,
      col.dbf_type,
      col.sqlite_type,
      String(col.length),
      col.decimal_places > 0 ? String(col.decimal_places) : "-",
    ]),
    [table.columns]
  );

  const matches = useMemo(() => {
    const needle = findQuery.trim().toLowerCase();
    if (!needle) return [];
    const found: GridMatch[] = [];
    schemaRows.forEach((row, ri) => {
      row.forEach((value, ci) => {
        if (value.toLowerCase().includes(needle)) found.push({ row: ri, col: ci });
      });
    });
    return found;
  }, [findQuery, schemaRows]);

  const activeMatch = matches[activeMatchIndex] ?? null;
  const matchKeys = useMemo(
    () => new Set(matches.map((m) => `${m.row}-${m.col}`)),
    [matches]
  );

  useEffect(() => {
    setActiveMatchIndex(0);
  }, [findQuery, table.table_name]);

  useEffect(() => {
    if (!findOpen) return;
    requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, [findOpen]);

  useEffect(() => {
    if (!activeMatch) return;
    rowRefs.current[activeMatch.row]?.scrollIntoView({ block: "center" });
  }, [activeMatch]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFindOpen(true);
        return;
      }
      if (!findOpen) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setFindOpen(false);
      } else if (e.key === "Enter" && matches.length > 0) {
        e.preventDefault();
        setActiveMatchIndex((i) => e.shiftKey
          ? (i - 1 + matches.length) % matches.length
          : (i + 1) % matches.length
        );
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [findOpen, matches.length]);

  const goPrevMatch = () => {
    if (matches.length === 0) return;
    setActiveMatchIndex((i) => (i - 1 + matches.length) % matches.length);
  };

  const goNextMatch = () => {
    if (matches.length === 0) return;
    setActiveMatchIndex((i) => (i + 1) % matches.length);
  };

  return (
    <div className="schema-view">
      {findOpen && (
        <FindBar
          query={findQuery}
          onQueryChange={setFindQuery}
          current={activeMatchIndex}
          total={matches.length}
          onPrev={goPrevMatch}
          onNext={goNextMatch}
          onClose={() => setFindOpen(false)}
          inputRef={findInputRef}
          placeholder="查找字段..."
        />
      )}
      <div className="schema-scroll">
      <table className="schema-table">
        <thead>
          <tr>
            <th>#</th>
            <th>字段名</th>
            <th>DBF 类型</th>
            <th>SQLite 类型</th>
            <th>长度</th>
            <th>小数位</th>
          </tr>
        </thead>
        <tbody>
          {table.columns.map((col, i) => (
            <tr
              key={col.name}
              ref={(el) => { rowRefs.current[i] = el; }}
              className={activeMatch?.row === i ? "schema-row-active-match" : ""}
            >
              <td style={{ color: "var(--text-dim)" }}>
                {matchKeys.has(`${i}-0`) ? highlightText(String(i + 1), findQuery) : i + 1}
              </td>
              <td style={{ fontFamily: "monospace" }}>
                {matchKeys.has(`${i}-1`) ? highlightText(col.name, findQuery) : col.name}
              </td>
              <td>
                <span className={`schema-tag ${typeClass(col.dbf_type)}`}>
                  {matchKeys.has(`${i}-2`) ? highlightText(col.dbf_type, findQuery) : col.dbf_type}
                </span>
              </td>
              <td>
                <span className={`schema-tag ${typeClass(col.sqlite_type)}`}>
                  {matchKeys.has(`${i}-3`) ? highlightText(col.sqlite_type, findQuery) : col.sqlite_type}
                </span>
              </td>
              <td>{matchKeys.has(`${i}-4`) ? highlightText(String(col.length), findQuery) : col.length}</td>
              <td>
                {matchKeys.has(`${i}-5`)
                  ? highlightText(col.decimal_places > 0 ? String(col.decimal_places) : "-", findQuery)
                  : col.decimal_places > 0 ? col.decimal_places : "-"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ marginTop: 12, fontSize: 12, color: "var(--text-muted)" }}>
        <div>文件路径：{table.source_path}</div>
        <div>编码：{table.encoding} &nbsp;|&nbsp; 导入时间：{table.imported_at.replace("T", " ")}</div>
        <div>总行数：{table.row_count.toLocaleString()}</div>
      </div>
      </div>
    </div>
  );
}

// ---- SQL 自动补全辅助 ----

const SQL_KEYWORDS = [
  "SELECT", "FROM", "WHERE", "AND", "OR", "NOT", "ORDER BY", "GROUP BY",
  "HAVING", "LIMIT", "OFFSET", "JOIN", "INNER JOIN", "LEFT JOIN", "RIGHT JOIN",
  "ON", "AS", "IN", "LIKE", "BETWEEN", "EXISTS", "IS NULL", "IS NOT NULL",
  "DISTINCT", "COUNT", "SUM", "AVG", "MAX", "MIN",
  "INSERT INTO", "VALUES", "UPDATE", "SET", "DELETE FROM",
  "UNION", "ALL", "CASE", "WHEN", "THEN", "ELSE", "END", "NULL", "TRUE", "FALSE",
];

interface Suggestion { text: string; kind: "keyword" | "table" | "column"; hint?: string; }

function wordAtCursor(text: string, pos: number): { word: string; start: number } {
  let start = pos;
  while (start > 0 && /\w/.test(text[start - 1])) start--;
  return { word: text.slice(start, pos), start };
}

function buildSuggestions(word: string, tables: TableMeta[]): Suggestion[] {
  if (!word) return [];
  const upper = word.toUpperCase();
  const results: Suggestion[] = [];
  for (const kw of SQL_KEYWORDS) {
    if (kw.startsWith(upper)) results.push({ text: kw, kind: "keyword" });
  }
  for (const t of tables) {
    if (t.table_name.toUpperCase().startsWith(upper))
      results.push({ text: t.table_name, kind: "table" });
  }
  const seen = new Set<string>();
  for (const t of tables) {
    for (const col of t.columns) {
      const key = col.name.toUpperCase();
      if (key.startsWith(upper))
        results.push({ text: col.name, kind: "column", hint: seen.has(key) ? t.table_name : undefined });
      seen.add(key);
    }
  }
  return results.slice(0, 12);
}

function caretCoords(ta: HTMLTextAreaElement): { top: number; left: number } {
  const style = window.getComputedStyle(ta);
  const mirror = document.createElement("div");
  Object.assign(mirror.style, {
    position: "fixed", top: "-9999px", left: "-9999px", visibility: "hidden",
    whiteSpace: "pre-wrap", wordWrap: "break-word", overflow: "hidden",
    width: ta.offsetWidth + "px",
    paddingTop: style.paddingTop, paddingBottom: style.paddingBottom,
    paddingLeft: style.paddingLeft, paddingRight: style.paddingRight,
    fontFamily: style.fontFamily, fontSize: style.fontSize,
    fontWeight: style.fontWeight, lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing, boxSizing: style.boxSizing,
  });
  mirror.textContent = ta.value.slice(0, ta.selectionStart ?? 0);
  const caret = document.createElement("span");
  caret.textContent = "​";
  mirror.appendChild(caret);
  document.body.appendChild(mirror);
  const taRect = ta.getBoundingClientRect();
  const lineH = parseFloat(style.lineHeight) || 18;
  const top = taRect.top + caret.offsetTop + lineH - ta.scrollTop;
  const left = taRect.left + caret.offsetLeft;
  document.body.removeChild(mirror);
  return { top, left };
}

// ---- SqlView 组件（带 Loading 遮罩 + 分页 + 导出 + SQL 历史） ----

function SqlView({
  addToast,
  initialSql = "SELECT * FROM ",
  onSqlChange,
  tables = [],
}: {
  addToast: (type: Toast["type"], msg: string) => void;
  initialSql?: string;
  onSqlChange?: (sql: string) => void;
  tables?: TableMeta[];
}) {
  const [sql, setSql] = useState(initialSql);
  const updateSql = (v: string) => { setSql(v); onSqlChange?.(v); };
  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [elapsed, setElapsed] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [isLoadAll, setIsLoadAll] = useState(false);
  const [sqlHistory, setSqlHistory] = useState<string[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const historyBtnRef = useRef<HTMLButtonElement>(null);
  const historyDropRef = useRef<HTMLDivElement>(null);
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  // 自动补全
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [showSugg, setShowSugg] = useState(false);
  const [suggIdx, setSuggIdx] = useState(0);
  const [wordStart, setWordStart] = useState(0);
  const [suggPos, setSuggPos] = useState({ top: 0, left: 0 });

  const triggerAc = (newSql: string, ta: HTMLTextAreaElement) => {
    const pos = ta.selectionStart ?? newSql.length;
    const { word, start } = wordAtCursor(newSql, pos);
    if (word.length >= 1) {
      const suggs = buildSuggestions(word, tables);
      if (suggs.length > 0) {
        setSuggestions(suggs);
        setSuggIdx(0);
        setWordStart(start);
        setSuggPos(caretCoords(ta));
        setShowSugg(true);
        return;
      }
    }
    setShowSugg(false);
  };

  const applySuggestion = (s: Suggestion) => {
    const ta = textareaRef.current;
    if (!ta) return;
    const pos = ta.selectionStart ?? sql.length;
    const newSql = sql.slice(0, wordStart) + s.text + sql.slice(pos);
    updateSql(newSql);
    setShowSugg(false);
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        const cursor = wordStart + s.text.length;
        textareaRef.current.setSelectionRange(cursor, cursor);
        textareaRef.current.focus();
      }
    });
  };

  // 点击外部关闭历史下拉
  useEffect(() => {
    if (!showHistory) return;
    const handler = (e: MouseEvent) => {
      if (
        historyDropRef.current && !historyDropRef.current.contains(e.target as Node) &&
        historyBtnRef.current && !historyBtnRef.current.contains(e.target as Node)
      ) {
        setShowHistory(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showHistory]);

  const executeQuery = async (
    targetPage: number,
    all: boolean,
    sc: string | null,
    sd: "asc" | "desc",
  ) => {
    if (!sql.trim() || running) return;
    setRunning(true);
    setError(null);
    const t0 = Date.now();
    try {
      const r = await invoke<QueryResult>("execute_query", {
        sql,
        page: targetPage,
        loadAll: all,
        sortCol: sc,
        sortDir: sc ? sd : null,
      });
      setResult(r);
      setPage(targetPage);
      setIsLoadAll(all);
      setElapsed(Date.now() - t0);
    } catch (e: any) {
      setError(String(e));
      setResult(null);
    } finally {
      setRunning(false);
    }
  };

  const run = () => {
    const trimmed = sql.trim();
    if (trimmed) {
      setSqlHistory((prev) => {
        const deduped = prev.filter((s) => s !== trimmed);
        return [trimmed, ...deduped].slice(0, 50);
      });
    }
    // 新查询重置排序
    setSortCol(null);
    setSortDir("asc");
    executeQuery(1, false, null, "asc");
  };

  const handleSort = (col: string) => {
    let newCol: string | null;
    let newDir: "asc" | "desc";
    if (sortCol === col) {
      if (sortDir === "asc") { newCol = col; newDir = "desc"; }
      else { newCol = null; newDir = "asc"; }
    } else {
      newCol = col; newDir = "asc";
    }
    setSortCol(newCol);
    setSortDir(newDir);
    setPage(1);
    executeQuery(1, false, newCol, newDir);
  };

  const exportResult = async (format: "csv" | "excel") => {
    if (!result || !sql.trim()) return;
    const ext = format === "csv" ? "csv" : "xlsx";
    const filePath = await save({
      defaultPath: `query_result.${ext}`,
      filters: format === "csv"
        ? [{ name: "CSV 文件", extensions: ["csv"] }]
        : [{ name: "Excel 文件", extensions: ["xlsx"] }],
    });
    if (!filePath) return;
    try {
      const rows = await invoke<number>(format === "csv" ? "do_export_csv" : "do_export_excel", {
        tableName: "__query__",
        outputPath: filePath,
        customSql: sql.trim(),
      });
      addToast("success", `导出成功：${rows.toLocaleString()} 行 → ${filePath}`);
    } catch (e: any) {
      addToast("error", `导出失败：${e}`);
    }
  };

  const totalPages = result && result.total_rows > 0
    ? Math.ceil(result.total_rows / result.page_size)
    : null;

  const hasMore = totalPages !== null
    ? page < totalPages
    : result !== null && result.rows.length >= result.page_size;

  const statusText = (() => {
    if (!result) return "";
    const rowCount = result.rows.length.toLocaleString();
    const totalKnown = result.total_rows > 0;
    const pageInfo = totalPages
      ? `第 ${page} / ${totalPages} 页 · 本页 ${rowCount} 行 · 共 ${result.total_rows.toLocaleString()} 行`
      : `第 ${page} 页 · 本页 ${rowCount} 行`;
    const timeInfo = elapsed !== null ? ` · ${elapsed}ms` : "";
    return totalKnown || page > 1 ? pageInfo + timeInfo : `${rowCount} 行${timeInfo}`;
  })();

  return (
    <>
      <div className="sql-editor-area">
        <textarea
          ref={textareaRef}
          className="sql-textarea"
          value={sql}
          onChange={(e) => {
            updateSql(e.target.value);
            triggerAc(e.target.value, e.target);
          }}
          onKeyDown={(e) => {
            if (showSugg && suggestions.length > 0) {
              if (e.key === "ArrowDown") { e.preventDefault(); setSuggIdx((i) => (i + 1) % suggestions.length); return; }
              if (e.key === "ArrowUp")   { e.preventDefault(); setSuggIdx((i) => (i - 1 + suggestions.length) % suggestions.length); return; }
              if (e.key === "Tab" || (e.key === "Enter" && !e.metaKey && !e.ctrlKey)) {
                e.preventDefault(); applySuggestion(suggestions[suggIdx]); return;
              }
              if (e.key === "Escape") { setShowSugg(false); return; }
            }
            if ((e.key === "Enter" && (e.metaKey || e.ctrlKey)) || (e.key === "r" && e.metaKey)) {
              e.preventDefault(); run();
            }
          }}
          onBlur={() => setTimeout(() => setShowSugg(false), 150)}
          rows={4}
          spellCheck={false}
        />
        {showSugg && suggestions.length > 0 && (
          <div className="sql-ac-dropdown" style={{ top: suggPos.top, left: suggPos.left }}>
            {suggestions.map((s, i) => (
              <div
                key={`${s.kind}-${s.text}`}
                className={`sql-ac-item${i === suggIdx ? " active" : ""}`}
                onMouseDown={(e) => { e.preventDefault(); applySuggestion(s); }}
              >
                <span className={`sql-ac-badge ${s.kind}`}>
                  {s.kind === "keyword" ? "K" : s.kind === "table" ? "T" : "C"}
                </span>
                <span className="sql-ac-text">{s.text}</span>
                {s.hint && <span className="sql-ac-hint">{s.hint}</span>}
              </div>
            ))}
          </div>
        )}
        <div style={{ display: "flex", gap: 6, marginTop: 6, position: "relative" }}>
          <button className="btn primary" onClick={run} disabled={running}>
            {running ? <span className="loading-spinner" /> : "▶"} 执行 <span style={{ color: "rgba(255,255,255,0.5)", fontSize: 11 }}>⌘R / ⌘↩</span>
          </button>
          {/* SQL 历史按钮 */}
          <button
            ref={historyBtnRef}
            className="btn"
            title="查询历史"
            onClick={() => setShowHistory((v) => !v)}
            disabled={sqlHistory.length === 0}
          >⏱</button>
          {/* 导出按钮：仅在有结果时显示 */}
          {result && (
            <>
              <button className="btn" title="导出 CSV" onClick={() => exportResult("csv")}>⬇ CSV</button>
              <button className="btn" title="导出 Excel" onClick={() => exportResult("excel")}>⬇ XLS</button>
            </>
          )}
          {/* 历史下拉 */}
          {showHistory && (
            <div ref={historyDropRef} className="history-dropdown">
              {sqlHistory.map((item, i) => (
                <div
                  key={i}
                  className="history-item"
                  title={item}
                  onClick={() => { updateSql(item); setShowHistory(false); }}
                >
                  {item.length > 80 ? item.slice(0, 80) + "…" : item}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="sql-results">
        {running && (
          <div className="loading-overlay">
            <div className="loading-overlay-spinner" />
            <div className="loading-overlay-text">执行中…</div>
          </div>
        )}
        {error && (
          <div className="sql-status-bar" style={{ color: "var(--error)" }}>
            错误：{error}
          </div>
        )}
        {result && <DataGrid result={result} sortCol={sortCol} sortDir={sortDir} onSort={handleSort} />}
      </div>
      {result && !error && (
        <div className="pagination">
          <span className="pagination-info" style={{ color: "var(--success)" }}>
            {statusText}
          </span>
          <button
            className="btn"
            onClick={() => executeQuery(page - 1, false, sortCol, sortDir)}
            disabled={page <= 1 || running}
            title="上一页"
          >‹</button>
          <button
            className="btn"
            onClick={() => executeQuery(page + 1, false, sortCol, sortDir)}
            disabled={!hasMore || running}
            title="下一页"
          >›</button>
          <button
            className="btn"
            onClick={() => executeQuery(1, true, sortCol, sortDir)}
            disabled={running || (isLoadAll && !hasMore)}
            title="加载全部（最多 5000 行）"
          >⇓</button>
        </div>
      )}
    </>
  );
}

// ---- ExportModal ----

function ExportModal({
  table,
  onClose,
  addToast,
}: {
  table: TableMeta;
  onClose: () => void;
  addToast: (type: Toast["type"], msg: string) => void;
}) {
  const [format, setFormat] = useState<"csv" | "excel" | "sql" | "dbf">("csv");
  const [includeDrop, setIncludeDrop] = useState(false);
  const [dbfEncoding, setDbfEncoding] = useState(table.encoding);
  const [exporting, setExporting] = useState(false);

  const doExport = async () => {
    const extMap: Record<string, string> = { csv: "csv", excel: "xlsx", sql: "sql", dbf: "dbf" };
    const filters =
      format === "csv" ? [{ name: "CSV 文件", extensions: ["csv"] }]
      : format === "excel" ? [{ name: "Excel 文件", extensions: ["xlsx"] }]
      : format === "sql" ? [{ name: "SQL 文件", extensions: ["sql"] }]
      : [{ name: "DBF 文件", extensions: ["dbf"] }];

    const filePath = await save({
      defaultPath: `${table.table_name}.${extMap[format]}`,
      filters,
    });
    if (!filePath) return;

    setExporting(true);
    try {
      let rows = 0;
      if (format === "csv") {
        rows = await invoke<number>("do_export_csv", { tableName: table.table_name, outputPath: filePath, customSql: null });
      } else if (format === "excel") {
        rows = await invoke<number>("do_export_excel", { tableName: table.table_name, outputPath: filePath, customSql: null });
      } else if (format === "sql") {
        rows = await invoke<number>("do_export_sql", { tableName: table.table_name, outputPath: filePath, includeDrop });
      } else {
        rows = await invoke<number>("do_export_dbf", { tableName: table.table_name, outputPath: filePath, encoding: dbfEncoding });
      }
      addToast("success", `导出成功：${rows.toLocaleString()} 行 → ${filePath}`);
      onClose();
    } catch (e: any) {
      addToast("error", `导出失败：${e}`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <h3>导出数据 — {table.table_name}</h3>
        <div className="form-row">
          <span className="form-label">格式</span>
          <select
            className="select"
            value={format}
            onChange={(e) => setFormat(e.target.value as any)}
            style={{ flex: 1 }}
          >
            <option value="csv">CSV（UTF-8 BOM，可直接用 Excel 打开）</option>
            <option value="excel">Excel（.xlsx）</option>
            <option value="sql">MySQL SQL 文件</option>
            <option value="dbf">DBF 文件（原始格式）</option>
          </select>
        </div>
        {format === "sql" && (
          <div className="form-row">
            <span className="form-label" />
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <input type="checkbox" checked={includeDrop} onChange={(e) => setIncludeDrop(e.target.checked)} />
              包含 DROP TABLE IF EXISTS
            </label>
          </div>
        )}
        {format === "dbf" && (
          <div className="form-row">
            <span className="form-label">编码</span>
            <select className="select" value={dbfEncoding} onChange={(e) => setDbfEncoding(e.target.value)} style={{ flex: 1 }}>
              <option value="GBK">GBK（简体中文，默认）</option>
              <option value="GB18030">GB18030（扩展中文）</option>
              <option value="UTF-8">UTF-8</option>
              <option value="BIG5">Big5（繁体中文）</option>
            </select>
          </div>
        )}
        <div className="modal-footer">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" onClick={doExport} disabled={exporting}>
            {exporting ? <span className="loading-spinner" /> : null}
            选择保存路径并导出
          </button>
        </div>
      </div>
    </div>
  );
}

// ---- ReEncodeModal ----

function ReEncodeModal({
  table,
  onClose,
  onDone,
  addToast,
}: {
  table: TableMeta;
  onClose: () => void;
  onDone: () => void;
  addToast: (type: Toast["type"], msg: string) => void;
}) {
  const [encoding, setEncoding] = useState(table.encoding);
  const [loading, setLoading] = useState(false);

  const apply = async () => {
    setLoading(true);
    try {
      await invoke("re_encode_table", { tableName: table.table_name, newEncoding: encoding });
      addToast("success", `已用 ${encoding} 重新导入 ${table.table_name}`);
      onDone();
    } catch (e: any) {
      addToast("error", `重新编码失败：${e}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <h3>切换编码 — {table.table_name}</h3>
        <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "0 0 16px" }}>
          将重新读取源文件并以新编码导入。当前路径：<br />
          <code style={{ fontSize: 11 }}>{table.source_path}</code>
        </p>
        <div className="form-row">
          <span className="form-label">编码</span>
          <select className="select" value={encoding} onChange={(e) => setEncoding(e.target.value)} style={{ flex: 1 }}>
            <option value="GBK">GBK（简体中文，默认）</option>
            <option value="GB18030">GB18030（扩展中文）</option>
            <option value="UTF-8">UTF-8</option>
            <option value="BIG5">Big5（繁体中文）</option>
          </select>
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" onClick={apply} disabled={loading}>
            {loading ? <span className="loading-spinner" /> : null}
            重新导入
          </button>
        </div>
      </div>
    </div>
  );
}

// ---- DropConfirmModal ----

function DropConfirmModal({
  tableName,
  onConfirm,
  onClose,
}: {
  tableName: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <h3>删除表确认</h3>
        <p style={{ fontSize: 13, margin: "0 0 16px" }}>
          确定要删除表 <strong>{tableName}</strong> 及其所有数据吗？此操作不可撤销。
        </p>
        <div className="modal-footer">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn danger" onClick={onConfirm}>确认删除</button>
        </div>
      </div>
    </div>
  );
}

// ---- RenameModal ----

function RenameModal({
  oldName,
  onClose,
  onDone,
  addToast,
}: {
  oldName: string;
  onClose: () => void;
  onDone: (newName: string) => void;
  addToast: (type: Toast["type"], msg: string) => void;
}) {
  const [newName, setNewName] = useState(oldName);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  const apply = async () => {
    const name = newName.trim();
    if (!name || name === oldName) { onClose(); return; }
    setSaving(true);
    try {
      await invoke("rename_table", { oldName, newName: name });
      addToast("success", `已重命名为 ${name}`);
      onDone(name);
    } catch (e: any) {
      addToast("error", `重命名失败：${e}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <h3>重命名表</h3>
        <div className="form-row">
          <span className="form-label">新名称</span>
          <input
            ref={inputRef}
            className="input"
            style={{ flex: 1, width: "auto" }}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") apply();
              if (e.key === "Escape") onClose();
            }}
          />
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" onClick={apply} disabled={saving || !newName.trim()}>
            {saving ? <span className="loading-spinner" /> : null}
            确认
          </button>
        </div>
      </div>
    </div>
  );
}

// ---- ContextMenu（右键菜单） ----

function ContextMenu({
  x,
  y,
  onRename,
  onDelete,
  onClose,
}: {
  x: number;
  y: number;
  onRename: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [onClose]);

  // 防止菜单超出屏幕右/下边缘
  const [pos, setPos] = useState({ left: x, top: y });
  useEffect(() => {
    if (!ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    setPos({
      left: rect.right > vw ? x - rect.width : x,
      top: rect.bottom > vh ? y - rect.height : y,
    });
  }, [x, y]);

  return (
    <div
      ref={ref}
      className="context-menu"
      style={{ left: pos.left, top: pos.top }}
    >
      <div
        className="context-menu-item"
        onClick={() => { onClose(); onRename(); }}
      >
        ✏ 重命名
      </div>
      <div className="context-menu-divider" />
      <div
        className="context-menu-item danger"
        onClick={() => { onClose(); onDelete(); }}
      >
        ✕ 删除
      </div>
    </div>
  );
}

// ---- 主 App ----

export default function App() {
  const [tables, setTables] = useState<TableMeta[]>([]);
  const [activeTable, setActiveTable] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"data" | "schema" | "sql">("data");
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{ current: number; total: number; name: string } | null>(null);
  const [encoding, setEncoding] = useState("GBK");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);
  const [isDragging, setIsDragging] = useState(false);
  const [sqlPerTable, setSqlPerTable] = useState<Record<string, string>>({});
  const encodingRef = useRef(encoding);

  // modal 状态
  const [exportModal, setExportModal] = useState(false);
  const [reEncodeModal, setReEncodeModal] = useState(false);
  const [dropModal, setDropModal] = useState(false);
  const [renameModal, setRenameModal] = useState<string | null>(null); // tableName
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; tableName: string } | null>(null);

  const addToast = useCallback((type: Toast["type"], message: string) => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, type, message }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
  }, []);

  const removeToast = (id: number) => setToasts((t) => t.filter((x) => x.id !== id));

  const loadTables = useCallback(async () => {
    try {
      const ts = await invoke<TableMeta[]>("get_tables");
      setTables(ts);
    } catch (e: any) {
      addToast("error", `加载表列表失败：${e}`);
    }
  }, [addToast]);

  useEffect(() => { loadTables(); }, []);

  useEffect(() => { encodingRef.current = encoding; }, [encoding]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = (e.target as HTMLElement | null) ?? (document.activeElement as HTMLElement | null);
      const tagName = target?.tagName;
      const isEditable =
        tagName === "INPUT" ||
        tagName === "TEXTAREA" ||
        tagName === "SELECT" ||
        target?.isContentEditable;

      if (isEditable || dropModal || renameModal || exportModal || reEncodeModal) return;
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      if (!activeTable) return;

      e.preventDefault();
      setDropModal(true);
    };

    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [activeTable, dropModal, renameModal, exportModal, reEncodeModal]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;

    getCurrentWindow().onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === "enter" || payload.type === "over") {
        const paths: string[] = (payload as any).paths ?? [];
        const hasDbf = paths.some((p) => p.toLowerCase().endsWith(".dbf"));
        setIsDragging(hasDbf);
      } else if (payload.type === "drop") {
        setIsDragging(false);
        const paths: string[] = (payload as any).paths ?? [];
        const dbfPaths = paths.filter((p) => p.toLowerCase().endsWith(".dbf"));
        if (dbfPaths.length > 0) {
          handleDropFiles(dbfPaths);
        }
      } else {
        setIsDragging(false);
      }
    }).then((fn) => { unlisten = fn; });

    return () => { unlisten?.(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleDropFiles = useCallback(async (paths: string[]) => {
    const enc = encodingRef.current;
    let lastImported: string | null = null;
    let successCount = 0;
    const errors: string[] = [];

    for (const filePath of paths) {
      const fileName = filePath.split("/").pop() ?? filePath;
      const ch = new Channel<{ current: number; total: number }>();
      ch.onmessage = (msg) => {
        setImportProgress({ current: msg.current, total: msg.total, name: fileName });
      };
      try {
        const r = await invoke<{ table_name: string; row_count: number }>("import_dbf", {
          path: filePath,
          encoding: enc,
          tableNameHint: null,
          onProgress: ch,
        });
        lastImported = r.table_name;
        successCount++;
      } catch (e: any) {
        errors.push(`${fileName}: ${e}`);
      }
    }

    setImportProgress(null);
    await loadTables();
    if (lastImported) {
      setActiveTable(lastImported);
      setActiveTab("data");
    }
    if (successCount > 0) {
      addToast("success", `成功导入 ${successCount} 个文件`);
    }
    errors.forEach((msg) => addToast("error", `导入失败：${msg}`));
  }, [addToast, loadTables]);

  const handleImport = async () => {
    const selected = await open({
      multiple: true,
      filters: [{ name: "DBF 文件", extensions: ["dbf", "DBF"] }],
    });
    if (!selected) return;
    const paths = (Array.isArray(selected) ? selected : [selected]).filter((p) =>
      p.toLowerCase().endsWith(".dbf")
    );
    if (paths.length === 0) return;
    setImporting(true);
    await handleDropFiles(paths);
    setImporting(false);
  };

  const handleDrop = async () => {
    if (!activeTable) return;
    try {
      await invoke("drop_table", { tableName: activeTable });
      addToast("success", `已删除表 ${activeTable}`);
      setDropModal(false);
      const remaining = tables.filter((t) => t.table_name !== activeTable);
      setTables(remaining);
      setActiveTable(remaining.length > 0 ? remaining[0].table_name : null);
    } catch (e: any) {
      addToast("error", `删除失败：${e}`);
    }
  };

  const handleRenameConfirm = async (newName: string) => {
    setRenameModal(null);
    if (activeTable === renameModal) {
      setActiveTable(newName);
    }
    await loadTables();
  };

  const activeTableMeta = tables.find((t) => t.table_name === activeTable) ?? null;

  const activeSql = activeTable
    ? (sqlPerTable[activeTable] ?? `SELECT * FROM ${activeTable}`)
    : "SELECT * FROM ";

  const handleSqlChange = useCallback((sql: string) => {
    if (activeTable) setSqlPerTable((prev) => ({ ...prev, [activeTable]: sql }));
  }, [activeTable]);

  return (
    <>
      <div className="app-header">
        <span className="app-title">DBFView</span>
        <div className="toolbar-spacer" />
        <select
          className="select"
          value={encoding}
          onChange={(e) => setEncoding(e.target.value)}
          title="导入编码"
        >
          <option value="GBK">GBK</option>
          <option value="GB18030">GB18030</option>
          <option value="UTF-8">UTF-8</option>
          <option value="BIG5">Big5</option>
        </select>
        <button className="btn primary" onClick={handleImport} disabled={importing}>
          {importing ? <span className="loading-spinner" /> : "+"}
          {" "}导入 DBF
        </button>
      </div>

      <div className="app-body">
        {/* 左侧边栏 */}
        <div className="sidebar">
          <div className="sidebar-header">
            <span>数据表</span>
            <span style={{ color: "var(--text-muted)", fontSize: 11 }}>{tables.length}</span>
          </div>
          {importProgress && (
            <div className="import-progress">
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                <span style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {importProgress.name}
                </span>
                <span style={{ fontSize: 11, color: "var(--text-muted)", flexShrink: 0, marginLeft: 4 }}>
                  {importProgress.total > 0
                    ? `${Math.round((importProgress.current / importProgress.total) * 100)}%`
                    : `${importProgress.current.toLocaleString()} 行`}
                </span>
              </div>
              <div className="import-progress-track">
                <div
                  className="import-progress-fill"
                  style={{
                    width: importProgress.total > 0
                      ? `${Math.min(100, (importProgress.current / importProgress.total) * 100)}%`
                      : "50%",
                  }}
                />
              </div>
            </div>
          )}
          <div className="sidebar-list">
            {tables.map((t) => (
              <div
                key={t.table_name}
                className={`table-item ${t.table_name === activeTable ? "active" : ""}`}
                onClick={() => { setActiveTable(t.table_name); setActiveTab("data"); }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setContextMenu({ x: e.clientX, y: e.clientY, tableName: t.table_name });
                  setActiveTable(t.table_name);
                }}
              >
                <span className="table-item-icon">⊞</span>
                <span className="table-item-name" title={t.table_name}>{t.table_name}</span>
                <span className="table-item-count">{t.row_count.toLocaleString()}</span>
              </div>
            ))}
            {tables.length === 0 && (
              <div style={{ padding: "20px 10px", textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>
                暂无数据表<br />点击「导入 DBF」开始
              </div>
            )}
          </div>
        </div>

        {/* 主内容区 */}
        <div className="main-content">
          {!activeTableMeta ? (
            <div className="empty-state">
              <div style={{ fontSize: 48 }}>🗄</div>
              <h2>DBFView</h2>
              <p>选择编码后，点击「导入 DBF」按钮导入 .dbf 文件</p>
              <button className="btn primary" onClick={handleImport}>
                + 导入 DBF 文件
              </button>
            </div>
          ) : (
            <>
              {/* Tab 栏 */}
              <div className="tab-bar">
                {(["data", "schema", "sql"] as const).map((tab) => (
                  <div
                    key={tab}
                    className={`tab ${activeTab === tab ? "active" : ""}`}
                    onClick={() => setActiveTab(tab)}
                  >
                    {tab === "data" ? "📋 数据" : tab === "schema" ? "📐 结构" : "📝 SQL"}
                  </div>
                ))}
                <div className="toolbar-spacer" />
                {activeTab !== "sql" && (
                  <div style={{ display: "flex", gap: 4, alignItems: "center", padding: "0 6px" }}>
                    <button
                      className="btn"
                      style={{ fontSize: 11, padding: "2px 8px" }}
                      onClick={() => setExportModal(true)}
                    >
                      ↓ 导出
                    </button>
                    <button
                      className="btn"
                      style={{ fontSize: 11, padding: "2px 8px" }}
                      onClick={() => setReEncodeModal(true)}
                      title="切换编码（重新读取源文件）"
                    >
                      ⟲ 编码
                    </button>
                    <button
                      className="btn danger"
                      style={{ fontSize: 11, padding: "2px 8px" }}
                      onClick={() => setDropModal(true)}
                    >
                      ✕ 删除
                    </button>
                  </div>
                )}
              </div>

              {/* Tab 内容 */}
              <div className="tab-content">
                {activeTab === "data" && <TableView table={activeTableMeta} addToast={addToast} />}
                {activeTab === "schema" && <SchemaView table={activeTableMeta} />}
                {activeTab === "sql" && (
                  <SqlView
                    addToast={addToast}
                    initialSql={activeSql}
                    onSqlChange={handleSqlChange}
                    tables={tables}
                  />
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* 状态栏 */}
      <div className="status-bar">
        {activeTableMeta && (
          <>
            <span className="status-item">⊞ {activeTableMeta.table_name}</span>
            <span className="status-item">行数：{activeTableMeta.row_count.toLocaleString()}</span>
            <span className="status-item">列数：{activeTableMeta.columns.length}</span>
            <span className="status-item">编码：{activeTableMeta.encoding}</span>
          </>
        )}
        <div style={{ flex: 1 }} />
        <span style={{ color: "var(--text-dim)" }}>DBFView v0.1</span>
      </div>

      {/* Modals */}
      {exportModal && activeTableMeta && (
        <ExportModal
          table={activeTableMeta}
          onClose={() => setExportModal(false)}
          addToast={addToast}
        />
      )}
      {reEncodeModal && activeTableMeta && (
        <ReEncodeModal
          table={activeTableMeta}
          onClose={() => setReEncodeModal(false)}
          onDone={() => { setReEncodeModal(false); loadTables(); }}
          addToast={addToast}
        />
      )}
      {dropModal && activeTable && (
        <DropConfirmModal
          tableName={activeTable}
          onConfirm={handleDrop}
          onClose={() => setDropModal(false)}
        />
      )}
      {renameModal && (
        <RenameModal
          oldName={renameModal}
          onClose={() => setRenameModal(null)}
          onDone={handleRenameConfirm}
          addToast={addToast}
        />
      )}

      {/* 右键菜单 */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onRename={() => setRenameModal(contextMenu.tableName)}
          onDelete={() => setDropModal(true)}
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* Toast 通知 */}
      <ToastContainer toasts={toasts} onRemove={removeToast} />

      {/* 拖拽覆盖层 */}
      {isDragging && (
        <div className="drop-overlay">
          <div className="drop-overlay-box">
            <div className="drop-overlay-icon">📂</div>
            <div className="drop-overlay-title">松开以导入 DBF 文件</div>
            <div className="drop-overlay-hint">编码：{encoding}　· 支持同时拖入多个文件</div>
          </div>
        </div>
      )}
    </>
  );
}
