use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use anyhow::{Context, Result};
use dbase::FieldValue;
use rusqlite::{Connection, types::Value as SqlValue};

use crate::db::{ColumnMeta, TableMeta};

/// DBF 字段描述符（手动解析 header，用于获取 num_decimal_places）
struct DbfFieldDesc {
    name: String,
    _field_type: char,
    length: u8,
    decimal_places: u8,
}

/// 从 DBF 文件 header 解析字段描述符（只读 header，不解码记录）
fn parse_dbf_header(path: &Path) -> Result<Vec<DbfFieldDesc>> {
    let mut file = std::fs::File::open(path)?;

    // 读取 header size（bytes 8-9，小端 uint16）
    let mut buf2 = [0u8; 2];
    file.seek(SeekFrom::Start(8))?;
    file.read_exact(&mut buf2)?;
    let header_size = u16::from_le_bytes(buf2) as usize;

    if header_size < 33 {
        return Ok(vec![]);
    }

    // 读取字段描述符区域（从 byte 32 到 header 末尾，排除最后一字节的 0x0D 终止符）
    let field_area_size = header_size.saturating_sub(33); // 33 = 32 header + 1 terminator
    if field_area_size == 0 {
        return Ok(vec![]);
    }

    file.seek(SeekFrom::Start(32))?;
    let mut field_data = vec![0u8; field_area_size];
    file.read_exact(&mut field_data)?;

    let num_fields = field_area_size / 32;
    let mut fields = Vec::with_capacity(num_fields);

    for i in 0..num_fields {
        let offset = i * 32;
        if offset + 32 > field_data.len() {
            break;
        }

        // 字段名：bytes 0-10，null 终止
        let name_bytes = &field_data[offset..offset + 11];
        let name_end = name_bytes.iter().position(|&b| b == 0).unwrap_or(11);
        let name = String::from_utf8_lossy(&name_bytes[..name_end])
            .trim()
            .to_uppercase();

        if name.is_empty() {
            break; // 遇到终止符区域
        }

        let field_type = field_data[offset + 11] as char;
        let length = field_data[offset + 16];
        let decimal_places = field_data[offset + 17];

        fields.push(DbfFieldDesc {
            name,
            _field_type: field_type,
            length,
            decimal_places,
        });
    }

    Ok(fields)
}

/// DBF 字段类型 → SQLite 列类型
fn dbf_type_to_sqlite(field_type: char, decimal_places: u8) -> &'static str {
    match field_type {
        'C' => "TEXT",
        'N' => {
            if decimal_places == 0 {
                "INTEGER"
            } else {
                "TEXT" // 保留原始精度（货币等）
            }
        }
        'F' => "REAL",
        'I' => "INTEGER",
        'B' => "REAL",
        'Y' => "TEXT", // Currency，保留精度
        'L' => "INTEGER",
        'D' => "TEXT", // ISO 8601 日期
        'T' => "TEXT", // DateTime
        'M' => "TEXT", // Memo
        _ => "TEXT",
    }
}

/// FieldValue → SQLite Value
fn field_value_to_sql(
    value: &FieldValue,
    _field_type: char,
    decimal_places: u8,
) -> SqlValue {
    match value {
        FieldValue::Character(Some(s)) => SqlValue::Text(s.clone()),
        FieldValue::Character(None) => SqlValue::Null,

        FieldValue::Numeric(Some(n)) => {
            if decimal_places == 0 {
                SqlValue::Integer(*n as i64)
            } else {
                // 以原始位数格式化回字符串，保留精度
                SqlValue::Text(format!("{:.prec$}", n, prec = decimal_places as usize))
            }
        }
        FieldValue::Numeric(None) => SqlValue::Null,

        FieldValue::Float(Some(f)) => SqlValue::Real(*f as f64),
        FieldValue::Float(None) => SqlValue::Null,

        FieldValue::Integer(i) => SqlValue::Integer(*i as i64),
        FieldValue::Double(d) => SqlValue::Real(*d),
        FieldValue::Currency(c) => SqlValue::Text(format!("{:.4}", c)),

        FieldValue::Logical(Some(b)) => SqlValue::Integer(if *b { 1 } else { 0 }),
        FieldValue::Logical(None) => SqlValue::Null,

        FieldValue::Date(Some(d)) => {
            // time::Date
            let month = d.month() as u8;
            SqlValue::Text(format!("{:04}-{:02}-{:02}", d.year(), month, d.day()))
        }
        FieldValue::Date(None) => SqlValue::Null,

        FieldValue::DateTime(dt) => SqlValue::Text(format!("{:?}", dt)),
        FieldValue::Memo(s) => SqlValue::Text(s.clone()),
    }
}

pub struct ImportResult {
    pub table_meta: TableMeta,
    pub deleted_count: i64,
}

/// 将 DBF 文件导入 SQLite，返回导入结果
pub fn import_dbf_to_sqlite(
    conn: &Connection,
    path: &Path,
    table_name: &str,
    encoding_name: &str,
    on_progress: &dyn Fn(u64, u64),
) -> Result<ImportResult> {
    // 1. 获取文件元信息
    let metadata = std::fs::metadata(path)?;
    let source_size = metadata.len() as i64;

    // 读 DBF header bytes 4-7（总记录数，小端 u32），用于进度上报
    let total_records: u64 = {
        let mut f = std::fs::File::open(path)?;
        let mut buf = [0u8; 8];
        if f.read_exact(&mut buf).is_ok() {
            u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]) as u64
        } else {
            0
        }
    };
    let source_mtime = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    // 2. 解析 header 获取精度信息
    let field_descs = parse_dbf_header(path)
        .context("解析 DBF header 失败")?;

    let decimal_map: HashMap<String, u8> = field_descs
        .iter()
        .map(|f| (f.name.clone(), f.decimal_places))
        .collect();

    let type_map: HashMap<String, char> = field_descs
        .iter()
        .map(|f| (f.name.clone(), f._field_type))
        .collect();

    let length_map: HashMap<String, u8> = field_descs
        .iter()
        .map(|f| (f.name.clone(), f.length))
        .collect();

    // 3. 用 dbase + encoding_rs 打开文件并读取字段信息
    let reader = make_dbase_reader(path, encoding_name)?;
    let fields: Vec<(String, String, u32, u32)> = reader
        .fields()
        .iter()
        .map(|f| {
            let name = f.name().to_uppercase();
            let ft = *type_map.get(&name).unwrap_or(&'C');
            let dp = *decimal_map.get(&name).unwrap_or(&0);
            let len = *length_map.get(&name).unwrap_or(&0) as u32;
            let sqlite_type = dbf_type_to_sqlite(ft, dp).to_string();
            (name, sqlite_type, len, dp as u32)
        })
        .collect();

    // 4. 构建 CREATE TABLE 语句
    let columns_def: Vec<String> = fields
        .iter()
        .map(|(name, sqlite_type, _, _)| format!(r#""{}" {}"#, name, sqlite_type))
        .collect();
    let create_sql = format!(
        r#"DROP TABLE IF EXISTS "{}"; CREATE TABLE "{}" ({})"#,
        table_name,
        table_name,
        columns_def.join(", ")
    );
    conn.execute_batch(&create_sql)?;

    // 5. 批量插入（500 行/事务）
    let placeholders: Vec<String> = (1..=fields.len()).map(|i| format!("?{}", i)).collect();
    let insert_sql = format!(
        r#"INSERT INTO "{}" VALUES ({})"#,
        table_name,
        placeholders.join(", ")
    );

    let mut reader = make_dbase_reader(path, encoding_name)?;

    let mut row_count: i64 = 0;
    let mut deleted_count: i64 = 0;
    let mut batch: Vec<Vec<SqlValue>> = Vec::with_capacity(500);

    for record_result in reader.iter_records() {
        match record_result {
            Ok(record) => {
                let row: Vec<SqlValue> = fields
                    .iter()
                    .map(|(name, _, _, decimal_places)| {
                        let ft = *type_map.get(name).unwrap_or(&'C');
                        match record.get(name) {
                            Some(v) => field_value_to_sql(v, ft, *decimal_places as u8),
                            None => SqlValue::Null,
                        }
                    })
                    .collect();
                batch.push(row);
                row_count += 1;

                if batch.len() >= 500 {
                    flush_batch(conn, &insert_sql, &batch)?;
                    batch.clear();
                    on_progress(row_count as u64, total_records);
                }
            }
            Err(e) => {
                // 跳过读取错误的记录（通常是软删除或损坏记录）
                let msg = format!("{}", e);
                if msg.contains("deleted") || msg.contains("skip") {
                    deleted_count += 1;
                } else {
                    deleted_count += 1; // 容错，计入 deleted
                }
            }
        }
    }

    if !batch.is_empty() {
        flush_batch(conn, &insert_sql, &batch)?;
        on_progress(row_count as u64, total_records);
    }

    // 6. 构建列元数据
    let columns: Vec<ColumnMeta> = fields
        .iter()
        .map(|(name, sqlite_type, length, decimal_places)| {
            let ft = *type_map.get(name).unwrap_or(&'C');
            ColumnMeta {
                name: name.clone(),
                dbf_type: ft.to_string(),
                sqlite_type: sqlite_type.clone(),
                length: *length,
                decimal_places: *decimal_places,
            }
        })
        .collect();

    let now = chrono_now();
    let table_meta = TableMeta {
        table_name: table_name.to_string(),
        original_name: path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default(),
        source_path: path.to_string_lossy().to_string(),
        source_size,
        source_mtime,
        encoding: encoding_name.to_string(),
        imported_at: now,
        row_count,
        columns,
    };

    Ok(ImportResult {
        table_meta,
        deleted_count,
    })
}

/// 根据编码名称构建 dbase Reader
/// 自动检测并加载同目录下的 Memo 关联文件（.dbt / .fpt / .DBT / .FPT）
/// 若关联文件不存在，Memo 字段以 NULL 导入，不报错
fn make_dbase_reader(
    path: &Path,
    encoding_name: &str,
) -> Result<dbase::Reader<std::io::BufReader<std::fs::File>>> {
    use dbase::encoding::EncodingRs;
    use dbase::encoding_rs as enc;

    let encoding: &'static enc::Encoding = match encoding_name.to_uppercase().as_str() {
        "GBK" | "GB2312" | "CP936" => enc::GBK,
        "GB18030" => enc::GB18030,
        "UTF-8" | "UTF8" => enc::UTF_8,
        "BIG5" | "BIG-5" => enc::BIG5,
        _ => enc::GBK,
    };

    let file = std::fs::File::open(path)
        .with_context(|| format!("无法打开 DBF 文件: {:?}", path))?;
    let source = std::io::BufReader::new(file);

    let mut builder = dbase::ReaderBuilder::new(source)
        .with_encoding(EncodingRs::from(encoding));

    // 尝试加载 Memo 关联文件（优先小写扩展名，再试大写）
    let memo_file = ["dbt", "fpt", "DBT", "FPT"]
        .iter()
        .find_map(|ext| std::fs::File::open(path.with_extension(ext)).ok());

    if let Some(f) = memo_file {
        builder = builder.with_memo(std::io::BufReader::new(f));
    }

    builder.build().with_context(|| format!("解析 DBF 文件失败: {:?}", path))
}

fn flush_batch(conn: &Connection, insert_sql: &str, batch: &[Vec<SqlValue>]) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    {
        let mut stmt = tx.prepare_cached(insert_sql)?;
        for row in batch {
            let params: Vec<&dyn rusqlite::ToSql> = row.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
            stmt.execute(params.as_slice())?;
        }
    } // stmt dropped here，释放对 tx 的借用
    tx.commit()?;
    Ok(())
}

fn chrono_now() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    // 简单格式化为 ISO 8601（不依赖 chrono crate）
    let mins = secs / 60;
    let hours = mins / 60;
    let days_total = hours / 24;
    let time_secs = secs % 60;
    let time_mins = (secs / 60) % 60;
    let time_hours = (secs / 3600) % 24;
    // 使用自 Unix 纪元起的天数计算日期（简化版）
    let (year, month, day) = days_to_date(days_total);
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",
        year, month, day, time_hours, time_mins, time_secs
    )
}

fn days_to_date(days: u64) -> (u64, u64, u64) {
    // 从 Unix 纪元（1970-01-01）计算年月日
    let mut remaining = days;
    let mut year = 1970u64;
    loop {
        let days_in_year = if is_leap(year) { 366 } else { 365 };
        if remaining < days_in_year {
            break;
        }
        remaining -= days_in_year;
        year += 1;
    }
    let month_days: &[u64] = if is_leap(year) {
        &[31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    } else {
        &[31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    };
    let mut month = 1u64;
    for &md in month_days {
        if remaining < md {
            break;
        }
        remaining -= md;
        month += 1;
    }
    (year, month, remaining + 1)
}

fn is_leap(year: u64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}
