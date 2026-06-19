use std::path::Path;

use anyhow::Result;
use rusqlite::Connection;
use rust_xlsxwriter::Workbook;

use crate::db::TableMeta;

/// 导出为 CSV（UTF-8 BOM，Tab 分隔可改逗号）
pub fn export_csv(
    conn: &Connection,
    sql: &str,
    output_path: &Path,
) -> Result<u64> {
    let stmt = conn.prepare(sql)?;
    let col_count = stmt.column_count();
    let col_names: Vec<String> = (0..col_count)
        .map(|i| stmt.column_name(i).unwrap_or("").to_string())
        .collect();
    drop(stmt);
    write_csv_with_bom(conn, sql, output_path, &col_names)
}

fn write_csv_with_bom(
    conn: &Connection,
    sql: &str,
    output_path: &Path,
    col_names: &[String],
) -> Result<u64> {
    use std::io::Write;

    let mut file = std::fs::File::create(output_path)?;
    // UTF-8 BOM
    file.write_all(&[0xEF, 0xBB, 0xBF])?;

    let mut stmt = conn.prepare(sql)?;
    let col_count = stmt.column_count();

    // 写列头
    let header = col_names
        .iter()
        .map(|c| csv_escape(c))
        .collect::<Vec<_>>()
        .join(",");
    writeln!(file, "{}", header)?;

    let mut row_count = 0u64;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let values: Vec<String> = (0..col_count)
            .map(|i| {
                let v: rusqlite::types::Value = row.get(i).unwrap_or(rusqlite::types::Value::Null);
                match v {
                    rusqlite::types::Value::Null => String::new(),
                    rusqlite::types::Value::Integer(n) => n.to_string(),
                    rusqlite::types::Value::Real(f) => format!("{}", f),
                    rusqlite::types::Value::Text(s) => csv_escape(&s),
                    rusqlite::types::Value::Blob(_) => String::new(),
                }
            })
            .collect();
        writeln!(file, "{}", values.join(","))?;
        row_count += 1;
    }

    Ok(row_count)
}

fn csv_escape(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

/// 导出为 Excel（.xlsx）
pub fn export_excel(
    conn: &Connection,
    sql: &str,
    output_path: &Path,
    sheet_name: &str,
) -> Result<u64> {
    let mut wb = Workbook::new();
    let ws = wb.add_worksheet();
    ws.set_name(sheet_name)?;

    let mut stmt = conn.prepare(sql)?;
    let col_count = stmt.column_count();
    let col_names: Vec<String> = (0..col_count)
        .map(|i| stmt.column_name(i).unwrap_or("").to_string())
        .collect();

    // 写列头（加粗格式）
    use rust_xlsxwriter::Format;
    let bold = Format::new().set_bold();
    for (i, name) in col_names.iter().enumerate() {
        ws.write_with_format(0, i as u16, name.as_str(), &bold)?;
    }

    let mut row_count = 0u64;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let excel_row = (row_count + 1) as u32;
        for col in 0..col_count {
            let v: rusqlite::types::Value = row.get(col).unwrap_or(rusqlite::types::Value::Null);
            match v {
                rusqlite::types::Value::Null => {} // 空单元格
                rusqlite::types::Value::Integer(n) => {
                    ws.write_number(excel_row, col as u16, n as f64)?;
                }
                rusqlite::types::Value::Real(f) => {
                    ws.write_number(excel_row, col as u16, f)?;
                }
                rusqlite::types::Value::Text(s) => {
                    ws.write_string(excel_row, col as u16, s.as_str())?;
                }
                rusqlite::types::Value::Blob(_) => {}
            }
        }
        row_count += 1;
    }

    wb.save(output_path)?;
    Ok(row_count)
}

/// 导出为 MySQL 兼容的 SQL 文件
pub fn export_mysql_sql(
    conn: &Connection,
    meta: &TableMeta,
    output_path: &Path,
    include_drop: bool,
) -> Result<u64> {
    use std::io::Write;

    let mut file = std::fs::File::create(output_path)?;
    // UTF-8 BOM
    file.write_all(&[0xEF, 0xBB, 0xBF])?;

    let table_name = &meta.table_name;
    let table_name_quoted = format!("`{}`", table_name);

    // DROP TABLE IF EXISTS
    if include_drop {
        writeln!(file, "DROP TABLE IF EXISTS {};", table_name_quoted)?;
    }

    // CREATE TABLE
    let create_cols: Vec<String> = meta
        .columns
        .iter()
        .map(|c| {
            let mysql_type = dbf_to_mysql_type(&c.dbf_type, c.length, c.decimal_places);
            format!("  `{}` {}", c.name, mysql_type)
        })
        .collect();

    writeln!(
        file,
        "CREATE TABLE {} (\n{}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n",
        table_name_quoted,
        create_cols.join(",\n")
    )?;

    // 批量 INSERT（500 行/语句）
    let col_names: Vec<String> = meta.columns.iter().map(|c| format!("`{}`", c.name)).collect();
    let cols_clause = col_names.join(", ");
    let select_sql = format!(r#"SELECT * FROM "{}""#, table_name);

    let mut stmt = conn.prepare(&select_sql)?;
    let col_count = stmt.column_count();

    let mut row_count = 0u64;
    let mut batch_values: Vec<String> = Vec::with_capacity(500);

    let flush = |file: &mut std::fs::File, batch: &mut Vec<String>, cols: &str, tbl: &str| -> Result<()> {
        if batch.is_empty() {
            return Ok(());
        }
        writeln!(
            file,
            "INSERT INTO {} ({}) VALUES\n{};",
            tbl,
            cols,
            batch.join(",\n")
        )?;
        batch.clear();
        Ok(())
    };

    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let values: Vec<String> = (0..col_count)
            .map(|i| {
                let v: rusqlite::types::Value = row.get(i).unwrap_or(rusqlite::types::Value::Null);
                sql_value_to_mysql_literal(&v)
            })
            .collect();
        batch_values.push(format!("({})", values.join(", ")));
        row_count += 1;

        if batch_values.len() >= 500 {
            flush(&mut file, &mut batch_values, &cols_clause, &table_name_quoted)?;
        }
    }
    flush(&mut file, &mut batch_values, &cols_clause, &table_name_quoted)?;

    Ok(row_count)
}

fn dbf_to_mysql_type(dbf_type: &str, length: u32, decimal_places: u32) -> String {
    match dbf_type {
        "C" => format!("VARCHAR({})", length.max(1)),
        "N" => {
            if decimal_places == 0 {
                if length <= 4 { "SMALLINT".to_string() }
                else if length <= 9 { "INT".to_string() }
                else { "BIGINT".to_string() }
            } else {
                format!("DECIMAL({}, {})", length, decimal_places)
            }
        }
        "F" => "FLOAT".to_string(),
        "I" => "INT".to_string(),
        "B" => "DOUBLE".to_string(),
        "Y" => "DECIMAL(19, 4)".to_string(),
        "D" => "DATE".to_string(),
        "T" => "DATETIME".to_string(),
        "L" => "TINYINT(1)".to_string(),
        "M" => "LONGTEXT".to_string(),
        _ => "TEXT".to_string(),
    }
}

fn sql_value_to_mysql_literal(v: &rusqlite::types::Value) -> String {
    match v {
        rusqlite::types::Value::Null => "NULL".to_string(),
        rusqlite::types::Value::Integer(n) => n.to_string(),
        rusqlite::types::Value::Real(f) => format!("{}", f),
        rusqlite::types::Value::Text(s) => {
            // 转义单引号，防止 SQL 注入
            format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'"))
        }
        rusqlite::types::Value::Blob(_) => "NULL".to_string(),
    }
}
