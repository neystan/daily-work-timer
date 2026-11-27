// Alternate candidate entry while an older build is open; never included as an auxiliary installer binary.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    daily_work_timer_lib::run();
}
