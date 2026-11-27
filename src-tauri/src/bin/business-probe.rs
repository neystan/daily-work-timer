#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    let Some(directory) = std::env::args_os().nth(1).map(std::path::PathBuf::from) else {
        std::process::exit(2);
    };
    if !directory.is_absolute() || directory.exists() {
        std::process::exit(2);
    }
    if std::fs::create_dir_all(&directory).is_err() {
        std::process::exit(2);
    }
    daily_work_timer_lib::run_business_probe(directory);
}
