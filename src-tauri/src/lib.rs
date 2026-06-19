mod commands;
mod db;
mod dbf;
mod export;
mod export_dbf;

use commands::AppState;
use std::sync::Mutex;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("无法获取 app data 目录");
            let conn = db::open_db(&data_dir).expect("无法初始化数据库");
            app.manage(AppState {
                db: Mutex::new(conn),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::import_dbf,
            commands::get_tables,
            commands::get_table_data,
            commands::get_table_schema,
            commands::execute_query,
            commands::rename_table,
            commands::drop_table,
            commands::re_encode_table,
            commands::do_export_csv,
            commands::do_export_excel,
            commands::do_export_sql,
            commands::insert_row,
            commands::update_row,
            commands::delete_rows,
            commands::do_export_dbf,
        ])
        .run(tauri::generate_context!())
        .expect("运行 DBFView 出错");
}
