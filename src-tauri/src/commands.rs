use std::path::Path;
use std::sync::Mutex;

use rusqlite::Connection;
use serde::Serialize;
use tauri::{ipc::Channel, State};

use crate::db::{
    delete_table_meta, get_table_meta, list_tables, make_safe_table_name, save_table_meta,
    ColumnMeta, TableMeta,
};
use crate::dbf::import_dbf_to_sqlite;
use crate::export::{export_csv, export_excel, export_mysql_sql};
use crate::export_dbf::export_dbf;

pub struct AppState {
    pub db: Mutex<Connection>,
}

// ---- 返回类型 ----

#[derive(Serialize)]
pub struct ImportResponse {
    pub table_name: String,
    pub row_count: i64,
    pub deleted_count: i64,
    pub columns: Vec<ColumnMeta>,
}

#[derive(Serialize)]
pub struct QueryResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<serde_json::Value>>,
    pub rowids: Vec<i64>,
    pub total_rows: i64,
    pub page: u32,
    pub page_size: u32,
}

// ---- 命令 ----

/// 导入 DBF 文件，通过 Channel 实时上报进度
#[tauri::command]
pub fn import_dbf(
    state: State<AppState>,
    path: String,
    encoding: String,
    table_name_hint: Option<String>,
    on_progress: Channel<serde_json::Value>,
) -> Result<ImportResponse, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let file_path = Path::new(&path);

    // 生成安全表名
    let stem = file_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "table".to_string());
    let base = table_name_hint.as_deref().unwrap_or(&stem);
    let table_name = make_safe_table_name(&db, base).map_err(|e| e.to_string())?;

    // 导入，每 500 行向前端推送一次进度
    let result = import_dbf_to_sqlite(
        &db, file_path, &table_name, &encoding,
        &|current, total| {
            let _ = on_progress.send(serde_json::json!({ "current": current, "total": total }));
        },
    ).map_err(|e| e.to_string())?;

    // 保存元数据
    save_table_meta(&db, &result.table_meta).map_err(|e| e.to_string())?;

    Ok(ImportResponse {
        table_name: result.table_meta.table_name,
        row_count: result.table_meta.row_count,
        deleted_count: result.deleted_count,
        columns: result.table_meta.columns,
    })
}

/// 获取所有已导入的表列表
#[tauri::command]
pub fn get_tables(state: State<AppState>) -> Result<Vec<TableMeta>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    list_tables(&db).map_err(|e| e.to_string())
}

/// 将排序参数拼成 ORDER BY 子句；对列名做最小化转义防注入
fn build_order_clause(sort_col: Option<&str>, sort_dir: Option<&str>) -> String {
    match sort_col {
        Some(col) if !col.trim().is_empty() => {
            let safe_col = col.replace('"', "");
            let dir = if sort_dir.map(|d| d.eq_ignore_ascii_case("desc")).unwrap_or(false) {
                "DESC"
            } else {
                "ASC"
            };
            format!(r#" ORDER BY "{}" {}"#, safe_col, dir)
        }
        _ => String::new(),
    }
}

/// 获取表数据（分页 + 全文搜索 + 排序）
#[tauri::command]
pub fn get_table_data(
    state: State<AppState>,
    table_name: String,
    page: u32,
    page_size: u32,
    search: Option<String>,
    sort_col: Option<String>,
    sort_dir: Option<String>,
) -> Result<QueryResult, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let page_size = page_size.max(1).min(1000);
    let offset = page.saturating_sub(1) * page_size;
    let order = build_order_clause(sort_col.as_deref(), sort_dir.as_deref());

    // 获取表的列信息
    let meta = get_table_meta(&db, &table_name)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("表不存在: {}", table_name))?;

    let (_where_clause, count_sql, data_sql) = if let Some(ref kw) = search {
        if kw.is_empty() {
            build_paginated_sql(&table_name, None, offset, page_size, &order)
        } else {
            build_search_sql(&table_name, kw, &meta, offset, page_size, &order)
        }
    } else {
        build_paginated_sql(&table_name, None, offset, page_size, &order)
    };

    let total_rows: i64 = db
        .query_row(&count_sql, [], |row| row.get(0))
        .map_err(|e| e.to_string())?;

    query_rows(&db, &data_sql, &[], page, page_size, total_rows, true)
        .map_err(|e| e.to_string())
}

fn build_paginated_sql(
    table_name: &str,
    where_clause: Option<&str>,
    offset: u32,
    page_size: u32,
    order: &str,
) -> (String, String, String) {
    let w = where_clause
        .map(|w| format!(" WHERE {}", w))
        .unwrap_or_default();
    let count = format!(r#"SELECT COUNT(*) FROM "{}"{}"#, table_name, w);
    // 首列为 rowid，用于行编辑操作
    let data = format!(
        r#"SELECT rowid, * FROM "{}"{}{} LIMIT {} OFFSET {}"#,
        table_name, w, order, page_size, offset
    );
    (w, count, data)
}

fn build_search_sql(
    table_name: &str,
    keyword: &str,
    meta: &TableMeta,
    offset: u32,
    page_size: u32,
    order: &str,
) -> (String, String, String) {
    // CAST 所有列为 TEXT 并用 LIKE 搜索
    let esc_kw = keyword.replace('\'', "''").replace('%', "\\%").replace('_', "\\_");
    let conditions: Vec<String> = meta
        .columns
        .iter()
        .map(|c| format!(r#"CAST("{}" AS TEXT) LIKE '%{}%' ESCAPE '\'"#, c.name, esc_kw))
        .collect();
    let where_clause = format!("({})", conditions.join(" OR "));
    let count = format!(r#"SELECT COUNT(*) FROM "{}" WHERE {}"#, table_name, where_clause);
    let data = format!(
        r#"SELECT rowid, * FROM "{}" WHERE {}{} LIMIT {} OFFSET {}"#,
        table_name, where_clause, order, page_size, offset
    );
    (where_clause, count, data)
}

/// 执行 SQL 查询（V1 只读，SELECT），支持分页 + 排序
#[tauri::command]
pub fn execute_query(
    state: State<AppState>,
    sql: String,
    page: Option<u32>,
    load_all: Option<bool>,
    sort_col: Option<String>,
    sort_dir: Option<String>,
) -> Result<QueryResult, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;

    // 安全检查：只允许 SELECT
    if !sql.trim().to_uppercase().starts_with("SELECT") {
        return Err("V1 版本只支持 SELECT 查询".to_string());
    }

    let page = page.unwrap_or(1).max(1);
    let page_size: u32 = if load_all.unwrap_or(false) { 5000 } else { 500 };
    let offset = (page - 1) * page_size;
    let order = build_order_clause(sort_col.as_deref(), sort_dir.as_deref());

    // 先获取总行数（失败时返回 -1，前端显示"未知"）
    let count_sql = format!("SELECT COUNT(*) FROM ({}) __q", sql.trim());
    let total_rows: i64 = db
        .query_row(&count_sql, [], |row| row.get(0))
        .unwrap_or(-1);

    // 分页 + 排序查询
    let paged_sql = format!(
        "SELECT * FROM ({}) __q{} LIMIT {} OFFSET {}",
        sql.trim(), order, page_size, offset
    );

    query_rows(&db, &paged_sql, &[], page, page_size, total_rows, false).map_err(|e| e.to_string())
}

fn query_rows(
    conn: &Connection,
    sql: &str,
    _params: &[&dyn rusqlite::ToSql],
    page: u32,
    page_size: u32,
    total_rows: i64,
    with_rowid: bool,
) -> anyhow::Result<QueryResult> {
    let mut stmt = conn.prepare(sql)?;
    let col_count = stmt.column_count();

    // with_rowid=true 时，第 0 列是 rowid，数据列从索引 1 开始
    let data_start = if with_rowid { 1 } else { 0 };
    let columns: Vec<String> = (data_start..col_count)
        .map(|i| stmt.column_name(i).unwrap_or("").to_string())
        .collect();

    let mut rows_data: Vec<Vec<serde_json::Value>> = Vec::new();
    let mut rowids: Vec<i64> = Vec::new();
    let mut query_iter = stmt.query([])?;
    while let Some(row) = query_iter.next()? {
        if with_rowid {
            let rid: i64 = row.get(0).unwrap_or(0);
            rowids.push(rid);
        }
        let row_vec: Vec<serde_json::Value> = (data_start..col_count)
            .map(|i| {
                let v: rusqlite::types::Value = row.get(i).unwrap_or(rusqlite::types::Value::Null);
                sqlite_value_to_json(v)
            })
            .collect();
        rows_data.push(row_vec);
        if rows_data.len() >= page_size as usize {
            break;
        }
    }

    let actual_total = if total_rows < 0 { -1i64 } else { total_rows };

    Ok(QueryResult {
        columns,
        rows: rows_data,
        rowids,
        total_rows: actual_total,
        page,
        page_size,
    })
}

fn sqlite_value_to_json(v: rusqlite::types::Value) -> serde_json::Value {
    match v {
        rusqlite::types::Value::Null => serde_json::Value::Null,
        rusqlite::types::Value::Integer(n) => serde_json::Value::Number(n.into()),
        rusqlite::types::Value::Real(f) => {
            serde_json::Number::from_f64(f)
                .map(serde_json::Value::Number)
                .unwrap_or(serde_json::Value::Null)
        }
        rusqlite::types::Value::Text(s) => serde_json::Value::String(s),
        rusqlite::types::Value::Blob(_) => serde_json::Value::Null,
    }
}

/// 获取表结构（列信息）
#[tauri::command]
pub fn get_table_schema(
    state: State<AppState>,
    table_name: String,
) -> Result<Vec<ColumnMeta>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let meta = get_table_meta(&db, &table_name)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("表不存在: {}", table_name))?;
    Ok(meta.columns)
}

/// 重命名表（SQLite ALTER TABLE RENAME + 更新元数据）
#[tauri::command]
pub fn rename_table(
    state: State<AppState>,
    old_name: String,
    new_name: String,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;

    // 检查新名称是否已存在
    let exists: bool = db
        .query_row(
            "SELECT COUNT(*) FROM _dbfview_meta WHERE table_name = ?1",
            rusqlite::params![new_name],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0)
        > 0;
    if exists {
        return Err(format!("表名「{}」已存在", new_name));
    }

    // 重命名 SQLite 表
    db.execute(
        &format!(r#"ALTER TABLE "{}" RENAME TO "{}""#, old_name, new_name),
        [],
    )
    .map_err(|e| e.to_string())?;

    // 更新元数据
    db.execute(
        "UPDATE _dbfview_meta SET table_name = ?1 WHERE table_name = ?2",
        rusqlite::params![new_name, old_name],
    )
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// 删除表（清空 SQLite 表 + 元数据）
#[tauri::command]
pub fn drop_table(state: State<AppState>, table_name: String) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.execute(&format!(r#"DROP TABLE IF EXISTS "{}""#, table_name), [])
        .map_err(|e| e.to_string())?;
    delete_table_meta(&db, &table_name).map_err(|e| e.to_string())?;
    Ok(())
}

/// 重新以新编码导入（重新读取源文件）
#[tauri::command]
pub fn re_encode_table(
    state: State<AppState>,
    table_name: String,
    new_encoding: String,
) -> Result<ImportResponse, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;

    // 查原文件路径
    let meta = get_table_meta(&db, &table_name)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("表不存在: {}", table_name))?;

    let source_path = std::path::PathBuf::from(&meta.source_path);
    if !source_path.exists() {
        return Err(format!("源文件不存在，无法重新编码: {}", meta.source_path));
    }

    // 删旧表
    db.execute(&format!(r#"DROP TABLE IF EXISTS "{}""#, table_name), [])
        .map_err(|e| e.to_string())?;
    delete_table_meta(&db, &table_name).map_err(|e| e.to_string())?;

    // 重新导入（不需要进度上报）
    let result =
        import_dbf_to_sqlite(&db, &source_path, &table_name, &new_encoding, &|_, _| {})
            .map_err(|e| e.to_string())?;
    save_table_meta(&db, &result.table_meta).map_err(|e| e.to_string())?;

    Ok(ImportResponse {
        table_name: result.table_meta.table_name,
        row_count: result.table_meta.row_count,
        deleted_count: result.deleted_count,
        columns: result.table_meta.columns,
    })
}

/// 导出 CSV
#[tauri::command]
pub fn do_export_csv(
    state: State<AppState>,
    table_name: String,
    output_path: String,
    custom_sql: Option<String>,
) -> Result<u64, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let sql = custom_sql
        .unwrap_or_else(|| format!(r#"SELECT * FROM "{}""#, table_name));
    export_csv(&db, &sql, Path::new(&output_path)).map_err(|e| e.to_string())
}

/// 导出 Excel
#[tauri::command]
pub fn do_export_excel(
    state: State<AppState>,
    table_name: String,
    output_path: String,
    custom_sql: Option<String>,
) -> Result<u64, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let sql = custom_sql
        .unwrap_or_else(|| format!(r#"SELECT * FROM "{}""#, table_name));
    export_excel(&db, &sql, Path::new(&output_path), &table_name)
        .map_err(|e| e.to_string())
}

/// 导出 MySQL SQL 文件
#[tauri::command]
pub fn do_export_sql(
    state: State<AppState>,
    table_name: String,
    output_path: String,
    include_drop: bool,
) -> Result<u64, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let meta = get_table_meta(&db, &table_name)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("表不存在: {}", table_name))?;
    export_mysql_sql(&db, &meta, Path::new(&output_path), include_drop)
        .map_err(|e| e.to_string())
}

// ---- 行编辑命令 ----

/// 将 JSON 值转换为 SQLite 值；空字符串转为 NULL
fn json_to_sqlite_value(v: &serde_json::Value) -> rusqlite::types::Value {
    match v {
        serde_json::Value::Null => rusqlite::types::Value::Null,
        serde_json::Value::Bool(b) => rusqlite::types::Value::Integer(if *b { 1 } else { 0 }),
        serde_json::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                rusqlite::types::Value::Integer(i)
            } else if let Some(f) = n.as_f64() {
                rusqlite::types::Value::Real(f)
            } else {
                rusqlite::types::Value::Null
            }
        }
        serde_json::Value::String(s) => {
            if s.is_empty() {
                rusqlite::types::Value::Null
            } else {
                rusqlite::types::Value::Text(s.clone())
            }
        }
        _ => rusqlite::types::Value::Null,
    }
}

/// 重新计算行数并更新元数据
fn update_row_count(conn: &Connection, table_name: &str) -> anyhow::Result<()> {
    let count: i64 = conn.query_row(
        &format!(r#"SELECT COUNT(*) FROM "{}""#, table_name),
        [],
        |row| row.get(0),
    )?;
    conn.execute(
        "UPDATE _dbfview_meta SET row_count = ?1 WHERE table_name = ?2",
        rusqlite::params![count, table_name],
    )?;
    Ok(())
}

/// 插入新行，返回新行的 rowid
#[tauri::command]
pub fn insert_row(
    state: State<AppState>,
    table_name: String,
    values: serde_json::Value,
) -> Result<i64, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let obj = values.as_object().ok_or("values 必须是对象")?;
    if obj.is_empty() {
        return Err("至少需要一个字段值".to_string());
    }

    let safe_table = table_name.replace('"', "");
    let cols: Vec<String> = obj.keys()
        .map(|k| format!(r#""{}""#, k.replace('"', "")))
        .collect();
    let placeholders: Vec<String> = (1..=obj.len()).map(|i| format!("?{}", i)).collect();
    let sql = format!(
        r#"INSERT INTO "{}" ({}) VALUES ({})"#,
        safe_table, cols.join(", "), placeholders.join(", ")
    );

    let params: Vec<rusqlite::types::Value> = obj.values()
        .map(json_to_sqlite_value)
        .collect();
    let params_refs: Vec<&dyn rusqlite::ToSql> = params.iter()
        .map(|v| v as &dyn rusqlite::ToSql)
        .collect();

    db.execute(&sql, params_refs.as_slice()).map_err(|e| e.to_string())?;
    let rowid = db.last_insert_rowid();

    update_row_count(&db, &table_name).map_err(|e| e.to_string())?;
    Ok(rowid)
}

/// 更新指定 rowid 的行
#[tauri::command]
pub fn update_row(
    state: State<AppState>,
    table_name: String,
    rowid: i64,
    values: serde_json::Value,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let obj = values.as_object().ok_or("values 必须是对象")?;
    if obj.is_empty() {
        return Err("至少需要一个字段值".to_string());
    }

    let safe_table = table_name.replace('"', "");
    let set_clauses: Vec<String> = obj.keys()
        .enumerate()
        .map(|(i, k)| format!(r#""{}" = ?{}"#, k.replace('"', ""), i + 1))
        .collect();
    let rowid_idx = obj.len() + 1;
    let sql = format!(
        r#"UPDATE "{}" SET {} WHERE rowid = ?{}"#,
        safe_table, set_clauses.join(", "), rowid_idx
    );

    let mut params: Vec<rusqlite::types::Value> = obj.values()
        .map(json_to_sqlite_value)
        .collect();
    params.push(rusqlite::types::Value::Integer(rowid));
    let params_refs: Vec<&dyn rusqlite::ToSql> = params.iter()
        .map(|v| v as &dyn rusqlite::ToSql)
        .collect();

    db.execute(&sql, params_refs.as_slice()).map_err(|e| e.to_string())?;
    Ok(())
}

/// 删除指定 rowid 集合的行，返回实际删除数
#[tauri::command]
pub fn delete_rows(
    state: State<AppState>,
    table_name: String,
    rowids: Vec<i64>,
) -> Result<u64, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    if rowids.is_empty() {
        return Ok(0);
    }

    let safe_table = table_name.replace('"', "");
    let placeholders: Vec<String> = (1..=rowids.len()).map(|i| format!("?{}", i)).collect();
    let sql = format!(
        r#"DELETE FROM "{}" WHERE rowid IN ({})"#,
        safe_table, placeholders.join(", ")
    );

    let params_refs: Vec<&dyn rusqlite::ToSql> = rowids.iter()
        .map(|r| r as &dyn rusqlite::ToSql)
        .collect();

    let deleted = db.execute(&sql, params_refs.as_slice()).map_err(|e| e.to_string())?;
    update_row_count(&db, &table_name).map_err(|e| e.to_string())?;
    Ok(deleted as u64)
}

/// 导出 DBF 文件（保留原始字段类型和编码）
#[tauri::command]
pub fn do_export_dbf(
    state: State<AppState>,
    table_name: String,
    output_path: String,
    encoding: Option<String>,
) -> Result<u64, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let meta = get_table_meta(&db, &table_name)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("表不存在: {}", table_name))?;
    let enc = encoding.unwrap_or_else(|| meta.encoding.clone());
    export_dbf(&db, &table_name, Path::new(&output_path), &enc, &meta.columns)
        .map_err(|e| e.to_string())
}
