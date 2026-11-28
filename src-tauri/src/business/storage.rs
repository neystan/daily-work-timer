use super::*;
use chrono::TimeZone;
use serde::de::DeserializeOwned;
use std::collections::HashMap;

const APPLICATION_ID: i64 = 0x44575431;
const FORMAT_VERSION: i64 = 3;

const CREDIT_SCHEMA: &str = "CREATE TABLE completion_credits(record_id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE, amount_ms INTEGER NOT NULL CHECK(typeof(amount_ms)='integer' AND amount_ms>0));";
const ADJUSTMENT_SCHEMA: &str = "CREATE TABLE elapsed_adjustments(record_id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE, amount_ms INTEGER NOT NULL CHECK(typeof(amount_ms)='integer' AND amount_ms!=0));";

// 已验证的旧文件在同一事务中补齐额度与修正表，保留原始计时片段。
pub(super) fn migrate(conn: &mut Connection) -> BResult<bool> {
    let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if version < FORMAT_VERSION {
        let tx = conn.transaction()?;
        if version == 1 {
            tx.execute_batch(CREDIT_SCHEMA)?;
        }
        tx.execute_batch(ADJUSTMENT_SCHEMA)?;
        tx.pragma_update(None, "user_version", FORMAT_VERSION)?;
        tx.commit()?;
        return Ok(true);
    }
    Ok(false)
}

// 只读导入旧备份时，不要求存在新版补时表，也不修改源文件。
fn has_credit_schema(conn: &Connection) -> BResult<bool> {
    Ok(conn.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? >= 2)
}

// 旧备份保持只读，只有 v3 文件才查询修正表。
fn has_adjustment_schema(conn: &Connection) -> BResult<bool> {
    Ok(conn.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? >= 3)
}

pub(super) struct TaskRow {
    pub id: String,
    pub draft: TaskDraft,
    pub from: i64,
    pub until: Option<i64>,
    pub schedule: String,
}
pub(super) struct Schedule {
    pub id: String,
    pub task: String,
    pub cycle: Cycle,
    pub custom_ms: i64,
    pub from: i64,
    pub until: Option<i64>,
}

pub(super) fn initialize(conn: &mut Connection) -> BResult<()> {
    conn.pragma_update(None, "foreign_keys", true)?;
    conn.pragma_update(None, "journal_mode", "DELETE")?;
    conn.pragma_update(None, "synchronous", "FULL")?;
    let tx = conn.transaction()?;
    tx.execute_batch("
        CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE tasks(id TEXT PRIMARY KEY CHECK(length(id)>0), draft TEXT NOT NULL, position INTEGER NOT NULL, from_ms INTEGER NOT NULL, until_ms INTEGER, current_schedule TEXT NOT NULL);
        CREATE TABLE schedules(id TEXT PRIMARY KEY CHECK(length(id)>0), task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, cycle TEXT NOT NULL CHECK(cycle IN ('daily','weekly','custom','total')), custom_ms INTEGER NOT NULL CHECK(custom_ms>0), from_ms INTEGER NOT NULL, until_ms INTEGER CHECK(until_ms IS NULL OR until_ms>=from_ms));
        CREATE INDEX schedules_task ON schedules(task_id,from_ms);
        CREATE TABLE targets(schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE, effective_ms INTEGER NOT NULL, target_minutes REAL NOT NULL CHECK(target_minutes>0), PRIMARY KEY(schedule_id,effective_ms));
        CREATE TABLE completions(schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE, period_start INTEGER NOT NULL, completed INTEGER NOT NULL CHECK(completed IN (0,1)), PRIMARY KEY(schedule_id,period_start));
        CREATE TABLE alarms(schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE, period_start INTEGER NOT NULL, PRIMARY KEY(schedule_id,period_start));
        CREATE TABLE records(id TEXT PRIMARY KEY CHECK(length(id)>0), task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, started_ms INTEGER NOT NULL, source TEXT NOT NULL CHECK(source IN ('timer','manual')));
        CREATE INDEX records_task ON records(task_id,started_ms);
        CREATE TABLE segments(id INTEGER PRIMARY KEY, record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL CHECK(end_ms>=start_ms));
        CREATE INDEX segments_record ON segments(record_id,start_ms);
        CREATE INDEX segments_time ON segments(start_ms,end_ms);
    ")?;
    tx.execute_batch(CREDIT_SCHEMA)?;
    tx.execute_batch(ADJUSTMENT_SCHEMA)?;
    tx.pragma_update(None, "application_id", APPLICATION_ID)?;
    tx.pragma_update(None, "user_version", FORMAT_VERSION)?;
    write_meta(&tx, "session", &PersistedSession::default())?;
    write_meta(
        &tx,
        "preferences",
        &Preferences {
            sound_enabled: true,
            pinned: true,
            time_zone: default_time_zone(),
        },
    )?;
    tx.commit()?;
    Ok(())
}

pub(super) fn read_meta<T: DeserializeOwned>(conn: &Connection, key: &str) -> BResult<T> {
    let value: String =
        conn.query_row("SELECT value FROM meta WHERE key=?1", [key], |r| r.get(0))?;
    Ok(serde_json::from_str(&value)?)
}
pub(super) fn write_meta<T: Serialize>(conn: &Connection, key: &str, value: &T) -> BResult<()> {
    conn.execute("INSERT INTO meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key, serde_json::to_string(value)?])?;
    Ok(())
}

pub(super) fn task_rows(conn: &Connection) -> BResult<Vec<TaskRow>> {
    let mut stmt = conn.prepare("SELECT id,draft,position,from_ms,until_ms,current_schedule FROM tasks ORDER BY position,id")?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
            r.get::<_, i64>(3)?,
            r.get::<_, Option<i64>>(4)?,
            r.get::<_, String>(5)?,
        ))
    })?;
    let mut result = Vec::new();
    for row in rows {
        let (id, draft, _, from, until, schedule) = row?;
        result.push(TaskRow {
            id,
            draft: serde_json::from_str(&draft)?,
            from,
            until,
            schedule,
        });
    }
    Ok(result)
}
pub(super) fn task_row(conn: &Connection, id: &str) -> BResult<TaskRow> {
    task_rows(conn)?
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| invalid("任务不存在。"))
}
pub(super) fn cycle_name(cycle: &Cycle) -> &'static str {
    match cycle {
        Cycle::Daily => "daily",
        Cycle::Weekly => "weekly",
        Cycle::Custom => "custom",
        Cycle::Total => "total",
    }
}
fn parse_cycle(value: &str) -> BResult<Cycle> {
    match value {
        "daily" => Ok(Cycle::Daily),
        "weekly" => Ok(Cycle::Weekly),
        "custom" => Ok(Cycle::Custom),
        "total" => Ok(Cycle::Total),
        _ => Err(invalid("未知目标周期。")),
    }
}
pub(super) fn schedule(conn: &Connection, id: &str) -> BResult<Schedule> {
    let (task, cycle, custom_ms, from, until): (String, String, i64, i64, Option<i64>) = conn
        .query_row(
            "SELECT task_id,cycle,custom_ms,from_ms,until_ms FROM schedules WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )?;
    Ok(Schedule {
        id: id.into(),
        task,
        cycle: parse_cycle(&cycle)?,
        custom_ms,
        from,
        until,
    })
}
pub(super) fn create_schedule(
    conn: &Connection,
    task: &str,
    draft: &TaskDraft,
    from: i64,
) -> BResult<String> {
    let id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO schedules(id,task_id,cycle,custom_ms,from_ms) VALUES(?1,?2,?3,?4,?5)",
        params![
            id,
            task,
            cycle_name(&draft.cycle),
            (draft.custom_minutes * 60_000.0) as i64,
            from
        ],
    )?;
    conn.execute(
        "INSERT INTO targets(schedule_id,effective_ms,target_minutes) VALUES(?1,?2,?3)",
        params![id, from, draft.target_minutes],
    )?;
    Ok(id)
}
pub(super) fn target_at(conn: &Connection, schedule: &str, period_start: i64) -> BResult<f64> {
    Ok(conn.query_row("SELECT target_minutes FROM targets WHERE schedule_id=?1 AND effective_ms<=?2 ORDER BY effective_ms DESC LIMIT 1", params![schedule, period_start], |r| r.get(0))?)
}

pub(super) fn overlap_sum(
    conn: &Connection,
    task: Option<&str>,
    from: i64,
    until: i64,
) -> BResult<i64> {
    if until <= from {
        return Ok(0);
    }
    let mut sum: f64 = if let Some(task) = task {
        conn.query_row("SELECT COALESCE(SUM(CAST(MIN(s.end_ms,?3)-MAX(s.start_ms,?2) AS REAL)),0) FROM segments s JOIN records r ON r.id=s.record_id WHERE r.task_id=?1 AND s.start_ms<?3 AND s.end_ms>?2", params![task, from, until], |r| r.get(0))?
    } else {
        conn.query_row("SELECT COALESCE(SUM(CAST(MIN(end_ms,?2)-MAX(start_ms,?1) AS REAL)),0) FROM segments WHERE start_ms<?2 AND end_ms>?1", params![from, until], |r| r.get(0))?
    };
    if has_credit_schema(conn)? {
        let credit: f64 = if let Some(task) = task {
            conn.query_row("SELECT COALESCE(SUM(CAST(c.amount_ms AS REAL)),0) FROM completion_credits c JOIN records r ON r.id=c.record_id WHERE r.task_id=?1 AND r.started_ms>=?2 AND r.started_ms<?3", params![task, from, until], |r| r.get(0))?
        } else {
            conn.query_row("SELECT COALESCE(SUM(CAST(c.amount_ms AS REAL)),0) FROM completion_credits c JOIN records r ON r.id=c.record_id WHERE r.started_ms>=?1 AND r.started_ms<?2", params![from, until], |r| r.get(0))?
        };
        sum += credit;
    }
    if has_adjustment_schema(conn)? {
        let adjustment: f64 = if let Some(task) = task {
            conn.query_row("SELECT COALESCE(SUM(CAST(a.amount_ms AS REAL)),0) FROM elapsed_adjustments a JOIN records r ON r.id=a.record_id WHERE r.task_id=?1 AND r.started_ms>=?2 AND r.started_ms<?3", params![task, from, until], |r| r.get(0))?
        } else {
            conn.query_row("SELECT COALESCE(SUM(CAST(a.amount_ms AS REAL)),0) FROM elapsed_adjustments a JOIN records r ON r.id=a.record_id WHERE r.started_ms>=?1 AND r.started_ms<?2", params![from, until], |r| r.get(0))?
        };
        sum += adjustment;
    }
    if !sum.is_finite() || sum > i64::MAX as f64 || sum < i64::MIN as f64 {
        return Err(invalid("累计时长超出支持范围。"));
    }
    Ok(sum.round() as i64)
}
pub(super) fn record_views(conn: &Connection, only: Option<&str>) -> BResult<Vec<StudyRecord>> {
    let (credit_join, record_source, duration) = if has_adjustment_schema(conn)? {
        (
            "LEFT JOIN completion_credits c ON c.record_id=r.id LEFT JOIN elapsed_adjustments a ON a.record_id=r.id",
            "CASE WHEN a.record_id IS NOT NULL THEN 'adjustment' WHEN c.record_id IS NOT NULL THEN 'completion' ELSE r.source END",
            "COALESCE(a.amount_ms,c.amount_ms,SUM(CAST(s.end_ms-s.start_ms AS REAL)),0)",
        )
    } else if has_credit_schema(conn)? {
        (
            "LEFT JOIN completion_credits c ON c.record_id=r.id",
            "CASE WHEN c.record_id IS NOT NULL THEN 'completion' ELSE r.source END",
            "COALESCE(c.amount_ms,SUM(CAST(s.end_ms-s.start_ms AS REAL)),0)",
        )
    } else {
        (
            "",
            "r.source",
            "COALESCE(SUM(CAST(s.end_ms-s.start_ms AS REAL)),0)",
        )
    };
    let condition = if only.is_some() {
        "r.id=?1"
    } else {
        "?1 IS NULL"
    };
    let sql = format!("SELECT r.id,r.task_id,r.started_ms,{record_source},{duration} FROM records r LEFT JOIN segments s ON s.record_id=r.id {credit_join} WHERE {condition} GROUP BY r.id ORDER BY r.started_ms DESC,r.id");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([only], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, f64>(4)?,
        ))
    })?;
    let mut result = Vec::new();
    for row in rows {
        let (id, task_id, start, source, duration) = row?;
        let started_at = Utc
            .timestamp_millis_opt(start)
            .single()
            .ok_or_else(|| invalid("记录开始时间无效。"))?
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        result.push(StudyRecord {
            id,
            task_id,
            started_at,
            duration_seconds: duration / 1000.0,
            source,
            allocations: Vec::new(),
        });
    }
    Ok(result)
}

pub(super) fn attach_allocations(
    conn: &Connection,
    records: &mut [StudyRecord],
    live: Option<&(String, String, i64, i64)>,
    zone: &AppTimeZone,
) -> BResult<()> {
    use std::collections::BTreeMap;
    for record in records {
        if record.source == "completion" || record.source == "adjustment" {
            let at = parse_timestamp(&record.started_at, false, zone)?;
            record.allocations = vec![DayAllocation {
                date: zone.at(at)?.format("%Y-%m-%d").to_string(),
                started_at: zone
                    .at(at)?
                    .to_rfc3339_opts(chrono::SecondsFormat::Millis, false),
                duration_seconds: record.duration_seconds,
            }];
            continue;
        }
        let mut segments = conn
            .prepare("SELECT start_ms,end_ms FROM segments WHERE record_id=?1 ORDER BY start_ms")?
            .query_map([&record.id], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if let Some((_, id, from, until)) = live {
            if id == &record.id {
                if from > until {
                    for (start, end) in &mut segments {
                        *end = (*end).min(*until).max(*start);
                    }
                } else {
                    segments.push((*from, *until));
                }
            }
        }
        let mut days: BTreeMap<String, (i64, i64)> = BTreeMap::new();
        for (mut from, until) in segments {
            while from < until {
                let (_, day_end) = day_bounds(from, zone)?;
                let end = day_end.min(until);
                if end <= from {
                    return Err(invalid("日期边界无法前进。"));
                }
                let date = zone.at(from)?.format("%Y-%m-%d").to_string();
                let entry = days.entry(date).or_insert((from, 0));
                entry.0 = entry.0.min(from);
                entry.1 += end - from;
                from = end;
            }
        }
        record.allocations = days
            .into_iter()
            .map(|(date, (first, duration))| {
                let started_at = zone
                    .at(first)?
                    .to_rfc3339_opts(chrono::SecondsFormat::Millis, false);
                Ok(DayAllocation {
                    date,
                    started_at,
                    duration_seconds: duration as f64 / 1000.0,
                })
            })
            .collect::<BResult<Vec<_>>>()?;
    }
    Ok(())
}
pub(super) fn ensure_record(conn: &Connection, id: &str) -> BResult<()> {
    if !conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM records WHERE id=?1)",
        [id],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(invalid("学习记录不存在。"));
    }
    Ok(())
}

pub(super) fn validate_session(conn: &Connection, session: &PersistedSession) -> BResult<()> {
    if !session.selected.is_empty() {
        task_row(conn, &session.selected)?;
    }
    match (&session.task, &session.record) {
        (None, None) => (),
        (Some(task), Some(record)) => {
            if !conn.query_row("SELECT EXISTS(SELECT 1 FROM records WHERE id=?1 AND task_id=?2 AND source='timer')", params![record, task], |r| r.get::<_, bool>(0))? { return Err(invalid("待续计时引用无效。")); }
        }
        _ => return Err(invalid("待续计时引用不完整。")),
    }
    Ok(())
}

pub(super) fn validate(conn: &Connection) -> BResult<()> {
    let app: i64 = conn.pragma_query_value(None, "application_id", |r| r.get(0))?;
    let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if app != APPLICATION_ID {
        return Err(invalid("此文件不是时迹的数据文件。"));
    }
    if !(1..=FORMAT_VERSION).contains(&version) {
        return Err(invalid("数据文件版本不受支持，请使用兼容版本。"));
    }
    let integrity: String = conn.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    if integrity != "ok" {
        return Err(invalid("数据文件已损坏，原文件未被覆盖。"));
    }
    if conn
        .prepare("PRAGMA foreign_key_check")?
        .query([])?
        .next()?
        .is_some()
    {
        return Err(invalid("数据文件包含无效关联。"));
    }
    let preferences: Preferences = read_meta(conn, "preferences")?;
    preferences.zone()?;
    let saved: PersistedSession = read_meta(conn, "session")?;
    validate_session(conn, &saved)?;
    for row in task_rows(conn)? {
        let mut draft = row.draft.clone();
        normalize_stored_draft(&mut draft, row.from, row.until)?;
        if row.id.is_empty() {
            return Err(invalid("任务有效期数据不一致。"));
        }
        let current = schedule(conn, &row.schedule)?;
        if current.task != row.id || current.cycle != row.draft.cycle || current.until.is_some() {
            return Err(invalid("任务当前安排无效。"));
        }
    }
    let mut stmt = conn.prepare("SELECT id FROM schedules")?;
    let ids = stmt
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in ids {
        let row = schedule(conn, &id)?;
        if row.custom_ms <= 0 || row.until.is_some_and(|until| until < row.from) {
            return Err(invalid("目标安排数据无效。"));
        }
        let _ = Utc
            .timestamp_millis_opt(row.from)
            .single()
            .ok_or_else(|| invalid("目标安排时间无效。"))?;
        let target = target_at(conn, &id, row.from)?;
        if !target.is_finite() || target <= 0.0 {
            return Err(invalid("历史目标数据无效。"));
        }
    }
    let bad_targets: i64 = conn.query_row("SELECT COUNT(*) FROM targets WHERE target_minutes<1 OR target_minutes IS NULL OR target_minutes>?1 OR target_minutes!=CAST(target_minutes AS INTEGER)", [MAX_MINUTES], |r| r.get(0))?;
    if bad_targets != 0 {
        return Err(invalid("历史目标数据无效。"));
    }
    // Validate record data in SQL without materializing history during ordinary startup.
    let bad: i64 = conn.query_row("SELECT COUNT(*) FROM records WHERE length(id)=0 OR source NOT IN ('timer','manual') OR started_ms < -62135596800000 OR started_ms > 253402300799999", [], |r| r.get(0))?;
    let bad_segments: i64 = conn.query_row("SELECT COUNT(*) FROM segments WHERE end_ms<start_ms OR start_ms < -62135596800000 OR end_ms > 253402300799999", [], |r| r.get(0))?;
    if bad != 0 || bad_segments != 0 {
        return Err(invalid("学习记录数据无效。"));
    }
    if version >= 2 {
        let bad_credits: i64 = conn.query_row("SELECT COUNT(*) FROM completion_credits c JOIN records r ON r.id=c.record_id WHERE typeof(c.amount_ms)!='integer' OR c.amount_ms<=0 OR c.amount_ms>?1 OR r.source!='manual' OR EXISTS(SELECT 1 FROM segments s WHERE s.record_id=c.record_id)", [MAX_MINUTES * 60_000.0], |r| r.get(0))?;
        if bad_credits != 0 {
            return Err(invalid("完成补时数据无效。"));
        }
    }
    if version >= 3 {
        let bad_adjustments: i64 = conn.query_row("SELECT COUNT(*) FROM elapsed_adjustments a JOIN records r ON r.id=a.record_id WHERE typeof(a.amount_ms)!='integer' OR a.amount_ms=0 OR ABS(CAST(a.amount_ms AS REAL))>?1 OR r.source!='manual' OR EXISTS(SELECT 1 FROM segments s WHERE s.record_id=a.record_id) OR EXISTS(SELECT 1 FROM completion_credits c WHERE c.record_id=a.record_id)", [MAX_MINUTES * 60_000.0], |r| r.get(0))?;
        if bad_adjustments != 0 {
            return Err(invalid("时长修正数据无效。"));
        }
    }
    // Required tables must be present even when no rows exist.
    conn.query_row("SELECT COUNT(*) FROM completions", [], |r| {
        r.get::<_, i64>(0)
    })?;
    conn.query_row("SELECT COUNT(*) FROM alarms", [], |r| r.get::<_, i64>(0))?;
    Ok(())
}

pub(super) fn import_data(dest: &Connection, source: &Connection) -> BResult<ImportReport> {
    let mut report = ImportReport::default();
    let mut position: i64 =
        dest.query_row("SELECT COALESCE(MAX(position),-1)+1 FROM tasks", [], |r| {
            r.get(0)
        })?;
    for row in task_rows(source)? {
        if dest.query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks WHERE id=?1)",
            [&row.id],
            |r| r.get::<_, bool>(0),
        )? {
            report.skipped += 1;
            continue;
        }
        let ids = source
            .prepare("SELECT id FROM schedules WHERE task_id=?1")?
            .query_map([&row.id], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mapping: HashMap<_, _> = ids
            .into_iter()
            .map(|id| (id, uuid::Uuid::new_v4().to_string()))
            .collect();
        let current = mapping
            .get(&row.schedule)
            .ok_or_else(|| invalid("导入任务缺少当前安排。"))?;
        let mut draft = row.draft.clone();
        normalize_stored_draft(&mut draft, row.from, row.until)?;
        dest.execute("INSERT INTO tasks(id,draft,position,from_ms,until_ms,current_schedule) VALUES(?1,?2,?3,?4,?5,?6)", params![row.id, serde_json::to_string(&draft)?, position, row.from, row.until, current])?;
        position += 1;
        for (old, new) in mapping {
            let s = schedule(source, &old)?;
            dest.execute("INSERT INTO schedules(id,task_id,cycle,custom_ms,from_ms,until_ms) VALUES(?1,?2,?3,?4,?5,?6)", params![new, row.id, cycle_name(&s.cycle), s.custom_ms, s.from, s.until])?;
            let targets = source
                .prepare("SELECT effective_ms,target_minutes FROM targets WHERE schedule_id=?1")?
                .query_map([&old], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for (at, target) in targets {
                dest.execute(
                    "INSERT INTO targets(schedule_id,effective_ms,target_minutes) VALUES(?1,?2,?3)",
                    params![new, at, target],
                )?;
            }
            let complete = source
                .prepare("SELECT period_start,completed FROM completions WHERE schedule_id=?1")?
                .query_map([&old], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for (at, completed) in complete {
                dest.execute(
                    "INSERT INTO completions(schedule_id,period_start,completed) VALUES(?1,?2,?3)",
                    params![new, at, completed],
                )?;
            }
            let alarms = source
                .prepare("SELECT period_start FROM alarms WHERE schedule_id=?1")?
                .query_map([&old], |r| r.get::<_, i64>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for at in alarms {
                dest.execute(
                    "INSERT INTO alarms(schedule_id,period_start) VALUES(?1,?2)",
                    params![new, at],
                )?;
            }
        }
        report.tasks += 1;
    }
    for record in record_views(source, None)? {
        if dest.query_row(
            "SELECT EXISTS(SELECT 1 FROM records WHERE id=?1)",
            [&record.id],
            |r| r.get::<_, bool>(0),
        )? {
            report.skipped += 1;
            continue;
        }
        dest.execute(
            "INSERT INTO records(id,task_id,started_ms,source) VALUES(?1,?2,?3,?4)",
            params![
                record.id,
                record.task_id,
                parse_timestamp(&record.started_at, false, &AppTimeZone::System)?,
                if record.source == "completion" || record.source == "adjustment" {
                    "manual"
                } else {
                    &record.source
                }
            ],
        )?;
        if record.source == "completion" {
            let amount: i64 = source.query_row(
                "SELECT amount_ms FROM completion_credits WHERE record_id=?1",
                [&record.id],
                |r| r.get(0),
            )?;
            dest.execute(
                "INSERT INTO completion_credits(record_id,amount_ms) VALUES(?1,?2)",
                params![record.id, amount],
            )?;
        }
        if record.source == "adjustment" {
            let amount: i64 = source.query_row(
                "SELECT amount_ms FROM elapsed_adjustments WHERE record_id=?1",
                [&record.id],
                |r| r.get(0),
            )?;
            dest.execute(
                "INSERT INTO elapsed_adjustments(record_id,amount_ms) VALUES(?1,?2)",
                params![record.id, amount],
            )?;
        }
        let segments = source
            .prepare("SELECT start_ms,end_ms FROM segments WHERE record_id=?1 ORDER BY id")?
            .query_map([&record.id], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (from, until) in segments {
            dest.execute(
                "INSERT INTO segments(record_id,start_ms,end_ms) VALUES(?1,?2,?3)",
                params![record.id, from, until],
            )?;
        }
        report.records += 1;
    }
    Ok(report)
}
