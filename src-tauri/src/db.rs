use anyhow::{Context, Result};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ColumnMeta {
    pub name: String,
    pub dbf_type: String,
    pub sqlite_type: String,
    pub length: u32,
    pub decimal_places: u32,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct TableMeta {
    pub table_name: String,
    pub original_name: String,
    pub source_path: String,
    pub source_size: i64,
    pub source_mtime: i64,
    pub encoding: String,
    pub imported_at: String,
    pub row_count: i64,
    pub columns: Vec<ColumnMeta>,
}

pub fn open_db(data_dir: &std::path::Path) -> Result<Connection> {
    std::fs::create_dir_all(data_dir)?;
    let db_path = data_dir.join("dbfview.db");
    let conn = Connection::open(&db_path)
        .with_context(|| format!("无法打开数据库: {:?}", db_path))?;

    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")?;
    init_meta_table(&conn)?;
    Ok(conn)
}

fn init_meta_table(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS _dbfview_meta (
            table_name   TEXT PRIMARY KEY,
            original_name TEXT NOT NULL,
            source_path  TEXT NOT NULL,
            source_size  INTEGER NOT NULL DEFAULT 0,
            source_mtime INTEGER NOT NULL DEFAULT 0,
            encoding     TEXT NOT NULL DEFAULT 'GBK',
            imported_at  TEXT NOT NULL,
            row_count    INTEGER NOT NULL DEFAULT 0,
            columns_json TEXT NOT NULL DEFAULT '[]'
        )",
    )?;
    Ok(())
}

pub fn save_table_meta(conn: &Connection, meta: &TableMeta) -> Result<()> {
    let columns_json = serde_json::to_string(&meta.columns)?;
    conn.execute(
        "INSERT OR REPLACE INTO _dbfview_meta
         (table_name, original_name, source_path, source_size, source_mtime,
          encoding, imported_at, row_count, columns_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            meta.table_name,
            meta.original_name,
            meta.source_path,
            meta.source_size,
            meta.source_mtime,
            meta.encoding,
            meta.imported_at,
            meta.row_count,
            columns_json,
        ],
    )?;
    Ok(())
}

pub fn list_tables(conn: &Connection) -> Result<Vec<TableMeta>> {
    let mut stmt = conn.prepare(
        "SELECT table_name, original_name, source_path, source_size, source_mtime,
                encoding, imported_at, row_count, columns_json
         FROM _dbfview_meta ORDER BY imported_at DESC",
    )?;
    let rows = stmt.query_map([], |row| {
        let columns_json: String = row.get(8)?;
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, i64>(4)?,
            row.get::<_, String>(5)?,
            row.get::<_, String>(6)?,
            row.get::<_, i64>(7)?,
            columns_json,
        ))
    })?;

    let mut tables = Vec::new();
    for row in rows {
        let (table_name, original_name, source_path, source_size, source_mtime,
             encoding, imported_at, row_count, columns_json) = row?;
        let columns: Vec<ColumnMeta> = serde_json::from_str(&columns_json).unwrap_or_default();
        tables.push(TableMeta {
            table_name,
            original_name,
            source_path,
            source_size,
            source_mtime,
            encoding,
            imported_at,
            row_count,
            columns,
        });
    }
    Ok(tables)
}

pub fn delete_table_meta(conn: &Connection, table_name: &str) -> Result<()> {
    conn.execute(
        "DELETE FROM _dbfview_meta WHERE table_name = ?1",
        params![table_name],
    )?;
    Ok(())
}

pub fn get_table_meta(conn: &Connection, table_name: &str) -> Result<Option<TableMeta>> {
    let mut stmt = conn.prepare(
        "SELECT table_name, original_name, source_path, source_size, source_mtime,
                encoding, imported_at, row_count, columns_json
         FROM _dbfview_meta WHERE table_name = ?1",
    )?;
    let mut rows = stmt.query_map(params![table_name], |row| {
        let columns_json: String = row.get(8)?;
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, i64>(4)?,
            row.get::<_, String>(5)?,
            row.get::<_, String>(6)?,
            row.get::<_, i64>(7)?,
            columns_json,
        ))
    })?;

    if let Some(row) = rows.next() {
        let (table_name, original_name, source_path, source_size, source_mtime,
             encoding, imported_at, row_count, columns_json) = row?;
        let columns: Vec<ColumnMeta> = serde_json::from_str(&columns_json).unwrap_or_default();
        Ok(Some(TableMeta {
            table_name,
            original_name,
            source_path,
            source_size,
            source_mtime,
            encoding,
            imported_at,
            row_count,
            columns,
        }))
    } else {
        Ok(None)
    }
}

/// 生成安全的 SQLite 表名（从 DBF 文件名派生，冲突时加后缀）
pub fn make_safe_table_name(conn: &Connection, filename_stem: &str) -> Result<String> {
    let base = sanitize_identifier(filename_stem);
    let base = if base.is_empty() { "table".to_string() } else { base };

    let exists = |name: &str| -> bool {
        conn.query_row(
            "SELECT COUNT(*) FROM _dbfview_meta WHERE table_name = ?1",
            params![name],
            |row| row.get::<_, i64>(0),
        ).unwrap_or(0) > 0
    };

    if !exists(&base) {
        return Ok(base);
    }
    for i in 1..=999 {
        let candidate = format!("{}_{}", base, i);
        if !exists(&candidate) {
            return Ok(candidate);
        }
    }
    anyhow::bail!("无法生成唯一表名: {}", base)
}

/// 将任意字符串转为合法的 SQL 标识符（字母/数字/下划线，不以数字开头）
fn sanitize_identifier(s: &str) -> String {
    let s: String = s
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '_' })
        .collect();
    let s = s.trim_matches('_').to_string();
    if s.starts_with(|c: char| c.is_ascii_digit()) {
        format!("t_{}", s)
    } else {
        s
    }
}
