//! Serial desktop access to the durable timer. No database locks span a native dialog or UI call.
use crate::business::{Action, Backend, ImportReport, Snapshot};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
struct Slot {
    path: Option<PathBuf>,
    backend: Option<Backend>,
    disabled: bool,
}
enum SystemPause {
    At(i64, Instant),
    FromCheckpoint,
}
#[derive(Default)]
pub(crate) struct BusinessState(
    Mutex<Slot>,
    AtomicBool,
    Mutex<Option<SystemPause>>,
    AtomicU64,
);

fn adopt_pause(holder: &BusinessState, backend: &mut Backend) -> Result<(), String> {
    let cutoff = holder
        .2
        .lock()
        .map_err(|_| "无法读取系统暂停时间。")?
        .take();
    match cutoff {
        Some(SystemPause::At(utc, mono)) => backend.freeze_at(utc, mono),
        Some(SystemPause::FromCheckpoint) => backend.pause_after_unannounced_resume(),
        None => {}
    }
    Ok(())
}

fn with_backend<T>(
    app: &AppHandle,
    call: impl FnOnce(&mut Backend) -> Result<T, String>,
) -> Result<T, String> {
    let holder = app.state::<BusinessState>();
    let mut slot = holder
        .0
        .lock()
        .map_err(|_| "数据服务暂时无法访问，请重新打开应用。".to_string())?;
    if slot.disabled {
        return Err("资源测试使用独立预览，未启用正式数据。".into());
    }
    if slot.backend.is_none() {
        let path = slot.path.clone().ok_or("数据文件位置尚未准备好。")?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("无法创建数据目录：{e}"))?;
        }
        slot.backend = Some(Backend::open(&path).map_err(|e| format!("无法打开时间账页：{e}"))?);
    }
    let backend = slot.backend.as_mut().expect("backend initialized");
    adopt_pause(&holder, backend)?;
    call(backend)
}

pub(crate) fn changed(app: &AppHandle, revision: u64) {
    let _ = app.emit(
        "backend-state-changed",
        serde_json::json!({ "revision": revision }),
    );
}
pub(crate) fn error(app: &AppHandle, message: &str) {
    let _ = app.emit("backend-error", message);
}

pub(crate) fn initialize(app: &AppHandle, disabled: bool, data_override: Option<PathBuf>) {
    {
        let holder = app.state::<BusinessState>();
        let mut slot = holder.0.lock().expect("new business slot");
        slot.disabled = disabled;
        if !disabled {
            slot.path = data_override.or_else(|| {
                app.path()
                    .app_data_dir()
                    .ok()
                    .map(|p| p.join("daily-timer.sqlite3"))
            });
        }
    }
    if disabled {
        return;
    }
    // A failed open remains an explicit retryable error; never fall back to preview or erase a file.
    if let Err(message) = with_backend(app, |_| Ok(())) {
        eprintln!("{message}");
    }
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        let shell = app.state::<crate::ShellState>();
        if shell.exit_ready.load(std::sync::atomic::Ordering::SeqCst) {
            break;
        }
        if shell.exiting.load(std::sync::atomic::Ordering::SeqCst) {
            continue;
        }
        let result = {
            let holder = app.state::<BusinessState>();
            let mut slot = match holder.0.lock() {
                Ok(s) => s,
                Err(_) => break,
            };
            match slot.backend.as_mut() {
                Some(backend) => adopt_pause(&holder, backend)
                    .and_then(|()| backend.checkpoint())
                    .map(|updated| (updated.then(|| backend.revision()), backend.take_alarm())),
                None => Ok((None, false)),
            }
        };
        match result {
            Ok((revision, alarm)) => {
                if let Some(revision) = revision {
                    changed(&app, revision);
                }
                if alarm {
                    play_alarm();
                }
            }
            Err(message) => error(&app, &format!("进度暂时无法保存：{message}")),
        }
    });
}

pub(crate) fn pause_and_save(app: &AppHandle) -> Result<(), String> {
    let (result, revision) = {
        let holder = app.state::<BusinessState>();
        let mut slot = holder.0.lock().map_err(|_| "数据服务暂时无法访问。")?;
        if let Some(backend) = slot.backend.as_mut() {
            adopt_pause(&holder, backend)?;
            (backend.shutdown(), Some(backend.revision()))
        } else {
            (Ok(()), None)
        }
    };
    if let Some(revision) = revision {
        changed(app, revision);
    }
    result
}

pub(crate) fn system_suspend(app: &AppHandle) {
    let holder = app.state::<BusinessState>();
    // Capture before waiting for a transaction or IO. The Windows power callback has a short deadline.
    let generation = if let Ok(mut pending) = holder.2.lock() {
        let generation = holder.3.fetch_add(1, Ordering::SeqCst) + 1;
        holder.1.store(true, Ordering::SeqCst);
        if pending.is_none() {
            *pending = Some(SystemPause::At(
                chrono::Utc::now().timestamp_millis(),
                Instant::now(),
            ));
        }
        generation
    } else {
        error(app, "无法记录系统暂停时间，请重新打开应用。");
        return;
    };
    queue_system_save(app.clone(), generation, false);
}

pub(crate) fn system_resume(app: &AppHandle, automatic: bool) {
    // Windows 11 emits the automatic resume first; a later user-resume broadcast is the same wake.
    if !automatic {
        return;
    }
    let holder = app.state::<BusinessState>();
    let generation = if let Ok(mut pending) = holder.2.lock() {
        let received_suspend = holder.1.swap(true, Ordering::SeqCst);
        let generation = holder.3.fetch_add(1, Ordering::SeqCst) + 1;
        // Critical Windows resume may arrive without a preceding suspend broadcast.
        if !received_suspend && pending.is_none() {
            *pending = Some(SystemPause::FromCheckpoint);
        }
        generation
    } else {
        error(app, "无法恢复暂停状态，请重新打开应用。");
        return;
    };
    queue_system_save(app.clone(), generation, true);
}

fn queue_system_save(app: AppHandle, generation: u64, resume: bool) {
    tauri::async_runtime::spawn_blocking(move || {
        let holder = app.state::<BusinessState>();
        let result = flush_system_pause(&holder);
        let revision = holder
            .0
            .lock()
            .ok()
            .and_then(|slot| slot.backend.as_ref().map(Backend::revision));
        if let Some(revision) = revision {
            changed(&app, revision);
        }
        // A delayed job only saves an existing cutoff; it cannot pause a newly resumed timer.
        if resume {
            complete_resume(&holder, generation);
        }
        if let Err(message) = result {
            error(&app, &format!("暂停进度尚未保存成功：{message}"));
        }
    });
}

fn flush_system_pause(holder: &BusinessState) -> Result<Option<u64>, String> {
    let mut slot = holder.0.lock().map_err(|_| "无法访问待暂停的计时。")?;
    if let Some(backend) = slot.backend.as_mut() {
        adopt_pause(holder, backend)?;
        backend.checkpoint()?;
        Ok(Some(backend.revision()))
    } else {
        Ok(None)
    }
}

fn complete_resume(holder: &BusinessState, generation: u64) {
    if let Ok(_pending) = holder.2.lock() {
        if holder.3.load(Ordering::SeqCst) == generation {
            holder.1.store(false, Ordering::SeqCst);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::business::{Cycle, TaskDraft};

    #[test]
    fn a_delayed_system_save_cannot_pause_a_manually_resumed_session() {
        let temp_root = std::fs::canonicalize(std::env::temp_dir()).unwrap();
        let directory = temp_root.join(format!("daily-timer-bridge-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        {
            let mut backend = Backend::open(&directory.join("timer.sqlite3")).unwrap();
            let snapshot = backend
                .command(
                    Action::SaveTask {
                        id: None,
                        draft: TaskDraft {
                            title: "Pause generation".into(),
                            note: String::new(),
                            cycle: Cycle::Total,
                            target_minutes: 1.0,
                            custom_minutes: 60.0,
                            valid_from: chrono::Local::now().to_rfc3339(),
                            valid_until: String::new(),
                        },
                    },
                    false,
                )
                .unwrap();
            let id = snapshot.state.tasks[0].id.clone();
            backend
                .command(
                    Action::Toggle {
                        id: Some(id.clone()),
                    },
                    false,
                )
                .unwrap();
            let holder = BusinessState(
                Mutex::new(Slot {
                    path: None,
                    backend: Some(backend),
                    disabled: false,
                }),
                AtomicBool::new(true),
                Mutex::new(Some(SystemPause::At(
                    chrono::Utc::now().timestamp_millis(),
                    Instant::now(),
                ))),
                AtomicU64::new(1),
            );
            flush_system_pause(&holder).unwrap();
            {
                let mut slot = holder.0.lock().unwrap();
                let backend = slot.backend.as_mut().unwrap();
                assert!(!backend.snapshot(false).unwrap().state.is_running);
                backend
                    .command(Action::Toggle { id: Some(id) }, false)
                    .unwrap();
            }
            flush_system_pause(&holder).unwrap();
            assert!(holder.0.lock().unwrap().backend.as_mut().unwrap().snapshot(false).unwrap().state.is_running,
                "a second old system job must only flush its signalled cutoff, not create another pause");
        }
        let resolved = std::fs::canonicalize(&directory).unwrap();
        assert_eq!(resolved.parent(), Some(temp_root.as_path()));
        assert!(resolved
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("daily-timer-bridge-"));
        std::fs::remove_dir_all(resolved).unwrap();
    }

    #[test]
    fn an_old_resume_job_cannot_clear_a_new_suspend_barrier() {
        let holder = BusinessState::default();
        holder.1.store(true, Ordering::SeqCst);
        holder.3.store(2, Ordering::SeqCst);
        complete_resume(&holder, 1);
        assert!(
            holder.1.load(Ordering::SeqCst),
            "old wake completion must not unblock commands during a new sleep"
        );
        complete_resume(&holder, 2);
        assert!(
            !holder.1.load(Ordering::SeqCst),
            "only the matching wake completion may unblock commands"
        );
    }
}

pub(crate) fn request_exit(app: AppHandle) {
    use std::sync::atomic::Ordering;
    if app
        .state::<crate::ShellState>()
        .exiting
        .swap(true, Ordering::SeqCst)
    {
        return;
    }
    tauri::async_runtime::spawn_blocking(move || match pause_and_save(&app) {
        Ok(()) => {
            app.state::<crate::ShellState>()
                .exit_ready
                .store(true, Ordering::SeqCst);
            app.exit(0);
        }
        Err(message) => {
            app.state::<crate::ShellState>()
                .exiting
                .store(false, Ordering::SeqCst);
            error(
                &app,
                &format!("尚未保存成功，应用会保持打开。请检查数据文件后重试：{message}"),
            );
        }
    });
}

#[tauri::command]
pub(crate) async fn backend_snapshot(
    app: AppHandle,
    include_history: Option<bool>,
) -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (snapshot, save_error) = with_backend(&app, |backend| {
            let save_error = backend.checkpoint().err();
            // Frozen pending writes can still expose an accurate paused view for recovery.
            let snapshot = backend.snapshot(include_history.unwrap_or(false))?;
            Ok((snapshot, save_error))
        })?;
        if let Some(message) = save_error {
            error(&app, &format!("暂停进度尚未保存成功：{message}"));
        }
        Ok(snapshot)
    })
    .await
    .map_err(|e| format!("读取时间账页失败：{e}"))?
}

#[tauri::command]
pub(crate) async fn backend_command(
    app: AppHandle,
    action: Action,
    include_history: Option<bool>,
) -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if app
            .state::<crate::ShellState>()
            .exiting
            .load(std::sync::atomic::Ordering::SeqCst)
        {
            return Err("正在保存并关闭，请稍候。".into());
        }
        let (snapshot, alarm) = with_backend(&app, |backend| {
            // Repeat under the same database lock: a queued command cannot restart after pause/save.
            if app
                .state::<crate::ShellState>()
                .exiting
                .load(Ordering::SeqCst)
            {
                return Err("正在保存并关闭，请稍候。".into());
            }
            if app.state::<BusinessState>().1.load(Ordering::SeqCst) {
                return Err("系统已暂停计时，请唤醒后手动继续。".into());
            }
            let snapshot = backend.command(action, include_history.unwrap_or(false))?;
            Ok((snapshot, backend.take_alarm()))
        })?;
        changed(&app, snapshot.revision);
        if alarm {
            play_alarm();
        }
        Ok(snapshot)
    })
    .await
    .map_err(|e| format!("操作未能保存：{e}"))?
}

fn play_alarm() {
    if !crate::alarm_audio::play() {
        eprintln!("Could not play the selected timer notification sound");
    }
}

#[tauri::command]
pub(crate) async fn backend_export(app: AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .set_file_name("每日计时器.sqlite3")
            .add_filter("计时器数据", &["sqlite3", "db"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let path = file
            .into_path()
            .map_err(|e| format!("无法使用所选位置：{e}"))?;
        with_backend(&app, |backend| backend.export_to(&path))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| format!("导出失败：{e}"))?
}

#[tauri::command]
pub(crate) async fn backend_import(app: AppHandle) -> Result<Option<ImportReport>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("计时器数据", &["sqlite3", "db"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = file
            .into_path()
            .map_err(|e| format!("无法使用所选文件：{e}"))?;
        let (report, revision) = with_backend(&app, |backend| {
            let report = backend.import_from(&path)?;
            Ok((report, backend.revision()))
        })?;
        changed(&app, revision);
        Ok(Some(report))
    })
    .await
    .map_err(|e| format!("导入失败：{e}"))?
}

pub(crate) fn probe_failed_pause(app: &AppHandle) -> Result<serde_json::Value, String> {
    // Exactly the normal shutdown implementation, with a separately held SQLite writer lock.
    let (failure, snapshot) = with_backend(app, |backend| {
        let failure = backend
            .shutdown()
            .err()
            .ok_or("Expected a genuine SQLite save failure")?;
        let snapshot = backend.snapshot(true)?;
        Ok((failure, snapshot))
    })?;
    changed(app, snapshot.revision);
    Ok(serde_json::json!({ "error": failure, "snapshot": snapshot }))
}

pub(crate) fn probe_transfer(
    app: &AppHandle,
    output: &std::path::Path,
) -> Result<serde_json::Value, String> {
    let (exported, revision) = with_backend(app, |backend| {
        let before = backend.snapshot(true)?;
        if !before.state.is_running {
            return Err("Export verification must run while timing".into());
        }
        let export = output.join("export.sqlite3");
        backend.export_to(&export)?;
        if !backend.snapshot(false)?.state.is_running {
            return Err("Export paused the source timer".into());
        }
        Ok((export, backend.revision()))
    })?;
    let mut receiver = Backend::open(&output.join("receiver.sqlite3"))?;
    let added = receiver.import_from(&exported)?;
    let repeated = receiver.import_from(&exported)?;
    let receiver_snapshot = receiver.snapshot(true)?;
    if added.tasks != 1
        || added.records != 1
        || repeated.tasks != 0
        || repeated.records != 0
        || receiver_snapshot.state.is_running
        || receiver_snapshot.state.records.len() != 1
    {
        return Err("Export/import identities or paused receive state did not match".into());
    }
    changed(app, revision);
    Ok(serde_json::json!({ "passed": true, "checks": [
        "running export produced an independently loadable SQLite file without pausing source",
        "imported tasks and records retained identity; repeated import added nothing; receiver stayed paused"
    ] }))
}

pub(crate) fn probe_close_and_reopen(
    app: &AppHandle,
    output: &std::path::Path,
) -> Result<serde_json::Value, String> {
    let before = with_backend(app, |backend| backend.snapshot(true))?;
    pause_and_save(app)?;
    {
        let holder = app.state::<BusinessState>();
        let mut slot = holder.0.lock().map_err(|_| "Probe data lock poisoned")?;
        drop(slot.backend.take());
    }
    let mut reopened = Backend::open(&output.join("daily-timer.sqlite3"))?;
    let recovered = reopened.snapshot(true)?;
    if recovered.state.is_running
        || recovered.state.active_record_id != before.state.active_record_id
        || recovered.state.tasks.len() != 1
        || recovered.state.records.len() != 1
        || recovered.state.tasks[0].id != before.state.tasks[0].id
        || recovered.state.tasks[0].note != before.state.tasks[0].note
        || recovered.state.records[0].duration_seconds + 0.01
            < before.state.records[0].duration_seconds
    {
        return Err("Close/save/reopen did not preserve the paused session".into());
    }
    Ok(
        serde_json::json!({ "passed": true, "wasRunning": before.state.is_running,
        "restoredPaused": !recovered.state.is_running, "recordId": recovered.state.active_record_id,
        "durationSeconds": recovered.state.records[0].duration_seconds,
        "taskNote": recovered.state.tasks[0].note }),
    )
}
