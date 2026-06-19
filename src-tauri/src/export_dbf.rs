use std::path::Path;

use anyhow::{Context, Result};
use dbase::{FieldName, FieldValue, TableWriterBuilder};
use dbase::encoding::EncodingRs;
use dbase::encoding_rs as enc;
use rusqlite::Connection;

use crate::db::ColumnMeta;

/// 将 SQLite 表导出为 DBF 文件，字段类型与导入时保持一致
pub fn export_dbf(
    conn: &Connection,
    table_name: &str,
    output_path: &Path,
    encoding_name: &str,
    columns: &[ColumnMeta],
) -> Result<u64> {
    let encoding: &'static enc::Encoding = match encoding_name.to_uppercase().as_str() {
        "GBK" | "GB2312" | "CP936" => enc::GBK,
        "GB18030" => enc::GB18030,
        "UTF-8" | "UTF8" => enc::UTF_8,
        "BIG5" | "BIG-5" => enc::BIG5,
        _ => enc::GBK,
    };

    // 过滤 Memo 字段（dbase 0.7 写入器不支持 Memo 写入）
    let exportable: Vec<&ColumnMeta> = columns.iter()
        .filter(|c| c.dbf_type != "M")
        .collect();

    // 构建写入器字段定义
    let mut builder = TableWriterBuilder::with_encoding(EncodingRs::from(encoding));
    for col in &exportable {
        let dbf_type = col.dbf_type.chars().next().unwrap_or('C');
        let length = (col.length as u8).max(1);
        let dec = col.decimal_places as u8;

        // DBF 字段名最多 11 字节
        let name_str = if col.name.len() > 11 { &col.name[..11] } else { &col.name };
        let field_name = FieldName::try_from(name_str)
            .map_err(|e| anyhow::anyhow!("字段名无效 '{}': {}", col.name, e))?;

        builder = match dbf_type {
            'C' => builder.add_character_field(field_name, length),
            'N' => builder.add_numeric_field(field_name, length, dec),
            'F' => builder.add_float_field(field_name, length, dec),
            'D' => builder.add_date_field(field_name),
            'L' => builder.add_logical_field(field_name),
            'I' => builder.add_integer_field(field_name),
            'B' => builder.add_double_field(field_name),
            'Y' => builder.add_currency_field(field_name),
            'T' => builder.add_datetime_field(field_name),
            _   => builder.add_character_field(field_name, length),
        };
    }

    let mut writer = builder
        .build_with_file_dest(output_path)
        .with_context(|| format!("创建 DBF 文件失败: {:?}", output_path))?;

    // 查询所有行（按 rowid 顺序，保证导出顺序与导入一致）
    let sql = format!(r#"SELECT * FROM "{}""#, table_name);
    let mut stmt = conn.prepare(&sql)?;
    let col_count = stmt.column_count();

    // 建立列名（大写）→ 查询结果索引的映射
    let col_index_map: std::collections::HashMap<String, usize> = (0..col_count)
        .map(|i| (stmt.column_name(i).unwrap_or("").to_uppercase(), i))
        .collect();

    let mut row_count = 0u64;
    let mut rows_iter = stmt.query([])?;

    while let Some(row) = rows_iter.next()? {
        let mut record = dbase::Record::default();

        for col in &exportable {
            let col_upper = col.name.to_uppercase();
            let idx = match col_index_map.get(&col_upper) {
                Some(i) => *i,
                None => continue,
            };

            let sqlite_val: rusqlite::types::Value =
                row.get(idx).unwrap_or(rusqlite::types::Value::Null);
            let dbf_type = col.dbf_type.chars().next().unwrap_or('C');

            let key = if col.name.len() > 11 { col.name[..11].to_string() } else { col.name.clone() };
            record.insert(key, sqlite_to_field_value(&sqlite_val, dbf_type));
        }

        writer
            .write_record(&record)
            .map_err(|e| anyhow::anyhow!("写入第 {} 行失败: {}", row_count + 1, e))?;
        row_count += 1;
    }

    Ok(row_count)
}

fn sqlite_to_field_value(v: &rusqlite::types::Value, dbf_type: char) -> FieldValue {
    if matches!(v, rusqlite::types::Value::Null) {
        return null_field_value(dbf_type);
    }
    match dbf_type {
        'C' => FieldValue::Character(Some(sqlite_to_string(v))),
        'N' => FieldValue::Numeric(sqlite_to_f64(v)),
        'F' => FieldValue::Float(sqlite_to_f64(v).map(|f| f as f32)),
        'I' => FieldValue::Integer(sqlite_to_i32(v)),
        'B' => FieldValue::Double(sqlite_to_f64(v).unwrap_or(0.0)),
        'Y' => FieldValue::Currency(sqlite_to_f64(v).unwrap_or(0.0)),
        'L' => FieldValue::Logical(Some(sqlite_to_bool(v))),
        'D' => FieldValue::Date(parse_date(v)),
        'T' => {
            // DateTime：存为文本，暂写为空 DateTime
            null_field_value('T')
        }
        _ => FieldValue::Character(Some(sqlite_to_string(v))),
    }
}

fn null_field_value(dbf_type: char) -> FieldValue {
    match dbf_type {
        'C' => FieldValue::Character(None),
        'N' => FieldValue::Numeric(None),
        'F' => FieldValue::Float(None),
        'D' => FieldValue::Date(None),
        'L' => FieldValue::Logical(None),
        'I' => FieldValue::Integer(0),
        'B' => FieldValue::Double(0.0),
        'Y' => FieldValue::Currency(0.0),
        'T' => FieldValue::DateTime(dbase::DateTime::new(
            dbase::Date::new(1, 1, 1970),
            dbase::Time::new(0, 0, 0),
        )),
        _ => FieldValue::Character(None),
    }
}

fn sqlite_to_string(v: &rusqlite::types::Value) -> String {
    match v {
        rusqlite::types::Value::Text(s) => s.clone(),
        rusqlite::types::Value::Integer(n) => n.to_string(),
        rusqlite::types::Value::Real(f) => f.to_string(),
        _ => String::new(),
    }
}

fn sqlite_to_f64(v: &rusqlite::types::Value) -> Option<f64> {
    match v {
        rusqlite::types::Value::Integer(n) => Some(*n as f64),
        rusqlite::types::Value::Real(f) => Some(*f),
        rusqlite::types::Value::Text(s) => s.parse::<f64>().ok(),
        _ => None,
    }
}

fn sqlite_to_i32(v: &rusqlite::types::Value) -> i32 {
    match v {
        rusqlite::types::Value::Integer(n) => *n as i32,
        rusqlite::types::Value::Real(f) => *f as i32,
        rusqlite::types::Value::Text(s) => s.parse::<i32>().unwrap_or(0),
        _ => 0,
    }
}

fn sqlite_to_bool(v: &rusqlite::types::Value) -> bool {
    match v {
        rusqlite::types::Value::Integer(n) => *n != 0,
        rusqlite::types::Value::Real(f) => *f != 0.0,
        rusqlite::types::Value::Text(s) => {
            matches!(s.to_uppercase().as_str(), "1" | "T" | "TRUE" | "Y" | "YES")
        }
        _ => false,
    }
}

/// 从 SQLite TEXT 值解析日期，期望 YYYY-MM-DD 格式
fn parse_date(v: &rusqlite::types::Value) -> Option<dbase::Date> {
    let s = match v {
        rusqlite::types::Value::Text(s) => s.as_str(),
        _ => return None,
    };
    let parts: Vec<&str> = s.splitn(3, '-').collect();
    if parts.len() == 3 {
        let year  = parts[0].parse::<u32>().ok()?;
        let month = parts[1].parse::<u32>().ok()?;
        let day: u32 = parts[2]
            .split(|c: char| !c.is_ascii_digit())
            .next()?
            .parse()
            .ok()?;
        if (1..=12).contains(&month) && (1..=31).contains(&day) {
            Some(dbase::Date::new(day, month, year))
        } else {
            None
        }
    } else {
        None
    }
}
