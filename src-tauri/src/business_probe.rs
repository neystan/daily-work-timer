//! Disposable end-to-end verification of the real IPC adapter, never enabled by normal startup.
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::{AppHandle, Manager};

pub(crate) struct BusinessProbe {
    pub(crate) output: Option<PathBuf>,
    finished: AtomicBool,
    write_lock: Mutex<Option<rusqlite::Connection>>,
}
impl BusinessProbe {
    pub(crate) fn new(output: Option<PathBuf>) -> Self {
        Self {
            output,
            finished: AtomicBool::new(false),
            write_lock: Mutex::new(None),
        }
    }
}

/// A genuine SQLite writer conflict confined to this probe's disposable file.
/// This never changes permissions, disk contents, or the ordinary application's database.
#[tauri::command]
pub(crate) async fn business_probe_write_lock(app: AppHandle, locked: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<BusinessProbe>();
        let output = state.output.as_ref().ok_or("Business probe is inactive")?;
        let mut held = state.write_lock.lock().map_err(|_| "Probe lock poisoned")?;
        if locked {
            if held.is_some() {
                return Err("Probe writer lock is already held".into());
            }
            let connection = rusqlite::Connection::open_with_flags(
                output.join("daily-timer.sqlite3"),
                rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE,
            )
            .map_err(|e| e.to_string())?;
            connection
                .busy_timeout(std::time::Duration::from_secs(1))
                .map_err(|e| e.to_string())?;
            connection
                .execute_batch("BEGIN IMMEDIATE")
                .map_err(|e| e.to_string())?;
            *held = Some(connection);
        } else {
            let connection = held.take().ok_or("Probe writer lock is not held")?;
            connection
                .execute_batch("ROLLBACK")
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn business_probe_failed_pause(
    app: AppHandle,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if app.state::<BusinessProbe>().output.is_none() {
            return Err("Business probe is inactive".into());
        }
        crate::business_bridge::probe_failed_pause(&app)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn business_probe_transfer(app: AppHandle) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let output = app
            .state::<BusinessProbe>()
            .output
            .clone()
            .ok_or("Business probe is inactive")?;
        crate::business_bridge::probe_transfer(&app, &output)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn business_probe_finish(
    app: AppHandle,
    mut report: serde_json::Value,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<BusinessProbe>();
        let output = state.output.clone().ok_or("Business probe is inactive")?;
        if state.finished.swap(true, Ordering::SeqCst) {
            return Err("Probe already finished".into());
        }
        let was_passed = report.get("passed").and_then(|v| v.as_bool()) == Some(true);
        let close = crate::business_bridge::probe_close_and_reopen(&app, &output);
        match close {
            Ok(value) => report["recovery"] = value,
            Err(error) => {
                report["passed"] = false.into();
                report["recoveryError"] = error.into();
            }
        }
        let passed = was_passed && report.get("passed").and_then(|v| v.as_bool()) == Some(true);
        std::fs::write(
            output.join("business-result.json"),
            serde_json::to_vec_pretty(&report).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        app.state::<crate::ShellState>()
            .exit_ready
            .store(true, Ordering::SeqCst);
        app.exit(if passed { 0 } else { 2 });
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
