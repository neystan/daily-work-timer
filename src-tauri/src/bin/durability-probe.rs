//! Disposable process/import acceptance harness. Never opens the application's data directory.
use chrono::{Days, Local, SecondsFormat, TimeZone, Utc};
use daily_work_timer_lib::business::{
    Action, Backend, Cycle, ManualRecordDraft, PreferencePatch, Snapshot, TaskDraft,
};
use rusqlite::{types::ValueRef, Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

type ProbeResult<T> = Result<T, String>;
const MARKER: &str = ".durability-probe-owner.json";
const OWNER: &str = "daily-work-timer/disposable-durability-probe/v1";

fn main() {
    let args: Vec<_> = std::env::args_os().collect();
    if args.len() != 3 {
        eprintln!("usage: durability-probe <seed-crash|recover-crash|migration> <absolute disposable directory>");
        std::process::exit(2);
    }
    let mode = args[1].to_string_lossy().into_owned();
    let directory = PathBuf::from(&args[2]);
    let result = match mode.as_str() {
        "seed-crash" | "migration" => create_owned(&directory, &mode).and_then(|owned| {
            if mode == "seed-crash" {
                seed_crash(&owned)
            } else {
                migration(&owned)
            }
        }),
        "recover-crash" => owned_crash(&directory).and_then(|owned| recover_crash(&owned)),
        _ => Err("unknown mode".into()),
    };
    if let Err(error) = result {
        // Invalid input paths are never used for writing even an error report.
        if let Ok(owned) = validate_owned(&directory) {
            let _ = write_json(
                &owned.join("error-result.json"),
                &json!({"passed":false,"mode":mode,"error":error,"utcMs":Utc::now().timestamp_millis()}),
            );
        }
        eprintln!("{error}");
        std::process::exit(2);
    }
}

fn io<T>(result: std::io::Result<T>) -> ProbeResult<T> {
    result.map_err(|e| e.to_string())
}
fn sql<T>(result: rusqlite::Result<T>) -> ProbeResult<T> {
    result.map_err(|e| e.to_string())
}
fn ensure(ok: bool, message: impl Into<String>) -> ProbeResult<()> {
    if ok {
        Ok(())
    } else {
        Err(message.into())
    }
}
fn read_json(path: &Path) -> ProbeResult<Value> {
    serde_json::from_slice(&io(fs::read(path))?).map_err(|e| e.to_string())
}
fn write_json(path: &Path, value: &Value) -> ProbeResult<()> {
    let temporary = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let mut file = io(fs::File::create(&temporary))?;
    io(file.write_all(&bytes))?;
    io(file.sync_all())?;
    drop(file);
    // rename replaces the destination atomically on Windows and Unix.
    io(fs::rename(temporary, path))
}
fn create_owned(directory: &Path, kind: &str) -> ProbeResult<PathBuf> {
    ensure(
        directory.is_absolute() && !directory.exists(),
        "test directory must be absolute and must not already exist",
    )?;
    let parent = directory.parent().ok_or("test directory has no parent")?;
    ensure(parent.is_dir(), "test directory parent must already exist")?;
    io(fs::create_dir(directory))?;
    let directory = io(fs::canonicalize(directory))?;
    write_json(
        &directory.join(MARKER),
        &json!({"owner":OWNER,"version":1,"kind":kind,"directory":directory,"createdUtcMs":Utc::now().timestamp_millis(),"seedPid":std::process::id()}),
    )?;
    Ok(directory)
}
fn validate_owned(directory: &Path) -> ProbeResult<PathBuf> {
    ensure(
        directory.is_absolute() && directory.is_dir(),
        "owned test directory must exist and be absolute",
    )?;
    let canonical = io(fs::canonicalize(directory))?;
    let marker = read_json(&canonical.join(MARKER))?;
    ensure(
        marker["owner"] == OWNER
            && marker["version"] == 1
            && marker["directory"] == json!(canonical),
        "directory ownership marker does not match",
    )?;
    Ok(canonical)
}
fn owned_crash(directory: &Path) -> ProbeResult<PathBuf> {
    let directory = validate_owned(directory)?;
    let marker = read_json(&directory.join(MARKER))?;
    ensure(
        marker["kind"] == "seed-crash",
        "directory was not created by seed-crash",
    )?;
    let ready = read_json(&directory.join("ready.json"))?;
    ensure(
        ready["owner"] == OWNER
            && ready["pid"] == marker["seedPid"]
            && directory.join("timer.sqlite").is_file()
            && directory.join("heartbeat.json").is_file(),
        "crash fixture structure is incomplete",
    )?;
    if let Some(pid) = marker["seedPid"].as_u64() {
        ensure(!process_alive(pid as u32), "seed process is still alive; terminate only the verified disposable child before recovery")?;
    }
    Ok(directory)
}
#[cfg(windows)]
fn process_alive(pid: u32) -> bool {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut std::ffi::c_void;
        fn GetExitCodeProcess(handle: *mut std::ffi::c_void, code: *mut u32) -> i32;
        fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
    }
    unsafe {
        let handle = OpenProcess(0x1000, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code = 0;
        let result = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        result != 0 && code == 259
    }
}
#[cfg(not(windows))]
fn process_alive(pid: u32) -> bool {
    Path::new(&format!("/proc/{pid}")).exists()
}

fn readonly(path: &Path) -> ProbeResult<Connection> {
    let connection = sql(Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ))?;
    sql(connection.busy_timeout(Duration::from_secs(5)))?;
    Ok(connection)
}
fn integrity(path: &Path) -> ProbeResult<Value> {
    let connection = readonly(path)?;
    let quick: String = sql(connection.query_row("PRAGMA integrity_check", [], |r| r.get(0)))?;
    let foreign = rows(&connection, "PRAGMA foreign_key_check")?;
    ensure(
        quick == "ok" && foreign.is_empty(),
        format!("integrity failure: {quick}; foreign keys={foreign:?}"),
    )?;
    Ok(json!({"integrityCheck":quick,"foreignKeyViolations":foreign}))
}
fn duration_ms(connection: &Connection, record: &str) -> ProbeResult<i64> {
    sql(connection.query_row(
        "SELECT COALESCE(SUM(end_ms-start_ms),0) FROM segments WHERE record_id=?1",
        [record],
        |r| r.get(0),
    ))
}
fn draft(title: &str, cycle: Cycle, index: usize) -> TaskDraft {
    TaskDraft {
        title: title.into(),
        note: format!("独立验证 {index}\n第二行 / Unicode café 🦀 / \\\"quoted\\\""),
        cycle,
        target_minutes: 30.0 + index as f64 * 20.0,
        custom_minutes: 90.0,
        valid_from: (Utc::now() - chrono::Duration::days(60))
            .to_rfc3339_opts(SecondsFormat::Millis, true),
        valid_until: String::new(),
    }
}
fn record_seconds(snapshot: &Snapshot, id: &str) -> ProbeResult<f64> {
    snapshot
        .state
        .records
        .iter()
        .find(|r| r.id == id)
        .map(|r| r.duration_seconds)
        .ok_or_else(|| format!("record {id} is absent"))
}

fn seed_crash(directory: &Path) -> ProbeResult<()> {
    let path = directory.join("timer.sqlite");
    let mut backend = Backend::open(&path)?;
    let created = backend.command(
        Action::SaveTask {
            draft: draft("Disposable crash timer", Cycle::Total, 0),
            id: None,
        },
        true,
    )?;
    let task = created.state.tasks[0].id.clone();
    let epoch = Instant::now();
    let utc_before = Utc::now().timestamp_millis();
    let started = backend.command(
        Action::Toggle {
            id: Some(task.clone()),
        },
        true,
    )?;
    let start_complete_ms = epoch.elapsed().as_millis() as u64;
    ensure(started.state.is_running, "seed timer did not start")?;
    let record = started
        .state
        .active_record_id
        .clone()
        .ok_or("seed timer did not create a record")?;
    let connection = readonly(&path)?;
    let mut persisted = duration_ms(&connection, &record)?;
    let mut checkpoint_calls = 0u64;
    let mut checkpoint_call_ms = 0u64;
    let mut persisted_change_ms = 0u64;
    let ready = json!({"owner":OWNER,"pid":std::process::id(),"taskId":task,"recordId":record,"utcBeforeStartMs":utc_before,"backendStartedAtUtcMs":started.updated_at,"startCommandOffsetBoundsMs":[0,start_complete_ms],"checkpointPollMs":1000,"backendPersistenceGateMs":2000,"heartbeatMs":100,"dataFile":path});
    write_json(&directory.join("ready.json"), &ready)?;
    println!(
        "{}",
        json!({"ready":true,"pid":std::process::id(),"directory":directory})
    );
    std::io::stdout().flush().map_err(|e| e.to_string())?;
    let mut next_checkpoint = Instant::now() + Duration::from_secs(1);
    let mut next_heartbeat = Instant::now();
    loop {
        let now = Instant::now();
        if now >= next_checkpoint {
            backend.checkpoint()?;
            checkpoint_calls += 1;
            checkpoint_call_ms = epoch.elapsed().as_millis() as u64;
            let latest = duration_ms(&connection, &record)?;
            if latest != persisted {
                persisted_change_ms = checkpoint_call_ms;
            }
            persisted = latest;
            next_checkpoint = now + Duration::from_secs(1);
        }
        if now >= next_heartbeat {
            let elapsed = epoch.elapsed().as_millis() as u64;
            write_json(
                &directory.join("heartbeat.json"),
                &json!({"owner":OWNER,"pid":std::process::id(),"taskId":task,"recordId":record,"utcMs":Utc::now().timestamp_millis(),"elapsedSeconds":elapsed as f64 / 1000.0,"monoElapsedMs":elapsed,"timerElapsedLowerBoundMs":elapsed.saturating_sub(start_complete_ms),"timerElapsedUpperBoundMs":elapsed,"checkpointCalls":checkpoint_calls,"lastCheckpointCallMonoMs":checkpoint_call_ms,"lastPersistedChangeMonoMs":persisted_change_ms,"persistedDurationMs":persisted}),
            )?;
            next_heartbeat = now + Duration::from_millis(100);
        }
        thread::sleep(Duration::from_millis(10));
    }
}

fn recover_crash(directory: &Path) -> ProbeResult<()> {
    let ready = read_json(&directory.join("ready.json"))?;
    let heartbeat = read_json(&directory.join("heartbeat.json"))?;
    let task = ready["taskId"].as_str().ok_or("missing task id")?;
    let record = ready["recordId"].as_str().ok_or("missing record id")?;
    ensure(
        heartbeat["taskId"] == task && heartbeat["recordId"] == record,
        "heartbeat fixture IDs differ",
    )?;
    let path = directory.join("timer.sqlite");
    let mut backend = Backend::open(&path)?;
    // Open through the real backend first so SQLite can recover a hot rollback journal.
    let database_integrity = integrity(&path)?;
    let first = backend.snapshot(true)?;
    let first_seconds = record_seconds(&first, record)?;
    let before = Instant::now();
    thread::sleep(Duration::from_millis(1100));
    let second = backend.snapshot(true)?;
    let second_seconds = record_seconds(&second, record)?;
    let lower = heartbeat["timerElapsedLowerBoundMs"]
        .as_f64()
        .ok_or("missing elapsed lower bound")?
        / 1000.0;
    let upper = heartbeat["timerElapsedUpperBoundMs"]
        .as_f64()
        .ok_or("missing elapsed upper bound")?
        / 1000.0;
    let latest_checkpoint = heartbeat["persistedDurationMs"]
        .as_f64()
        .ok_or("missing persisted duration")?
        / 1000.0;
    let checks = json!({
        "pausedOnReopen":!first.state.is_running && !second.state.is_running,
        "sameTaskId":first.state.active_task_id.as_deref()==Some(task),
        "sameRecordId":first.state.active_record_id.as_deref()==Some(record),
        "sameSelectedId":first.state.selected_task_id==task,
        "taskRetained":first.state.tasks.iter().any(|t|t.id==task),
        "noOfflineAccumulation":(first_seconds-second_seconds).abs()<0.000001,
        "lastObservedCheckpointRetained":first_seconds+0.001>=latest_checkpoint,
        "withinFiveSecondObservedLoss":upper-first_seconds<=5.0 && lower-first_seconds>=-0.25,
    });
    let passed = checks
        .as_object()
        .unwrap()
        .values()
        .all(|value| value == true);
    let report = json!({"passed":passed,"mode":"recover-crash","durationSeconds":first_seconds,"paused":!first.state.is_running&&!second.state.is_running,"noOfflineTime":(first_seconds-second_seconds).abs()<0.000001,"taskId":first.state.active_task_id,"recordId":first.state.active_record_id,"ready":ready,"lastHeartbeat":heartbeat,"checks":checks,"integrity":database_integrity,"recoveredDurationSeconds":first_seconds,"durationAfterPausedWaitSeconds":second_seconds,"pausedWaitSeconds":before.elapsed().as_secs_f64(),"heartbeatRelativeLossBoundsSeconds":[lower-first_seconds,upper-first_seconds],"reopenedAtUtcMs":first.updated_at,"offlineSinceHeartbeatSeconds":(first.updated_at-heartbeat["utcMs"].as_i64().unwrap_or(first.updated_at))as f64/1000.0,"limitation":"Loss bounds use the last atomic heartbeat; the controller must add heartbeat-to-kill monotonic time for a full crash-loss bound."});
    write_json(&directory.join("recover-result.json"), &report)?;
    ensure(passed, format!("crash recovery assertion failed: {checks}"))?;
    println!(
        "{}",
        json!({"passed":true,"report":directory.join("recover-result.json")})
    );
    Ok(())
}

fn rows(connection: &Connection, query: &str) -> ProbeResult<Vec<Value>> {
    let mut statement = sql(connection.prepare(query))?;
    let count = statement.column_count();
    let mut cursor = sql(statement.query([]))?;
    let mut result = Vec::new();
    while let Some(row) = sql(cursor.next())? {
        let mut values = Vec::new();
        for index in 0..count {
            let value = match sql(row.get_ref(index))? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(v) => json!(v),
                ValueRef::Real(v) => json!(v),
                ValueRef::Text(v) => json!(String::from_utf8_lossy(v)),
                ValueRef::Blob(_) => return Err("unexpected blob in business data".into()),
            };
            values.push(value);
        }
        result.push(Value::Array(values));
    }
    Ok(result)
}
// Compare semantic relations: import deliberately creates fresh schedule IDs and segment row IDs.
// Task/record IDs, task order, schedule history/current pointer, and every segment time remain exact.
fn normalized(path: &Path) -> ProbeResult<Value> {
    let connection = readonly(path)?;
    let queries = [
        ("tasks", "SELECT id,draft,position,from_ms,until_ms FROM tasks ORDER BY position,id"),
        ("schedules", "SELECT s.task_id,s.cycle,s.custom_ms,s.from_ms,s.until_ms,s.id=t.current_schedule FROM schedules s JOIN tasks t ON t.id=s.task_id"),
        ("targets", "SELECT s.task_id,s.cycle,s.custom_ms,s.from_ms,s.until_ms,x.effective_ms,x.target_minutes FROM targets x JOIN schedules s ON s.id=x.schedule_id"),
        ("completions", "SELECT s.task_id,s.cycle,s.custom_ms,s.from_ms,s.until_ms,x.period_start,x.completed FROM completions x JOIN schedules s ON s.id=x.schedule_id"),
        ("alarms", "SELECT s.task_id,s.cycle,s.custom_ms,s.from_ms,s.until_ms,x.period_start FROM alarms x JOIN schedules s ON s.id=x.schedule_id"),
        ("records", "SELECT id,task_id,started_ms,source FROM records"),
        ("segments", "SELECT record_id,start_ms,end_ms FROM segments"),
    ];
    let mut result = BTreeMap::new();
    for (name, query) in queries {
        let mut values = rows(&connection, query)?;
        if name != "tasks" {
            values.sort_by_key(Value::to_string);
        }
        result.insert(name, values);
    }
    serde_json::to_value(result).map_err(|e| e.to_string())
}
fn diff_keys(left: &Value, right: &Value) -> Vec<String> {
    left.as_object()
        .unwrap()
        .iter()
        .filter(|(key, value)| right.get(*key) != Some(*value))
        .map(|(key, _)| key.clone())
        .collect()
}
fn metadata(path: &Path) -> ProbeResult<Value> {
    let connection = readonly(path)?;
    let raw = rows(&connection, "SELECT key,value FROM meta ORDER BY key")?;
    let mut result = serde_json::Map::new();
    for row in raw {
        result.insert(
            row[0].as_str().ok_or("meta key absent")?.into(),
            serde_json::from_str(row[1].as_str().ok_or("meta value absent")?)
                .map_err(|e| e.to_string())?,
        );
    }
    Ok(Value::Object(result))
}

fn migration(directory: &Path) -> ProbeResult<()> {
    for child in ["source", "export", "target"] {
        io(fs::create_dir(directory.join(child)))?;
    }
    let source_path = directory.join("source/data.sqlite");
    let export_path = directory.join("export/portable.sqlite");
    let target_path = directory.join("target/data.sqlite");
    let report_path = directory.join("migration-result.json");
    let mut source = Backend::open(&source_path)?;
    let mut ids = Vec::new();
    let mut drafts = Vec::new();
    for (index, cycle) in [Cycle::Daily, Cycle::Weekly, Cycle::Custom, Cycle::Total]
        .into_iter()
        .enumerate()
    {
        let new_draft = draft(
            if index < 2 {
                "同名任务"
            } else {
                "迁移验证"
            },
            cycle,
            index,
        );
        let state = source.command(
            Action::SaveTask {
                draft: new_draft.clone(),
                id: None,
            },
            true,
        )?;
        ids.push(state.state.tasks.last().unwrap().id.clone());
        drafts.push(new_draft);
    }
    source.command(
        Action::Preferences {
            patch: PreferencePatch {
                sound_enabled: Some(false),
                pinned: Some(false),
                time_zone: None,
            },
        },
        true,
    )?;
    source.command(
        Action::Reorder {
            source: ids[3].clone(),
            target: ids[0].clone(),
        },
        true,
    )?;
    // Existing and historical schedules/targets must survive import, including inactive schedules.
    drafts[0].target_minutes = 37.0;
    source.command(
        Action::SaveTask {
            draft: drafts[0].clone(),
            id: Some(ids[0].clone()),
        },
        true,
    )?;
    drafts[2].cycle = Cycle::Total;
    source.command(
        Action::SaveTask {
            draft: drafts[2].clone(),
            id: Some(ids[2].clone()),
        },
        true,
    )?;
    thread::sleep(Duration::from_millis(30));
    drafts[2].cycle = Cycle::Custom;
    drafts[2].custom_minutes = 120.0;
    source.command(
        Action::SaveTask {
            draft: drafts[2].clone(),
            id: Some(ids[2].clone()),
        },
        true,
    )?;
    for id in [&ids[0], &ids[2]] {
        source.command(Action::Complete { id: id.clone() }, true)?;
    }
    for _ in 0..2 {
        source.command(Action::Complete { id: ids[1].clone() }, true)?;
    }
    let mut historical_records = Vec::new();
    for (index, id) in ids.iter().enumerate() {
        for (days, hour, minute, duration) in if index == 0 {
            vec![(3, 23, 50, 30.0)]
        } else {
            vec![]
        } {
            let date = Local::now()
                .date_naive()
                .checked_sub_days(Days::new(days))
                .ok_or("historical date overflow")?;
            let naive = date
                .and_hms_opt(hour, minute, 0)
                .ok_or("invalid fixture time")?;
            let start = Local
                .from_local_datetime(&naive)
                .earliest()
                .ok_or("fixture local date does not exist")?;
            let prior = source
                .snapshot(true)?
                .state
                .records
                .into_iter()
                .map(|r| r.id)
                .collect::<Vec<_>>();
            let state = source.command(
                Action::SaveRecord {
                    draft: ManualRecordDraft {
                        task_id: id.clone(),
                        started_at: start.to_rfc3339_opts(SecondsFormat::Millis, false),
                        duration_minutes: duration,
                    },
                    id: None,
                },
                true,
            )?;
            historical_records.push(
                state
                    .state
                    .records
                    .iter()
                    .find(|r| !prior.contains(&r.id))
                    .ok_or("new manual record absent")?
                    .id
                    .clone(),
            );
        }
        for segment in 0..3 {
            source.command(
                Action::Toggle {
                    id: Some(id.clone()),
                },
                true,
            )?;
            thread::sleep(Duration::from_millis(130 + segment * 30));
            source.command(
                Action::Toggle {
                    id: Some(id.clone()),
                },
                true,
            )?;
            thread::sleep(Duration::from_millis(80));
        }
    }
    // Export a genuinely running timer. Export must checkpoint without pausing the source.
    let running = source.command(
        Action::Toggle {
            id: Some(ids[3].clone()),
        },
        true,
    )?;
    thread::sleep(Duration::from_millis(180));
    source.export_to(&export_path)?;
    let source_at_export = normalized(&source_path)?;
    let export_at_creation = normalized(&export_path)?;
    let source_metadata_at_export = metadata(&source_path)?;
    let source_after_export = source.snapshot(true)?;
    let export_diffs = diff_keys(&source_at_export, &export_at_creation);
    let mut exported = Backend::open(&export_path)?;
    let exported_snapshot = exported.snapshot(true)?;
    let export_metadata = metadata(&export_path)?;
    let export_integrity = integrity(&export_path)?;
    let mut target = Backend::open(&target_path)?;
    let preferences_before = target.snapshot(true)?.preferences;
    let import = target.import_from(&export_path)?;
    let imported = target.snapshot(true)?;
    let imported_normalized = normalized(&target_path)?;
    let import_diffs = diff_keys(&export_at_creation, &imported_normalized);
    let imported_metadata = metadata(&target_path)?;
    // Compare public task/record projections too (excludes session, preferences and file path).
    let public_export =
        json!({"tasks":exported_snapshot.state.tasks,"records":exported_snapshot.state.records});
    let public_target = json!({"tasks":imported.state.tasks,"records":imported.state.records});
    let repeated = target.import_from(&export_path)?;
    let after_repeat = normalized(&target_path)?;
    // Same-ID duplicates must preserve a local edit of both task and record.
    let local_id = ids[0].clone();
    let mut local_draft = drafts[0].clone();
    local_draft.note = "LOCAL WINS — 本地修改\nPreserve exact content".into();
    local_draft.title = "Local retained title".into();
    local_draft.target_minutes = 97.0;
    target.command(
        Action::SaveTask {
            draft: local_draft,
            id: Some(local_id.clone()),
        },
        true,
    )?;
    let local_record = historical_records[0].clone();
    target.command(
        Action::SaveRecord {
            draft: ManualRecordDraft {
                task_id: ids[1].clone(),
                started_at: (Utc::now() - chrono::Duration::days(10))
                    .to_rfc3339_opts(SecondsFormat::Millis, true),
                duration_minutes: 47.0,
            },
            id: Some(local_record.clone()),
        },
        true,
    )?;
    let local_before = normalized(&target_path)?;
    let local_import = target.import_from(&export_path)?;
    let local_after = normalized(&target_path)?;
    // Malformed bytes must be rejected before any target data or metadata changes.
    let corrupt = directory.join("export/corrupt.sqlite");
    io(fs::write(
        &corrupt,
        b"this is deliberately not an SQLite database",
    ))?;
    let corrupt_before = json!({"data":normalized(&target_path)?,"meta":metadata(&target_path)?});
    let corrupt_error = target.import_from(&corrupt).err();
    let corrupt_after = json!({"data":normalized(&target_path)?,"meta":metadata(&target_path)?});
    // A structurally readable SQLite file with a broken relation must also be rejected.
    let broken = directory.join("export/broken-relation.sqlite");
    io(fs::copy(&export_path, &broken))?;
    {
        let connection = sql(Connection::open(&broken))?;
        sql(connection.pragma_update(None, "foreign_keys", false))?;
        sql(connection.execute(
            "UPDATE records SET task_id='missing-fixture-task' WHERE id=?1",
            [&local_record],
        ))?;
    }
    let broken_error = target.import_from(&broken).err();
    let broken_after = json!({"data":normalized(&target_path)?,"meta":metadata(&target_path)?});
    let target_integrity = integrity(&target_path)?;
    let source_integrity = integrity(&source_path)?;
    let counts = export_at_creation
        .as_object()
        .unwrap()
        .iter()
        .map(|(k, v)| (k.clone(), json!(v.as_array().unwrap().len())))
        .collect::<serde_json::Map<_, _>>();
    let cross_midnight = exported_snapshot
        .state
        .records
        .iter()
        .filter(|r| r.source == "manual" && r.allocations.len() > 1)
        .count();
    let timer_segment_counts = {
        let connection = readonly(&export_path)?;
        rows(&connection,"SELECT r.id,COUNT(s.id),SUM(s.end_ms-s.start_ms) FROM records r JOIN segments s ON s.record_id=r.id WHERE r.source='timer' GROUP BY r.id ORDER BY r.id")?
    };
    let checks = json!({
        "fourDistinctTaskIds":ids.len()==4 && ids.iter().collect::<std::collections::HashSet<_>>().len()==4,
        "sameNameDistinctIds":exported_snapshot.state.tasks.iter().filter(|t|t.title=="同名任务").count()==2,
        "fourTaskCycles":exported_snapshot.state.tasks.iter().map(|t|format!("{:?}",t.cycle)).collect::<std::collections::HashSet<_>>().len()==4,
        "notesRetained":exported_snapshot.state.tasks.iter().all(|t|t.note.contains("Unicode café 🦀")),
        "crossMidnightHistory":cross_midnight==1,
        "timerRecordsHaveMultipleSegments":timer_segment_counts.len()==4&&timer_segment_counts.iter().all(|r|r[1].as_i64().unwrap_or(0)>=3),
        "exportKeptRunning":running.state.is_running&&source_after_export.state.is_running,
        "exportKeptSameTimer":running.state.active_record_id==source_after_export.state.active_record_id,
        "sourceExportExactRelations":export_diffs.is_empty(),
        "sourceExportExactMetadata":source_metadata_at_export==export_metadata,
        "exportReopensPaused":!exported_snapshot.state.is_running,
        "exportRetainsActiveIds":exported_snapshot.state.active_task_id==running.state.active_task_id&&exported_snapshot.state.active_record_id==running.state.active_record_id,
        "freshImportCounts":import.tasks==4&&import.records==5,
        "importExactNormalizedRelations":import_diffs.is_empty(),
        "importExactTaskRecordViews":public_export==public_target,
        "targetPreferencesPreserved":imported.preferences.sound_enabled==preferences_before.sound_enabled&&imported.preferences.pinned==preferences_before.pinned,
        "targetSessionPaused":!imported.state.is_running&&imported.state.active_task_id.is_none()&&imported.state.active_record_id.is_none(),
        "repeatImportZeroInsert":repeated.tasks==0&&repeated.records==0&&repeated.skipped==9,
        "repeatImportNoDataChange":after_repeat==imported_normalized,
        "localDuplicateZeroInsert":local_import.tasks==0&&local_import.records==0&&local_import.skipped==9,
        "localTaskAndRecordWin":local_before==local_after,
        "corruptBytesRejected":corrupt_error.is_some(),
        "corruptBytesRollback":corrupt_before==corrupt_after,
        "brokenRelationRejected":broken_error.is_some(),
        "brokenRelationRollback":corrupt_before==broken_after,
    });
    let passed = checks.as_object().unwrap().values().all(|v| v == true);
    let report = json!({"passed":passed,"mode":"migration","checks":checks,"counts":counts,"firstImport":import,"repeatImport":repeated,"localWinsImport":local_import,"crossMidnightManualRecordCount":cross_midnight,"timerSegmentCounts":timer_segment_counts,"sourceExportDiffKeys":export_diffs,"exportTargetDiffKeys":import_diffs,"sourceAtExport":source_at_export,"exportNormalized":export_at_creation,"targetAfterFreshImport":imported_normalized,"localBeforeRepeatImport":local_before,"localAfterRepeatImport":local_after,"sourceMetadataAtExport":source_metadata_at_export,"exportMetadata":export_metadata,"targetMetadataAfterFreshImport":imported_metadata,"integrity":{"source":source_integrity,"export":export_integrity,"target":target_integrity},"corruptBytesError":corrupt_error,"brokenRelationError":broken_error,"policies":{"scheduleIds":"regenerated during import; compare task/cycle/custom/from/until/current and joined relations","segmentRowIds":"regenerated during import; compare record ID and every start/end millisecond","taskAndRecordIds":"preserved exactly","taskOrder":"source order appended; empty target reproduces exact order","preferences":"export preserves source, import retains target","session":"export retains resumable IDs and reopens paused; import retains target session"}});
    write_json(&report_path, &report)?;
    source.shutdown()?;
    exported.shutdown()?;
    target.shutdown()?;
    ensure(passed, format!("migration assertions failed: {checks}"))?;
    println!("{}", json!({"passed":true,"report":report_path}));
    Ok(())
}
