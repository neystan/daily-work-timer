use chrono::Utc;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    fmt,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

mod storage;
mod time;
use storage::*;
use time::*;

#[derive(Debug)]
struct Error(String);
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}
impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        Self(format!("数据库操作失败：{e}"))
    }
}
impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Self(format!("文件操作失败：{e}"))
    }
}
impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        Self(format!("数据格式无效：{e}"))
    }
}
type BResult<T> = Result<T, Error>;
fn invalid(message: &str) -> Error {
    Error(message.into())
}
fn public<T>(result: BResult<T>) -> Result<T, String> {
    result.map_err(|e| e.to_string())
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Cycle {
    Daily,
    Weekly,
    Custom,
    Total,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDraft {
    pub title: String,
    pub note: String,
    pub cycle: Cycle,
    pub target_minutes: f64,
    pub custom_minutes: f64,
    pub valid_from: String,
    pub valid_until: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualRecordDraft {
    pub task_id: String,
    pub started_at: String,
    pub duration_minutes: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    pub sound_enabled: bool,
    pub pinned: bool,
    #[serde(default = "default_time_zone")]
    pub time_zone: String,
}

fn default_time_zone() -> String {
    "system".into()
}

impl Preferences {
    fn zone(&self) -> BResult<AppTimeZone> {
        AppTimeZone::parse(&self.time_zone)
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreferencePatch {
    pub sound_enabled: Option<bool>,
    pub pinned: Option<bool>,
    pub time_zone: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Action {
    Select {
        id: String,
    },
    Toggle {
        id: Option<String>,
    },
    Complete {
        id: String,
    },
    Finish {
        id: String,
    },
    SetElapsed {
        id: String,
        seconds: f64,
    },
    SaveTask {
        draft: TaskDraft,
        id: Option<String>,
    },
    RemoveTask {
        id: String,
    },
    SaveRecord {
        draft: ManualRecordDraft,
        id: Option<String>,
    },
    RemoveRecord {
        id: String,
    },
    Reorder {
        source: String,
        target: String,
    },
    Preferences {
        patch: PreferencePatch,
    },
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub title: String,
    pub note: String,
    pub cycle: Cycle,
    pub target_minutes: f64,
    pub elapsed_seconds: f64,
    pub completed: bool,
    pub availability: String,
    pub custom_minutes: f64,
    pub valid_from: String,
    pub valid_until: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudyRecord {
    pub id: String,
    pub task_id: String,
    pub started_at: String,
    pub duration_seconds: f64,
    pub source: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub allocations: Vec<DayAllocation>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DayAllocation {
    pub date: String,
    pub started_at: String,
    pub duration_seconds: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub tasks: Vec<Task>,
    pub records: Vec<StudyRecord>,
    pub selected_task_id: String,
    pub active_task_id: Option<String>,
    pub active_record_id: Option<String>,
    pub is_running: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub state: State,
    pub preferences: Preferences,
    pub updated_at: i64,
    pub revision: u64,
    pub today_seconds: f64,
    pub data_file: String,
    pub history_loaded: bool,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub tasks: usize,
    pub records: usize,
    pub skipped: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
struct PersistedSession {
    selected: String,
    task: Option<String>,
    record: Option<String>,
}

#[derive(Clone)]
struct Running {
    segment: i64,
    anchor_utc: i64,
    anchor_mono: Instant,
    persisted_end: i64,
}

#[derive(Clone, Default)]
struct Session {
    saved: PersistedSession,
    running: Option<Running>,
    frozen: Option<TimePoint>,
}

#[derive(Clone, Copy)]
struct TimePoint {
    utc: i64,
    mono: Instant,
}
#[derive(Default)]
struct Clock {
    #[cfg(test)]
    fixed: Option<TimePoint>,
}
impl Clock {
    fn now(&self) -> TimePoint {
        #[cfg(test)]
        if let Some(now) = self.fixed {
            return now;
        }
        TimePoint {
            utc: Utc::now().timestamp_millis(),
            mono: Instant::now(),
        }
    }
}

pub struct Backend {
    conn: Connection,
    path: PathBuf,
    session: Session,
    preferences: Preferences,
    revision: u64,
    last_saved: Instant,
    signature: String,
    clock: Clock,
    pending_alarm: bool,
}

impl Backend {
    pub fn open(path: &Path) -> Result<Self, String> {
        public(Self::open_inner(path))
    }
    fn open_inner(path: &Path) -> BResult<Self> {
        let exists = path.exists();
        if !exists {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let mut flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        if !exists {
            flags |= OpenFlags::SQLITE_OPEN_CREATE;
        }
        let mut conn = Connection::open_with_flags(path, flags)?;
        conn.busy_timeout(Duration::from_secs(5))?;
        if exists {
            validate(&conn)?;
            if migrate(&mut conn)? {
                validate(&conn)?;
            }
        } else {
            initialize(&mut conn)?;
        }
        conn.pragma_update(None, "foreign_keys", true)?;
        let mode: String = conn.query_row("PRAGMA journal_mode=DELETE", [], |r| r.get(0))?;
        if !mode.eq_ignore_ascii_case("delete") {
            return Err(invalid("无法启用单文件保存模式。"));
        }
        conn.pragma_update(None, "synchronous", "FULL")?;
        let saved: PersistedSession = read_meta(&conn, "session")?;
        let preferences: Preferences = read_meta(&conn, "preferences")?;
        validate_session(&conn, &saved)?;
        let clock = Clock::default();
        let now = clock.now();
        let signature = boundary_signature(&conn, now.utc, &preferences.zone()?)?;
        Ok(Self {
            conn,
            path: std::fs::canonicalize(path)?,
            session: Session {
                saved,
                running: None,
                frozen: None,
            },
            preferences,
            revision: 1,
            last_saved: now.mono,
            signature,
            clock,
            pending_alarm: false,
        })
    }

    pub fn snapshot(&mut self, include_history: bool) -> Result<Snapshot, String> {
        public(self.snapshot_inner(include_history))
    }
    fn snapshot_inner(&mut self, include_history: bool) -> BResult<Snapshot> {
        if self.session.frozen.is_none() {
            self.checkpoint_inner()?;
        }
        let now = self.clock.now();
        let revision = self.revision + 1;
        let snapshot = project(
            &self.conn,
            &self.session,
            &self.preferences,
            &self.path,
            now,
            revision,
            include_history,
        )?;
        self.revision = revision;
        Ok(snapshot)
    }

    pub fn command(&mut self, action: Action, include_history: bool) -> Result<Snapshot, String> {
        public(self.command_inner(action, include_history))
    }
    fn command_inner(&mut self, action: Action, include_history: bool) -> BResult<Snapshot> {
        self.retry_pause()?;
        let now = self.clock.now();
        let mut session = self.session.clone();
        let mut preferences = self.preferences.clone();
        let tx = self.conn.transaction()?;
        let alarm = flush(&tx, &mut session, now, &preferences.zone()?)?;
        let changes_totals = matches!(
            &action,
            Action::SaveTask { .. }
                | Action::SaveRecord { .. }
                | Action::RemoveRecord { .. }
                | Action::Finish { .. }
                | Action::SetElapsed { .. }
        );
        apply_action(&tx, &mut session, &mut preferences, action, now)?;
        if changes_totals {
            suppress_reached_alarms(&tx, now.utc, &preferences.zone()?)?;
        }
        write_meta(&tx, "session", &session.saved)?;
        write_meta(&tx, "preferences", &preferences)?;
        let revision = self.revision + 1;
        let snapshot = project(
            &tx,
            &session,
            &preferences,
            &self.path,
            now,
            revision,
            include_history,
        )?;
        let signature = boundary_signature(&tx, now.utc, &preferences.zone()?)?;
        tx.commit()?;
        self.session = session;
        self.preferences = preferences;
        self.last_saved = now.mono;
        self.revision = revision;
        self.pending_alarm |= alarm && self.preferences.sound_enabled;
        self.signature = signature;
        Ok(snapshot)
    }

    pub fn checkpoint(&mut self) -> Result<bool, String> {
        public(self.checkpoint_inner())
    }
    fn checkpoint_inner(&mut self) -> BResult<bool> {
        if self.retry_pause()? {
            return Ok(true);
        }
        let now = self.clock.now();
        let signature = boundary_signature(&self.conn, now.utc, &self.preferences.zone()?)?;
        let changed = signature != self.signature;
        let expired = if let Some(id) = self
            .session
            .saved
            .task
            .as_deref()
            .filter(|_| self.session.running.is_some())
        {
            let row = task_row(&self.conn, id)?;
            availability(row.from, row.until, now.utc) != "active"
        } else {
            false
        };
        let due = self.session.running.is_some()
            && now.mono.saturating_duration_since(self.last_saved) >= Duration::from_secs(2);
        if due || expired {
            self.persist(false, now)?;
        } else if changed {
            self.revision += 1;
        }
        self.signature = signature;
        Ok(due || expired || changed)
    }
    fn persist(&mut self, pause: bool, now: TimePoint) -> BResult<()> {
        let mut session = self.session.clone();
        let tx = self.conn.transaction()?;
        let zone = self.preferences.zone()?;
        let alarm = flush(&tx, &mut session, now, &zone)?;
        if pause {
            session.running = None;
            session.frozen = None;
        }
        write_meta(&tx, "session", &session.saved)?;
        let signature = boundary_signature(&tx, now.utc, &zone)?;
        tx.commit()?;
        self.session = session;
        self.last_saved = now.mono;
        self.revision += 1;
        self.pending_alarm |= alarm && self.preferences.sound_enabled;
        self.signature = signature;
        Ok(())
    }
    fn retry_pause(&mut self) -> BResult<bool> {
        if self.session.frozen.is_none() {
            return Ok(false);
        }
        self.persist(true, self.clock.now())?;
        Ok(true)
    }
    pub fn shutdown(&mut self) -> Result<(), String> {
        let now = self.clock.now();
        self.freeze_at(now.utc, now.mono);
        public(self.persist(true, now))
    }
    pub fn export_to(&mut self, path: &Path) -> Result<(), String> {
        public(self.export_inner(path))
    }
    fn export_inner(&mut self, path: &Path) -> BResult<()> {
        self.retry_pause()?;
        if same_file(&self.path, path)? {
            return Err(invalid("请选择当前数据文件以外的导出位置。"));
        }
        let now = self.clock.now();
        self.persist(false, now)?;
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let temp = parent.join(format!(".daily-timer-export-{}.tmp", uuid::Uuid::new_v4()));
        let result = (|| -> BResult<()> {
            let mut target = Connection::open(&temp)?;
            target.pragma_update(None, "synchronous", "FULL")?;
            {
                let backup = rusqlite::backup::Backup::new(&self.conn, &mut target)?;
                backup.run_to_completion(128, Duration::from_millis(1), None)?;
            }
            validate(&target)?;
            target.close().map_err(|(_, e)| e)?;
            std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&temp)?
                .sync_all()?;
            std::fs::rename(&temp, path)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&temp);
        }
        result
    }
    pub fn import_from(&mut self, path: &Path) -> Result<ImportReport, String> {
        public(self.import_inner(path))
    }
    fn import_inner(&mut self, path: &Path) -> BResult<ImportReport> {
        self.retry_pause()?;
        if same_file(&self.path, path)? {
            return Err(invalid("不能将当前正在使用的数据文件导入自身。"));
        }
        let source = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        source.busy_timeout(Duration::from_secs(5))?;
        source.execute_batch("BEGIN")?;
        validate(&source)?;
        let now = self.clock.now();
        let mut session = self.session.clone();
        let tx = self.conn.transaction()?;
        let zone = self.preferences.zone()?;
        let alarm = flush(&tx, &mut session, now, &zone)?;
        let report = import_data(&tx, &source)?;
        suppress_reached_alarms(&tx, now.utc, &zone)?;
        if session.saved.selected.is_empty() {
            session.saved.selected = task_rows(&tx)?
                .first()
                .map(|r| r.id.clone())
                .unwrap_or_default();
        }
        write_meta(&tx, "session", &session.saved)?;
        let signature = boundary_signature(&tx, now.utc, &zone)?;
        tx.commit()?;
        self.session = session;
        self.last_saved = now.mono;
        self.revision += 1;
        self.pending_alarm |= alarm && self.preferences.sound_enabled;
        self.signature = signature;
        Ok(report)
    }
    pub fn revision(&self) -> u64 {
        self.revision
    }
    pub fn take_alarm(&mut self) -> bool {
        std::mem::take(&mut self.pending_alarm)
    }
    pub fn freeze_at(&mut self, utc: i64, mono: Instant) {
        if self.session.frozen.is_none_or(|frozen| mono < frozen.mono) {
            self.session.frozen = Some(TimePoint { utc, mono });
            self.revision += 1;
        }
    }
    pub fn pause_after_unannounced_resume(&mut self) {
        if let Some(run) = &self.session.running {
            let elapsed = run.persisted_end.saturating_sub(run.anchor_utc).max(0) as u64;
            let cutoff = TimePoint {
                utc: run.persisted_end,
                mono: run.anchor_mono + Duration::from_millis(elapsed),
            };
            self.freeze_at(cutoff.utc, cutoff.mono);
        }
    }
}

fn project(
    conn: &Connection,
    session: &Session,
    preferences: &Preferences,
    path: &Path,
    now: TimePoint,
    revision: u64,
    include_history: bool,
) -> BResult<Snapshot> {
    let zone = preferences.zone()?;
    let live = live_tail(conn, session, now)?;
    let mut tasks = Vec::new();
    for row in task_rows(conn)? {
        let schedule = schedule(conn, &row.schedule)?;
        let (start, end) = period(&schedule, now.utc, &zone)?;
        let end = end.min(row.until.unwrap_or(MAX_TIME));
        let target = target_at(conn, &schedule.id, start.max(now.utc))?;
        let mut elapsed = overlap_sum(conn, Some(&row.id), start, end)?;
        if let Some((task, _, from, until)) = &live {
            if task == &row.id {
                elapsed += signed_intersect(*from, *until, start, end);
            }
        }
        let completed = conn
            .query_row(
                "SELECT completed FROM completions WHERE schedule_id=?1 AND period_start=?2",
                params![schedule.id, start],
                |r| r.get::<_, bool>(0),
            )
            .optional()?
            .unwrap_or(false);
        tasks.push(Task {
            id: row.id,
            title: row.draft.title,
            note: row.draft.note,
            cycle: row.draft.cycle,
            target_minutes: target,
            // 删除正向记录可能使净额为负；倒计时从零开始，历史仍保留真实修正净额。
            elapsed_seconds: elapsed.max(0) as f64 / 1000.0,
            completed,
            availability: availability(row.from, row.until, now.utc).into(),
            custom_minutes: row.draft.custom_minutes,
            valid_from: local_input(row.from, &zone)?,
            valid_until: row
                .until
                .map(|ms| local_input(ms, &zone))
                .transpose()?
                .unwrap_or_default(),
        });
    }
    let mut records = record_views(
        conn,
        if include_history {
            None
        } else {
            Some(session.saved.record.as_deref().unwrap_or(""))
        },
    )?;
    if let Some((_, record, from, until)) = &live {
        if let Some(row) = records.iter_mut().find(|r| &r.id == record) {
            row.duration_seconds += (until - from) as f64 / 1000.0;
        }
    }
    if include_history {
        attach_allocations(conn, &mut records, live.as_ref(), &zone)?;
    }
    let (day_start, day_end) = day_bounds(now.utc, &zone)?;
    let mut today = overlap_sum(conn, None, day_start, day_end)?;
    if let Some((_, _, from, until)) = live {
        today += signed_intersect(from, until, day_start, day_end);
    }
    Ok(Snapshot {
        state: State {
            tasks,
            records,
            selected_task_id: session.saved.selected.clone(),
            active_task_id: session.saved.task.clone(),
            active_record_id: session.saved.record.clone(),
            is_running: session.running.is_some() && session.frozen.is_none(),
        },
        preferences: preferences.clone(),
        updated_at: now.utc,
        revision,
        today_seconds: today as f64 / 1000.0,
        data_file: path.to_string_lossy().into_owned(),
        history_loaded: include_history,
    })
}

fn same_file(current: &Path, other: &Path) -> BResult<bool> {
    if other.exists() {
        return Ok(std::fs::canonicalize(other)? == current);
    }
    Ok(false)
}

fn flush(
    conn: &Connection,
    session: &mut Session,
    now: TimePoint,
    zone: &AppTimeZone,
) -> BResult<bool> {
    let frozen = session.frozen.is_some();
    let now = session.frozen.unwrap_or(now);
    let mut alarm = false;
    if let Some(run) = &mut session.running {
        let id = session
            .saved
            .task
            .as_deref()
            .ok_or_else(|| invalid("运行任务引用无效。"))?;
        let row = task_row(conn, id)?;
        let elapsed = now
            .mono
            .saturating_duration_since(run.anchor_mono)
            .as_millis()
            .min(i64::MAX as u128) as i64;
        let raw_end = run.anchor_utc.saturating_add(elapsed);
        let end = row
            .until
            .map_or(raw_end, |until| raw_end.min(until))
            .max(if frozen {
                run.anchor_utc
            } else {
                run.persisted_end
            });
        let schedule = schedule(conn, &row.schedule)?;
        let mut cursor = run.persisted_end;
        while cursor < end {
            let (start, until) = period(&schedule, cursor, zone)?;
            let until = until.min(row.until.unwrap_or(MAX_TIME));
            if until <= cursor {
                return Err(invalid("目标周期边界无效。"));
            }
            let before = overlap_sum(conn, Some(id), start, until)? as f64;
            let after = before + intersect(run.persisted_end, end, start, until) as f64;
            let target = target_at(conn, &schedule.id, start.max(end.min(until - 1)))? * 60_000.0;
            if before < target && after >= target {
                alarm |= conn.execute(
                    "INSERT OR IGNORE INTO alarms(schedule_id,period_start) VALUES(?1,?2)",
                    params![schedule.id, start],
                )? > 0;
            }
            cursor = until.min(end);
        }
        conn.execute(
            "UPDATE segments SET end_ms=?1 WHERE id=?2",
            params![end, run.segment],
        )?;
        run.persisted_end = end;
        if availability(row.from, row.until, now.utc) != "active"
            || row.until.is_some_and(|until| raw_end >= until)
        {
            session.running = None;
        }
    }
    Ok(alarm)
}

fn suppress_reached_alarms(conn: &Connection, now: i64, zone: &AppTimeZone) -> BResult<()> {
    for row in task_rows(conn)? {
        let schedule = schedule(conn, &row.schedule)?;
        let (start, until) = period(&schedule, now, zone)?;
        let until = until.min(row.until.unwrap_or(MAX_TIME));
        if overlap_sum(conn, Some(&row.id), start, until)? as f64
            >= target_at(conn, &schedule.id, start.max(now))? * 60_000.0
        {
            conn.execute(
                "INSERT OR IGNORE INTO alarms(schedule_id,period_start) VALUES(?1,?2)",
                params![schedule.id, start],
            )?;
        }
    }
    Ok(())
}

fn switch_time_zone(
    conn: &Connection,
    now: i64,
    previous: &AppTimeZone,
    next: &AppTimeZone,
) -> BResult<()> {
    for row in task_rows(conn)? {
        let mut draft = row.draft.clone();
        if normalize_stored_draft(&mut draft, row.from, row.until)? {
            conn.execute(
                "UPDATE tasks SET draft=?1 WHERE id=?2",
                params![serde_json::to_string(&draft)?, row.id],
            )?;
        }
        let schedule = schedule(conn, &row.schedule)?;
        let (old_start, _) = period(&schedule, now, previous)?;
        let (new_start, _) = period(&schedule, now, next)?;
        if old_start == new_start {
            continue;
        }
        let completed = conn
            .query_row(
                "SELECT completed FROM completions WHERE schedule_id=?1 AND period_start=?2",
                params![schedule.id, old_start],
                |r| r.get::<_, bool>(0),
            )
            .optional()?
            .unwrap_or(false);
        conn.execute(
            "INSERT INTO completions(schedule_id,period_start,completed) VALUES(?1,?2,?3) ON CONFLICT(schedule_id,period_start) DO UPDATE SET completed=excluded.completed",
            params![schedule.id, new_start, completed],
        )?;
        let alarmed: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM alarms WHERE schedule_id=?1 AND period_start=?2)",
            params![schedule.id, old_start],
            |r| r.get(0),
        )?;
        if alarmed {
            conn.execute(
                "INSERT OR IGNORE INTO alarms(schedule_id,period_start) VALUES(?1,?2)",
                params![schedule.id, new_start],
            )?;
        }
    }
    // Re-grouping existing actuals may already satisfy a target in the new day/week.
    // That is not a fresh timer crossing, so persist deduplication without an alarm.
    suppress_reached_alarms(conn, now, next)
}

fn live_tail(
    conn: &Connection,
    session: &Session,
    now: TimePoint,
) -> BResult<Option<(String, String, i64, i64)>> {
    let frozen = session.frozen.is_some();
    let now = session.frozen.unwrap_or(now);
    let Some(run) = &session.running else {
        return Ok(None);
    };
    let task = session
        .saved
        .task
        .as_ref()
        .ok_or_else(|| invalid("运行任务引用无效。"))?;
    let record = session
        .saved
        .record
        .as_ref()
        .ok_or_else(|| invalid("运行记录引用无效。"))?;
    let row = task_row(conn, task)?;
    let elapsed = now
        .mono
        .saturating_duration_since(run.anchor_mono)
        .as_millis()
        .min(i64::MAX as u128) as i64;
    let end = run.anchor_utc.saturating_add(elapsed);
    let end = row
        .until
        .map_or(end, |until| end.min(until))
        .max(if frozen {
            run.anchor_utc
        } else {
            run.persisted_end
        });
    Ok(Some((task.clone(), record.clone(), run.persisted_end, end)))
}

fn apply_action(
    conn: &Connection,
    session: &mut Session,
    preferences: &mut Preferences,
    action: Action,
    now: TimePoint,
) -> BResult<()> {
    let zone = preferences.zone()?;
    match action {
        Action::Select { id } => {
            task_row(conn, &id)?;
            session.saved.selected = id;
        }
        Action::Toggle { id } => {
            let id = id
                .or_else(|| session.saved.task.clone())
                .unwrap_or_else(|| session.saved.selected.clone());
            let row = task_row(conn, &id)?;
            if session.running.is_some() && session.saved.task.as_deref() == Some(&id) {
                session.running = None;
            } else {
                if availability(row.from, row.until, now.utc) != "active" {
                    return Err(invalid("任务不在有效期内，不能开始或继续。"));
                }
                session.running = None;
                let resume = if session.saved.task.as_deref() == Some(&id) {
                    session.saved.record.clone().filter(|record| {
                        conn.query_row(
                            "SELECT source='timer' FROM records WHERE id=?1 AND task_id=?2",
                            params![record, id],
                            |r| r.get::<_, bool>(0),
                        )
                        .optional()
                        .ok()
                        .flatten()
                        .unwrap_or(false)
                    })
                } else {
                    None
                };
                let record = if let Some(record) = resume {
                    record
                } else {
                    let record = uuid::Uuid::new_v4().to_string();
                    conn.execute("INSERT INTO records(id,task_id,started_ms,source) VALUES(?1,?2,?3,'timer')", params![record, id, now.utc])?;
                    record
                };
                conn.execute(
                    "INSERT INTO segments(record_id,start_ms,end_ms) VALUES(?1,?2,?2)",
                    params![record, now.utc],
                )?;
                session.running = Some(Running {
                    segment: conn.last_insert_rowid(),
                    anchor_utc: now.utc,
                    anchor_mono: now.mono,
                    persisted_end: now.utc,
                });
                session.saved.task = Some(id.clone());
                session.saved.record = Some(record);
                session.saved.selected = id;
            }
        }
        Action::Complete { id } => {
            let row = task_row(conn, &id)?;
            let schedule = schedule(conn, &row.schedule)?;
            let (start, _) = period(&schedule, now.utc, &zone)?;
            conn.execute("INSERT INTO completions(schedule_id,period_start,completed) VALUES(?1,?2,1) ON CONFLICT(schedule_id,period_start) DO UPDATE SET completed=NOT completed", params![schedule.id, start])?;
        }
        Action::Finish { id } => {
            let row = task_row(conn, &id)?;
            if availability(row.from, row.until, now.utc) != "active" {
                return Err(invalid("任务不在有效期内，不能完成。"));
            }
            let schedule = schedule(conn, &row.schedule)?;
            let (start, end) = period(&schedule, now.utc, &zone)?;
            let target = target_at(conn, &schedule.id, start.max(now.utc))?;
            let elapsed = overlap_sum(
                conn,
                Some(&id),
                start,
                end.min(row.until.unwrap_or(MAX_TIME)),
            )?;
            let missing = ((target * 60_000.0).round() as i64)
                .saturating_sub(elapsed)
                .max(0);
            if missing > 0 {
                let record = uuid::Uuid::new_v4().to_string();
                // 补时是点击时刻的额度，不能用虚构区间影响其他日期的统计。
                conn.execute(
                    "INSERT INTO records(id,task_id,started_ms,source) VALUES(?1,?2,?3,'manual')",
                    params![record, id, now.utc],
                )?;
                conn.execute(
                    "INSERT INTO completion_credits(record_id,amount_ms) VALUES(?1,?2)",
                    params![record, missing],
                )?;
            }
            if session.saved.task.as_deref() == Some(&id) {
                session.running = None;
            }
            session.saved.selected = id;
            conn.execute("INSERT INTO completions(schedule_id,period_start,completed) VALUES(?1,?2,1) ON CONFLICT(schedule_id,period_start) DO UPDATE SET completed=1", params![schedule.id, start])?;
        }
        Action::SetElapsed { id, seconds } => {
            let row = task_row(conn, &id)?;
            if availability(row.from, row.until, now.utc) != "active" {
                return Err(invalid("任务不在有效期内，不能调整已投入时长。"));
            }
            if !seconds.is_finite()
                || seconds < 0.0
                || seconds.fract() != 0.0
                || seconds > MAX_MINUTES * 60.0
            {
                return Err(invalid("已投入时长须为支持范围内的非负整数秒。"));
            }
            let schedule = schedule(conn, &row.schedule)?;
            let (start, end) = period(&schedule, now.utc, &zone)?;
            let elapsed = overlap_sum(
                conn,
                Some(&id),
                start,
                end.min(row.until.unwrap_or(MAX_TIME)),
            )?;
            let desired = (seconds * 1000.0).round() as i64;
            let difference = desired
                .checked_sub(elapsed)
                .ok_or_else(|| invalid("时长修正超出支持范围。"))?;
            if (difference as f64).abs() > MAX_MINUTES * 60_000.0 {
                return Err(invalid("单次时长修正超出支持范围。"));
            }
            if difference != 0 {
                let record = uuid::Uuid::new_v4().to_string();
                // 修正只在当前时刻记净额，保留原始学习片段、完成标记和运行状态。
                conn.execute(
                    "INSERT INTO records(id,task_id,started_ms,source) VALUES(?1,?2,?3,'manual')",
                    params![record, id, now.utc],
                )?;
                conn.execute(
                    "INSERT INTO elapsed_adjustments(record_id,amount_ms) VALUES(?1,?2)",
                    params![record, difference],
                )?;
            }
        }
        Action::SaveTask { mut draft, id } => {
            let (from, until) = validate_draft(&mut draft, &zone)?;
            if let Some(id) = id {
                let before = task_row(conn, &id)?;
                let changes_cycle = before.draft.cycle != draft.cycle
                    || (draft.cycle == Cycle::Custom
                        && before.draft.custom_minutes != draft.custom_minutes);
                if changes_cycle
                    && session.running.is_some()
                    && session.saved.task.as_deref() == Some(&id)
                {
                    return Err(invalid("请先暂停任务，再修改目标周期。"));
                }
                let schedule_id = if changes_cycle {
                    conn.execute(
                        "UPDATE schedules SET until_ms=?1 WHERE id=?2",
                        params![now.utc, before.schedule],
                    )?;
                    create_schedule(conn, &id, &draft, now.utc)?
                } else {
                    let mut schedule = schedule(conn, &before.schedule)?;
                    if schedule.cycle != Cycle::Custom
                        && before.from > now.utc
                        && from < before.from
                        && schedule.from == before.from
                    {
                        conn.execute("UPDATE targets SET effective_ms=?1 WHERE schedule_id=?2 AND effective_ms=?3", params![from, schedule.id, schedule.from])?;
                        conn.execute(
                            "UPDATE schedules SET from_ms=?1 WHERE id=?2",
                            params![from, schedule.id],
                        )?;
                        schedule.from = from;
                    }
                    let (start, _) = period(&schedule, now.utc, &zone)?;
                    // A time-zone change can move this period's start before the latest edit.
                    // Keep later edits authoritative, including when updating the target again.
                    let latest: i64 = conn.query_row(
                        "SELECT MAX(effective_ms) FROM targets WHERE schedule_id=?1",
                        [&schedule.id],
                        |r| r.get(0),
                    )?;
                    let start = start.max(latest);
                    conn.execute("INSERT INTO targets(schedule_id,effective_ms,target_minutes) VALUES(?1,?2,?3) ON CONFLICT(schedule_id,effective_ms) DO UPDATE SET target_minutes=excluded.target_minutes", params![before.schedule, start, draft.target_minutes])?;
                    before.schedule
                };
                conn.execute("UPDATE tasks SET draft=?1,from_ms=?2,until_ms=?3,current_schedule=?4 WHERE id=?5", params![serde_json::to_string(&draft)?, from, until, schedule_id, id])?;
                if session.saved.task.as_deref() == Some(&id)
                    && availability(from, until, now.utc) != "active"
                {
                    session.running = None;
                }
            } else {
                let id = uuid::Uuid::new_v4().to_string();
                let order: i64 =
                    conn.query_row("SELECT COALESCE(MAX(position),-1)+1 FROM tasks", [], |r| {
                        r.get(0)
                    })?;
                conn.execute("INSERT INTO tasks(id,draft,position,from_ms,until_ms,current_schedule) VALUES(?1,?2,?3,?4,?5,'')", params![id, serde_json::to_string(&draft)?, order, from, until])?;
                let schedule_id = create_schedule(conn, &id, &draft, from)?;
                conn.execute(
                    "UPDATE tasks SET current_schedule=?1 WHERE id=?2",
                    params![schedule_id, id],
                )?;
                if session.saved.selected.is_empty() {
                    session.saved.selected = id;
                }
            }
        }
        Action::RemoveTask { id } => {
            task_row(conn, &id)?;
            conn.execute("DELETE FROM tasks WHERE id=?1", [&id])?;
            if session.saved.task.as_deref() == Some(&id) {
                session.running = None;
                session.saved.task = None;
                session.saved.record = None;
            }
            if session.saved.selected == id {
                session.saved.selected = task_rows(conn)?
                    .first()
                    .map(|r| r.id.clone())
                    .unwrap_or_default();
            }
        }
        Action::SaveRecord { draft, id } => {
            if let Some(id) = &id {
                let adjustment: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM elapsed_adjustments WHERE record_id=?1)",
                    [id],
                    |r| r.get(0),
                )?;
                if adjustment {
                    return Err(invalid(
                        "时长修正请通过任务的已投入时间重新调整，或删除此修正。",
                    ));
                }
            }
            task_row(conn, &draft.task_id)?;
            let start = parse_timestamp(&draft.started_at, false, &zone)?;
            if !draft.duration_minutes.is_finite() || draft.duration_minutes <= 0.0 {
                return Err(invalid("学习时长必须为正数。"));
            }
            let millis = draft.duration_minutes * 60_000.0;
            let is_credit = if let Some(id) = &id {
                conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM completion_credits WHERE record_id=?1)",
                    [id],
                    |r| r.get::<_, bool>(0),
                )?
            } else {
                false
            };
            if millis < 1.0
                || millis > MAX_MINUTES * 60_000.0
                || (!is_credit && millis > (MAX_TIME - start) as f64)
            {
                return Err(invalid("学习时长超出支持范围。"));
            }
            let end = start.saturating_add(millis.round() as i64);
            let record = if let Some(id) = id {
                ensure_record(conn, &id)?;
                if session.saved.record.as_deref() == Some(&id) && session.running.is_some() {
                    return Err(invalid("请先暂停，再修改当前记录。"));
                }
                conn.execute(
                    "UPDATE records SET task_id=?1,started_ms=?2,source='manual' WHERE id=?3",
                    params![draft.task_id, start, id],
                )?;
                conn.execute("DELETE FROM segments WHERE record_id=?1", [&id])?;
                if session.saved.record.as_deref() == Some(&id) {
                    session.saved.record = None;
                    session.saved.task = None;
                }
                id
            } else {
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO records(id,task_id,started_ms,source) VALUES(?1,?2,?3,'manual')",
                    params![id, draft.task_id, start],
                )?;
                id
            };
            if is_credit {
                conn.execute(
                    "UPDATE completion_credits SET amount_ms=?1 WHERE record_id=?2",
                    params![millis.round() as i64, record],
                )?;
            } else {
                conn.execute(
                    "INSERT INTO segments(record_id,start_ms,end_ms) VALUES(?1,?2,?3)",
                    params![record, start, end],
                )?;
            }
        }
        Action::RemoveRecord { id } => {
            ensure_record(conn, &id)?;
            if session.saved.record.as_deref() == Some(&id) && session.running.is_some() {
                return Err(invalid("请先暂停，再删除当前记录。"));
            }
            conn.execute("DELETE FROM records WHERE id=?1", [&id])?;
            if session.saved.record.as_deref() == Some(&id) {
                session.saved.record = None;
                session.saved.task = None;
            }
        }
        Action::Reorder { source, target } => {
            let mut rows = task_rows(conn)?;
            let source = rows
                .iter()
                .position(|r| r.id == source)
                .ok_or_else(|| invalid("待排序任务不存在。"))?;
            let target = rows
                .iter()
                .position(|r| r.id == target)
                .ok_or_else(|| invalid("目标任务不存在。"))?;
            let row = rows.remove(source);
            rows.insert(target, row);
            for (index, row) in rows.iter().enumerate() {
                conn.execute(
                    "UPDATE tasks SET position=?1 WHERE id=?2",
                    params![index as i64, row.id],
                )?;
            }
        }
        Action::Preferences { patch } => {
            if let Some(value) = patch.time_zone {
                let next_zone = AppTimeZone::parse(&value)?;
                if value != preferences.time_zone {
                    switch_time_zone(conn, now.utc, &zone, &next_zone)?;
                    preferences.time_zone = value;
                }
            }
            if let Some(value) = patch.sound_enabled {
                preferences.sound_enabled = value;
            }
            if let Some(value) = patch.pinned {
                preferences.pinned = value;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
