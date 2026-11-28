use super::*;
use chrono::{Local, TimeZone};
use std::{fs, path::PathBuf};

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!("daily-timer-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&p).unwrap();
        Self(p)
    }
    fn file(&self, n: &str) -> PathBuf {
        self.0.join(n)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn draft(title: &str, cycle: Cycle) -> TaskDraft {
    TaskDraft {
        title: title.into(),
        note: String::new(),
        cycle,
        target_minutes: 60.0,
        custom_minutes: 90.0,
        valid_from: "2026-01-01T00:00".into(),
        valid_until: String::new(),
    }
}
fn add(b: &mut Backend, title: &str, cycle: Cycle) -> String {
    b.command(
        Action::SaveTask {
            draft: draft(title, cycle),
            id: None,
        },
        true,
    )
    .unwrap()
    .state
    .tasks
    .last()
    .unwrap()
    .id
    .clone()
}
fn toggle(b: &mut Backend, id: &str) -> Snapshot {
    b.command(
        Action::Toggle {
            id: Some(id.into()),
        },
        true,
    )
    .unwrap()
}
fn local(s: &str) -> i64 {
    Local
        .from_local_datetime(&chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M").unwrap())
        .single()
        .unwrap()
        .timestamp_millis()
}

impl Backend {
    fn set_test_time(&mut self, utc: i64) {
        let mono = Instant::now();
        self.clock.fixed = Some(TimePoint { utc, mono });
        self.last_saved = mono;
        self.signature =
            boundary_signature(&self.conn, utc, &self.preferences.zone().unwrap()).unwrap();
    }
    fn advance(&mut self, millis: i64) {
        let now = self.clock.fixed.as_mut().unwrap();
        now.utc += millis;
        now.mono += Duration::from_millis(millis as u64);
    }
}

#[test]
fn empty_database_resume_switch_and_recover_without_offline_time() {
    let temp = Temp::new();
    let path = temp.file("data.sqlite3");
    let mut b = Backend::open(&path).unwrap();
    b.set_test_time(local("2026-11-26T12:00"));
    assert!(b.snapshot(true).unwrap().state.tasks.is_empty());
    let a = add(&mut b, "A", Cycle::Daily);
    let other = add(&mut b, "B", Cycle::Daily);
    let record = toggle(&mut b, &a).state.active_record_id.unwrap();
    b.advance(20_000);
    toggle(&mut b, &a);
    b.advance(500_000);
    let resumed = toggle(&mut b, &a);
    assert_eq!(
        resumed.state.active_record_id.as_deref(),
        Some(record.as_str())
    );
    b.advance(10_000);
    b.shutdown().unwrap();
    drop(b);
    let mut b = Backend::open(&path).unwrap();
    b.set_test_time(local("2026-11-27T12:00"));
    let s = b.snapshot(true).unwrap();
    assert!(!s.state.is_running);
    assert_eq!(s.state.records[0].duration_seconds, 30.0);
    toggle(&mut b, &other);
    b.advance(1_000);
    toggle(&mut b, &a);
    assert_ne!(
        b.snapshot(true).unwrap().state.active_record_id.unwrap(),
        record
    );
}

// 用真实业务命令完成任务，避免测试绕过事务与快照投影。
fn finish(b: &mut Backend, id: &str) -> Snapshot {
    b.command(Action::Finish { id: id.into() }, true).unwrap()
}

// 通过事务入口设置已投入，测试覆盖真实刷盘及快照行为。
fn set_elapsed(b: &mut Backend, id: &str, seconds: f64) -> Snapshot {
    b.command(
        Action::SetElapsed {
            id: id.into(),
            seconds,
        },
        true,
    )
    .unwrap()
}

// 修改已投入只产生净额修正，计时不中断，完成标记和原始片段保持不变。
#[test]
fn elapsed_correction_preserves_running_record_and_completion() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("elapsed-running.sqlite3")).unwrap();
    b.set_test_time(utc("2026-11-26T12:00:00Z"));
    zone(&mut b, "UTC").unwrap();
    let id = add(&mut b, "调整时长", Cycle::Daily);
    b.command(Action::Complete { id: id.clone() }, true)
        .unwrap();
    let active = toggle(&mut b, &id).state.active_record_id.unwrap();
    b.advance(12_375);
    let increased = set_elapsed(&mut b, &id, 120.0);
    assert!(increased.state.is_running);
    assert!(increased.state.tasks[0].completed);
    assert_eq!(
        increased.state.active_record_id.as_deref(),
        Some(active.as_str())
    );
    assert_eq!(increased.state.tasks[0].elapsed_seconds, 120.0);
    assert_eq!(increased.today_seconds, 120.0);
    assert_eq!(
        increased
            .state
            .records
            .iter()
            .find(|r| r.id == active)
            .unwrap()
            .duration_seconds,
        12.375
    );
    b.advance(5_000);
    let decreased = set_elapsed(&mut b, &id, 3.0);
    assert!(decreased.state.is_running);
    assert_eq!(decreased.state.tasks[0].elapsed_seconds, 3.0);
    assert_eq!(
        decreased
            .state
            .records
            .iter()
            .find(|r| r.id == active)
            .unwrap()
            .duration_seconds,
        17.375
    );
    assert_eq!(
        decreased
            .state
            .records
            .iter()
            .find(|r| r.source == "adjustment" && r.duration_seconds < 0.0)
            .unwrap()
            .duration_seconds,
        -122.0
    );
    let no_op = set_elapsed(&mut b, &id, 3.0);
    assert_eq!(no_op.state.records.len(), decreased.state.records.len());
    b.advance(2_000);
    assert_eq!(
        b.snapshot(true).unwrap().state.tasks[0].elapsed_seconds,
        5.0
    );
    toggle(&mut b, &id);
    let paused = set_elapsed(&mut b, &id, 0.0);
    assert!(!paused.state.is_running);
    assert_eq!(paused.state.tasks[0].elapsed_seconds, 0.0);
    assert!(paused.state.tasks[0].completed);
}

// 修正归属于所选时区的当前日期和当前周期，不伪造过去的计时区间。
#[test]
fn elapsed_correction_uses_current_period_and_keeps_signed_day_totals() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("elapsed-period.sqlite3")).unwrap();
    b.set_test_time(utc("2026-11-26T12:00:00Z"));
    zone(&mut b, "UTC").unwrap();
    let id = add(&mut b, "跨日调整", Cycle::Total);
    toggle(&mut b, &id);
    b.advance(60_000);
    toggle(&mut b, &id);
    b.set_test_time(utc("2026-11-27T01:00:00Z"));
    let corrected = set_elapsed(&mut b, &id, 10.0);
    assert_eq!(corrected.state.tasks[0].elapsed_seconds, 10.0);
    assert_eq!(corrected.today_seconds, -50.0);
    let correction = corrected
        .state
        .records
        .iter()
        .find(|r| r.source == "adjustment")
        .unwrap();
    assert_eq!(correction.allocations.len(), 1);
    assert_eq!(correction.allocations[0].date, "2026-11-27");
    assert_eq!(correction.allocations[0].duration_seconds, -50.0);
    zone(&mut b, "America/Los_Angeles").unwrap();
    assert_eq!(
        b.snapshot(true)
            .unwrap()
            .state
            .records
            .iter()
            .find(|r| r.source == "adjustment")
            .unwrap()
            .allocations[0]
            .date,
        "2026-11-26"
    );
    let daily = add(&mut b, "每日", Cycle::Daily);
    set_elapsed(&mut b, &daily, 120.0);
    b.set_test_time(utc("2026-11-28T12:00:00Z"));
    let next = set_elapsed(&mut b, &daily, 5.0);
    assert_eq!(
        next.state
            .tasks
            .iter()
            .find(|t| t.id == daily)
            .unwrap()
            .elapsed_seconds,
        5.0
    );
}

// 非法输入和数据库故障必须整体回滚，不能吞掉尚未保存的计时。
#[test]
fn elapsed_correction_validation_and_write_failure_are_atomic() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("elapsed-rollback.sqlite3")).unwrap();
    b.set_test_time(utc("2026-11-26T12:00:00Z"));
    let id = add(&mut b, "调整校验", Cycle::Daily);
    toggle(&mut b, &id);
    b.advance(10_000);
    for seconds in [-1.0, 0.5, f64::NAN, f64::INFINITY, MAX_MINUTES * 60.0 + 1.0] {
        assert!(b
            .command(
                Action::SetElapsed {
                    id: id.clone(),
                    seconds
                },
                true
            )
            .is_err());
    }
    b.conn.execute_batch("CREATE TEMP TRIGGER fail_adjustment BEFORE INSERT ON elapsed_adjustments BEGIN SELECT RAISE(ABORT,'injected adjustment failure'); END;").unwrap();
    assert!(b
        .command(
            Action::SetElapsed {
                id: id.clone(),
                seconds: 120.0
            },
            true
        )
        .is_err());
    assert!(b.snapshot(true).unwrap().state.is_running);
    b.conn
        .execute_batch("DROP TRIGGER fail_adjustment;")
        .unwrap();
    let corrected = set_elapsed(&mut b, &id, 120.0);
    assert_eq!(
        corrected
            .state
            .records
            .iter()
            .find(|r| r.source == "timer")
            .unwrap()
            .duration_seconds,
        10.0
    );
    assert_eq!(corrected.state.tasks[0].elapsed_seconds, 120.0);
}

// 修正只允许通过任务总额重新设置或删除；删掉正向记录时历史保留负净额。
#[test]
fn elapsed_correction_is_read_only_and_can_be_deleted() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("elapsed-delete.sqlite3")).unwrap();
    b.set_test_time(utc("2026-11-26T12:00:00Z"));
    zone(&mut b, "UTC").unwrap();
    let id = add(&mut b, "修正记录", Cycle::Total);
    toggle(&mut b, &id);
    b.advance(60_000);
    let stopped = toggle(&mut b, &id);
    let timer = stopped.state.records[0].id.clone();
    let corrected = set_elapsed(&mut b, &id, 10.0);
    let correction = corrected
        .state
        .records
        .iter()
        .find(|r| r.source == "adjustment")
        .unwrap()
        .id
        .clone();
    assert!(b
        .command(
            Action::SaveRecord {
                id: Some(correction.clone()),
                draft: ManualRecordDraft {
                    task_id: id.clone(),
                    started_at: "2026-11-26T12:00:00Z".into(),
                    duration_minutes: 1.0
                }
            },
            true
        )
        .is_err());
    let removed = b.command(Action::RemoveRecord { id: timer }, true).unwrap();
    assert_eq!(removed.state.tasks[0].elapsed_seconds, 0.0);
    assert_eq!(removed.today_seconds, -50.0);
    let repaired = set_elapsed(&mut b, &id, 5.0);
    assert_eq!(repaired.today_seconds, 5.0);
    b.command(Action::RemoveRecord { id: correction }, true)
        .unwrap();
    assert_eq!(b.snapshot(true).unwrap().today_seconds, 55.0);
}

// v3 导出导入保留带符号修正、原始片段与源文件；异常混用记录应被拒绝。
#[test]
fn elapsed_correction_export_import_and_validation() {
    let temp = Temp::new();
    let path = temp.file("elapsed-source.sqlite3");
    let mut source = Backend::open(&path).unwrap();
    source.set_test_time(utc("2026-11-26T12:00:00Z"));
    zone(&mut source, "UTC").unwrap();
    let id = add(&mut source, "导出修正", Cycle::Total);
    set_elapsed(&mut source, &id, 100.0);
    let corrected = set_elapsed(&mut source, &id, 30.0);
    let correction = corrected
        .state
        .records
        .iter()
        .find(|r| r.duration_seconds < 0.0)
        .unwrap()
        .id
        .clone();
    let export = temp.file("elapsed-export.sqlite3");
    source.export_to(&export).unwrap();
    let original = fs::read(&export).unwrap();
    let mut receiver = Backend::open(&temp.file("elapsed-receiver.sqlite3")).unwrap();
    assert_eq!(receiver.import_from(&export).unwrap().records, 2);
    receiver.set_test_time(utc("2026-11-26T12:00:00Z"));
    assert_eq!(
        receiver.snapshot(true).unwrap().state.tasks[0].elapsed_seconds,
        30.0
    );
    assert_eq!(fs::read(&export).unwrap(), original);
    source
        .conn
        .execute(
            "INSERT INTO completion_credits(record_id,amount_ms) VALUES(?1,1000)",
            [&correction],
        )
        .unwrap();
    assert!(validate(&source.conn).is_err());
}

// v2 原文件与只读备份均可使用；升级只增加修正表，不改变已有补时。
#[test]
fn version_two_import_and_migration_preserve_credits() {
    let temp = Temp::new();
    let path = temp.file("version-two.sqlite3");
    let mut b = Backend::open(&path).unwrap();
    b.set_test_time(utc("2026-11-26T12:00:00Z"));
    let id = add(&mut b, "v2 补时", Cycle::Total);
    finish(&mut b, &id);
    b.conn
        .execute_batch("DROP TABLE elapsed_adjustments; PRAGMA user_version=2;")
        .unwrap();
    drop(b);
    let original = fs::read(&path).unwrap();
    let mut receiver = Backend::open(&temp.file("v2-receiver.sqlite3")).unwrap();
    assert_eq!(receiver.import_from(&path).unwrap().records, 1);
    assert_eq!(fs::read(&path).unwrap(), original);
    let mut upgraded = Backend::open(&path).unwrap();
    upgraded.set_test_time(utc("2026-11-26T12:00:00Z"));
    let corrected = set_elapsed(&mut upgraded, &id, 120.0);
    assert!(corrected.state.tasks[0].completed);
    assert_eq!(corrected.state.tasks[0].elapsed_seconds, 120.0);
    assert!(corrected
        .state
        .records
        .iter()
        .any(|r| r.source == "completion" && r.duration_seconds == 3600.0));
    validate(&upgraded.conn).unwrap();
}

// 完成按整个周期补足，重复完成不重复入账，恢复后继续累计超时。
#[test]
fn finish_credits_only_the_period_shortfall_and_can_resume() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("finish.sqlite3")).unwrap();
    b.set_test_time(utc("2026-11-26T12:00:00Z"));
    zone(&mut b, "UTC").unwrap();
    let id = add(&mut b, "完成补时", Cycle::Daily);
    b.command(
        Action::SaveRecord {
            id: None,
            draft: ManualRecordDraft {
                task_id: id.clone(),
                started_at: "2026-11-26T10:00:00Z".into(),
                duration_minutes: 20.0,
            },
        },
        true,
    )
    .unwrap();
    let active_record = toggle(&mut b, &id).state.active_record_id.unwrap();
    b.advance(10 * 60_000 + 375);
    let s = finish(&mut b, &id);
    assert!(!s.state.is_running);
    assert!(s.state.tasks[0].completed);
    assert_eq!(s.state.tasks[0].elapsed_seconds, 3600.0);
    assert_eq!(s.today_seconds, 3600.0);
    let credit = s
        .state
        .records
        .iter()
        .find(|r| r.source == "completion")
        .unwrap();
    assert_eq!(credit.duration_seconds, 1799.625);
    assert_eq!(credit.started_at, "2026-11-26T12:10:00.375Z");
    assert_eq!(s.state.records.len(), 3);
    assert!(!b.take_alarm());
    let repeated = finish(&mut b, &id);
    assert_eq!(repeated.state.records.len(), 3);
    assert_eq!(repeated.today_seconds, 3600.0);
    b.command(Action::Complete { id: id.clone() }, true)
        .unwrap();
    assert_eq!(b.snapshot(true).unwrap().today_seconds, 3600.0);
    let resumed = toggle(&mut b, &id);
    assert_eq!(
        resumed.state.active_record_id.as_deref(),
        Some(active_record.as_str())
    );
    b.advance(5 * 60_000);
    let overtime = finish(&mut b, &id);
    assert_eq!(overtime.state.tasks[0].elapsed_seconds, 3900.0);
    assert_eq!(overtime.state.records.len(), 3);
    assert!(!b.take_alarm());
}

// 已超时的任务仅暂停并标记完成，不扣除时间，也不生成零额记录。
#[test]
fn finish_preserves_overtime_and_does_not_pause_another_task() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("overtime.sqlite3")).unwrap();
    b.set_test_time(utc("2026-11-26T12:00:00Z"));
    zone(&mut b, "UTC").unwrap();
    let id = add(&mut b, "超时", Cycle::Total);
    let other = add(&mut b, "继续运行", Cycle::Total);
    b.command(
        Action::SaveRecord {
            id: None,
            draft: ManualRecordDraft {
                task_id: id.clone(),
                started_at: "2026-11-26T10:00:00Z".into(),
                duration_minutes: 75.0,
            },
        },
        true,
    )
    .unwrap();
    toggle(&mut b, &other);
    b.advance(5_000);
    let s = finish(&mut b, &id);
    assert_eq!(s.state.tasks[0].elapsed_seconds, 4500.0);
    assert!(s.state.tasks[0].completed);
    assert!(s.state.is_running);
    assert_eq!(s.state.active_task_id.as_deref(), Some(other.as_str()));
    assert!(s.state.records.iter().all(|r| r.source != "completion"));
}

// 补时全部归点击日；午夜换日与切换时区不会把额度展开成虚构区间。
#[test]
fn completion_credit_uses_the_selected_zone_click_day() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("credit-day.sqlite3")).unwrap();
    b.set_test_time(utc("2026-11-26T15:55:00Z"));
    zone(&mut b, "Asia/Shanghai").unwrap();
    let id = add(&mut b, "深夜", Cycle::Daily);
    let s = finish(&mut b, &id);
    assert_eq!(s.today_seconds, 3600.0);
    assert_eq!(s.state.records[0].allocations.len(), 1);
    assert_eq!(s.state.records[0].allocations[0].date, "2026-11-26");
    assert_eq!(s.state.records[0].allocations[0].duration_seconds, 3600.0);
    b.advance(10 * 60_000);
    let next_day = b.snapshot(true).unwrap();
    assert_eq!(next_day.today_seconds, 0.0);
    assert_eq!(next_day.state.tasks[0].elapsed_seconds, 0.0);
    assert!(!next_day.state.tasks[0].completed);
    let utc_day = zone(&mut b, "UTC").unwrap();
    assert_eq!(utc_day.today_seconds, 3600.0);
    assert_eq!(utc_day.state.tasks[0].elapsed_seconds, 3600.0);
    assert_eq!(utc_day.state.records[0].allocations.len(), 1);
}

// 补时编辑仍保留点额度，删除同步移除任务与每日累计中的额度。
#[test]
fn completion_credit_edit_and_delete_keep_point_allocation() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("credit-edit.sqlite3")).unwrap();
    b.set_test_time(utc("2026-11-26T23:59:00Z"));
    zone(&mut b, "UTC").unwrap();
    let id = add(&mut b, "补时调整", Cycle::Daily);
    let record = finish(&mut b, &id).state.records[0].id.clone();
    let s = b
        .command(
            Action::SaveRecord {
                id: Some(record.clone()),
                draft: ManualRecordDraft {
                    task_id: id,
                    started_at: "2026-11-26T23:59:00Z".into(),
                    duration_minutes: 120.0,
                },
            },
            true,
        )
        .unwrap();
    assert_eq!(s.state.records[0].source, "completion");
    assert_eq!(s.today_seconds, 7200.0);
    assert_eq!(s.state.records[0].allocations.len(), 1);
    assert_eq!(s.state.records[0].allocations[0].duration_seconds, 7200.0);
    b.advance(2 * 60_000);
    assert_eq!(b.snapshot(true).unwrap().today_seconds, 0.0);
    let s = b
        .command(Action::RemoveRecord { id: record }, true)
        .unwrap();
    assert!(s.state.records.is_empty());
    assert_eq!(s.state.tasks[0].elapsed_seconds, 0.0);
    validate(&b.conn).unwrap();
}

// 新格式备份完整携带补时来源和额度，导入保持源文件不变。
#[test]
fn completion_credit_export_import_preserves_amount_and_source() {
    let temp = Temp::new();
    let mut source = Backend::open(&temp.file("credit-source.sqlite3")).unwrap();
    source.set_test_time(utc("2026-11-26T23:59:00Z"));
    zone(&mut source, "UTC").unwrap();
    let id = add(&mut source, "导出", Cycle::Total);
    finish(&mut source, &id);
    let export = temp.file("credit-export.sqlite3");
    source.export_to(&export).unwrap();
    let bytes = fs::read(&export).unwrap();
    let mut receiver = Backend::open(&temp.file("credit-receiver.sqlite3")).unwrap();
    receiver.set_test_time(utc("2026-11-26T23:59:00Z"));
    zone(&mut receiver, "UTC").unwrap();
    let report = receiver.import_from(&export).unwrap();
    assert_eq!((report.tasks, report.records), (1, 1));
    let s = receiver.snapshot(true).unwrap();
    assert_eq!(s.today_seconds, 3600.0);
    assert_eq!(s.state.records[0].source, "completion");
    assert_eq!(s.state.records[0].allocations[0].duration_seconds, 3600.0);
    assert_eq!(receiver.import_from(&export).unwrap().records, 0);
    assert_eq!(fs::read(&export).unwrap(), bytes);
}

// v1 备份可只读导入；原数据库打开时原子升级并保留旧计时与偏好。
#[test]
fn version_one_import_is_read_only_and_open_migrates_existing_data() {
    let temp = Temp::new();
    let path = temp.file("version-one.sqlite3");
    let mut b = Backend::open(&path).unwrap();
    b.set_test_time(utc("2026-11-26T12:00:00Z"));
    zone(&mut b, "UTC").unwrap();
    let id = add(&mut b, "旧数据", Cycle::Total);
    toggle(&mut b, &id);
    b.advance(10_000);
    b.shutdown().unwrap();
    b.conn
        .execute_batch(
            "DROP TABLE elapsed_adjustments; DROP TABLE completion_credits; PRAGMA user_version=1;",
        )
        .unwrap();
    drop(b);
    let bytes = fs::read(&path).unwrap();
    let mut receiver = Backend::open(&temp.file("legacy-receiver.sqlite3")).unwrap();
    assert_eq!(receiver.import_from(&path).unwrap().records, 1);
    assert_eq!(
        receiver.snapshot(true).unwrap().state.records[0].duration_seconds,
        10.0
    );
    assert_eq!(fs::read(&path).unwrap(), bytes);
    let mut upgraded = Backend::open(&path).unwrap();
    upgraded.set_test_time(utc("2026-11-26T12:00:10Z"));
    assert_eq!(upgraded.preferences.time_zone, "UTC");
    assert_eq!(
        finish(&mut upgraded, &id).state.tasks[0].elapsed_seconds,
        3600.0
    );
    assert_eq!(
        upgraded
            .conn
            .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        3
    );
    validate(&upgraded.conn).unwrap();
}

// 写入失败时撤回补时、完成标记和本次计时刷盘，运行态保留供重试。
#[test]
fn finish_database_failure_rolls_back_the_whole_action() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("credit-rollback.sqlite3")).unwrap();
    b.set_test_time(utc("2026-11-26T12:00:00Z"));
    zone(&mut b, "UTC").unwrap();
    let id = add(&mut b, "重试", Cycle::Total);
    toggle(&mut b, &id);
    b.advance(10_000);
    b.conn.execute_batch("CREATE TEMP TRIGGER fail_credit BEFORE INSERT ON completion_credits BEGIN SELECT RAISE(ABORT,'injected credit failure'); END;").unwrap();
    assert!(b.command(Action::Finish { id: id.clone() }, true).is_err());
    let s = b.snapshot(true).unwrap();
    assert!(s.state.is_running);
    assert!(!s.state.tasks[0].completed);
    assert_eq!(s.state.tasks[0].elapsed_seconds, 10.0);
    assert!(s.state.records.iter().all(|r| r.source != "completion"));
    b.conn.execute_batch("DROP TRIGGER fail_credit;").unwrap();
    assert_eq!(finish(&mut b, &id).state.tasks[0].elapsed_seconds, 3600.0);
}

// 损坏备份不能给同一记录叠加虚构区间和瞬时额度。
#[test]
fn import_rejects_credit_records_with_segments() {
    let temp = Temp::new();
    let path = temp.file("invalid-credit.sqlite3");
    let mut source = Backend::open(&path).unwrap();
    source.set_test_time(utc("2026-11-26T12:00:00Z"));
    let id = add(&mut source, "损坏记录", Cycle::Total);
    let record = finish(&mut source, &id).state.records[0].id.clone();
    source
        .conn
        .execute(
            "INSERT INTO segments(record_id,start_ms,end_ms) VALUES(?1,?2,?3)",
            params![
                record,
                utc("2026-11-26T12:00:00Z"),
                utc("2026-11-26T12:01:00Z")
            ],
        )
        .unwrap();
    drop(source);
    let mut receiver = Backend::open(&temp.file("invalid-credit-receiver.sqlite3")).unwrap();
    assert!(receiver.import_from(&path).is_err());
    assert!(receiver.snapshot(true).unwrap().state.tasks.is_empty());
}

#[test]
fn midnight_allocation_uses_actual_segments_and_completion_resets() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("data.sqlite3")).unwrap();
    b.set_test_time(local("2026-11-26T23:50"));
    let id = add(&mut b, "A", Cycle::Daily);
    b.command(Action::Complete { id: id.clone() }, false)
        .unwrap();
    toggle(&mut b, &id);
    b.advance(5 * 60_000);
    toggle(&mut b, &id);
    b.advance(10 * 60_000);
    toggle(&mut b, &id);
    b.advance(15 * 60_000);
    let s = toggle(&mut b, &id);
    assert_eq!(s.state.records[0].duration_seconds, 20.0 * 60.0);
    assert_eq!(s.today_seconds, 15.0 * 60.0);
    assert_eq!(s.state.tasks[0].elapsed_seconds, 15.0 * 60.0);
    assert!(!s.state.tasks[0].completed);
    let days = &s.state.records[0].allocations;
    assert_eq!(days.len(), 2);
    assert_eq!(days[0].date, "2026-11-26");
    assert_eq!(days[0].duration_seconds, 300.0);
    assert_eq!(days[1].date, "2026-11-27");
    assert_eq!(days[1].duration_seconds, 900.0);
}

#[test]
fn custom_period_progress_and_manual_record_replacement() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("data.sqlite3")).unwrap();
    b.set_test_time(local("2026-11-26T12:00"));
    let mut d = draft("A", Cycle::Custom);
    d.valid_from = "2026-11-26T12:00".into();
    let id = b
        .command(Action::SaveTask { draft: d, id: None }, true)
        .unwrap()
        .state
        .tasks[0]
        .id
        .clone();
    toggle(&mut b, &id);
    b.advance(100 * 60_000);
    let s = toggle(&mut b, &id);
    assert_eq!(s.state.tasks[0].elapsed_seconds, 10.0 * 60.0);
    let record = s.state.active_record_id.unwrap();
    let s = b
        .command(
            Action::SaveRecord {
                id: Some(record.clone()),
                draft: ManualRecordDraft {
                    task_id: id,
                    started_at: "2026-11-26T13:25".into(),
                    duration_minutes: 20.0,
                },
            },
            true,
        )
        .unwrap();
    assert_eq!(s.state.records[0].id, record);
    assert_eq!(s.state.records[0].duration_seconds, 1200.0);
    assert_eq!(s.state.tasks[0].elapsed_seconds, 900.0);
}

#[test]
fn export_import_deduplicates_and_corruption_is_atomic() {
    let temp = Temp::new();
    let mut source = Backend::open(&temp.file("source.sqlite3")).unwrap();
    source.set_test_time(local("2026-11-26T12:00"));
    let id = add(&mut source, "A", Cycle::Total);
    toggle(&mut source, &id);
    source.advance(30_000);
    let export = temp.file("export.sqlite3");
    source.export_to(&export).unwrap();
    assert!(source.snapshot(false).unwrap().state.is_running);
    let mut local = Backend::open(&temp.file("local.sqlite3")).unwrap();
    let report = local.import_from(&export).unwrap();
    assert_eq!((report.tasks, report.records), (1, 1));
    let report = local.import_from(&export).unwrap();
    assert_eq!((report.tasks, report.records, report.skipped), (0, 0, 2));
    assert!(!local.snapshot(true).unwrap().state.is_running);
    assert_eq!(
        local.snapshot(true).unwrap().state.records[0].duration_seconds,
        30.0
    );
    let bad = temp.file("bad.sqlite3");
    fs::write(&bad, b"not sqlite").unwrap();
    assert!(local.import_from(&bad).is_err());
    assert_eq!(local.snapshot(true).unwrap().state.records.len(), 1);
    assert!(Backend::open(&bad).is_err());
    assert_eq!(fs::read(&bad).unwrap(), b"not sqlite");
}

#[test]
fn running_records_cannot_be_edited_or_deleted_and_deleting_paused_record_clears_resume() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("data.sqlite3")).unwrap();
    b.set_test_time(local("2026-11-26T12:00"));
    let id = add(&mut b, "A", Cycle::Total);
    let record = toggle(&mut b, &id).state.active_record_id.unwrap();
    assert!(b
        .command(Action::RemoveRecord { id: record.clone() }, true)
        .is_err());
    toggle(&mut b, &id);
    b.command(Action::RemoveRecord { id: record.clone() }, false)
        .unwrap();
    assert_ne!(toggle(&mut b, &id).state.active_record_id.unwrap(), record);
}

#[test]
fn schedule_change_requires_pause_and_starts_a_fresh_plan() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("data.sqlite3")).unwrap();
    b.set_test_time(local("2026-11-26T12:00"));
    let id = add(&mut b, "A", Cycle::Daily);
    toggle(&mut b, &id);
    b.advance(60_000);
    let changed = draft("A", Cycle::Total);
    assert!(b
        .command(
            Action::SaveTask {
                draft: changed.clone(),
                id: Some(id.clone())
            },
            true
        )
        .is_err());
    toggle(&mut b, &id);
    let s = b
        .command(
            Action::SaveTask {
                draft: changed,
                id: Some(id),
            },
            true,
        )
        .unwrap();
    assert_eq!(s.state.tasks[0].elapsed_seconds, 0.0);
    assert_eq!(s.state.records[0].duration_seconds, 60.0);
}

#[test]
fn expiry_pauses_at_the_boundary_and_checkpoint_does_not_flush_every_second() {
    let temp = Temp::new();
    let path = temp.file("data.sqlite3");
    let mut b = Backend::open(&path).unwrap();
    b.set_test_time(local("2026-11-26T12:00"));
    let mut d = draft("A", Cycle::Daily);
    d.valid_until = "2026-11-26T12:01".into();
    let id = b
        .command(Action::SaveTask { draft: d, id: None }, false)
        .unwrap()
        .state
        .tasks[0]
        .id
        .clone();
    toggle(&mut b, &id);
    b.advance(1_000);
    assert!(!b.checkpoint().unwrap());
    b.advance(1_000);
    assert!(b.checkpoint().unwrap());
    b.advance(120_000);
    assert!(b.checkpoint().unwrap());
    let s = b.snapshot(true).unwrap();
    assert!(!s.state.is_running);
    assert_eq!(s.state.records[0].duration_seconds, 60.0);
    assert_eq!(s.state.tasks[0].availability, "expired");
}

#[test]
fn alarm_is_once_per_period_and_survives_resume_and_reopen() {
    let temp = Temp::new();
    let path = temp.file("data.sqlite3");
    let mut b = Backend::open(&path).unwrap();
    b.set_test_time(local("2026-11-26T12:00"));
    let mut d = draft("A", Cycle::Daily);
    d.target_minutes = 1.0;
    let id = b
        .command(Action::SaveTask { draft: d, id: None }, false)
        .unwrap()
        .state
        .tasks[0]
        .id
        .clone();
    toggle(&mut b, &id);
    b.advance(60_000);
    b.checkpoint().unwrap();
    assert!(b.take_alarm());
    assert!(!b.take_alarm());
    toggle(&mut b, &id);
    toggle(&mut b, &id);
    b.advance(60_000);
    b.shutdown().unwrap();
    assert!(!b.take_alarm());
    drop(b);
    let mut b = Backend::open(&path).unwrap();
    b.set_test_time(local("2026-11-26T13:00"));
    toggle(&mut b, &id);
    b.advance(60_000);
    b.checkpoint().unwrap();
    assert!(!b.take_alarm());
    b.advance(24 * 60 * 60_000);
    b.checkpoint().unwrap();
    assert!(b.take_alarm());
}

#[test]
fn manual_changes_and_muted_crossings_do_not_raise_an_alarm() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("data.sqlite3")).unwrap();
    b.set_test_time(local("2026-11-26T12:00"));
    let mut d = draft("A", Cycle::Daily);
    d.target_minutes = 1.0;
    let id = b
        .command(
            Action::SaveTask {
                draft: d.clone(),
                id: None,
            },
            false,
        )
        .unwrap()
        .state
        .tasks[0]
        .id
        .clone();
    b.command(
        Action::SaveRecord {
            draft: ManualRecordDraft {
                task_id: id.clone(),
                started_at: "2026-11-26T11:00".into(),
                duration_minutes: 2.0,
            },
            id: None,
        },
        true,
    )
    .unwrap();
    assert!(!b.take_alarm());
    d.target_minutes = 3.0;
    b.command(
        Action::SaveTask {
            draft: d,
            id: Some(id.clone()),
        },
        true,
    )
    .unwrap();
    toggle(&mut b, &id);
    b.advance(60_000);
    b.checkpoint().unwrap();
    assert!(!b.take_alarm());
    b.advance(24 * 60 * 60_000);
    b.command(
        Action::Preferences {
            patch: PreferencePatch {
                sound_enabled: Some(false),
                pinned: None,
                time_zone: None,
            },
        },
        false,
    )
    .unwrap();
    b.take_alarm();
    b.advance(24 * 60 * 60_000);
    b.checkpoint().unwrap();
    assert!(!b.take_alarm());
    b.command(
        Action::Preferences {
            patch: PreferencePatch {
                sound_enabled: Some(true),
                pinned: None,
                time_zone: None,
            },
        },
        false,
    )
    .unwrap();
    b.advance(60_000);
    b.checkpoint().unwrap();
    assert!(!b.take_alarm());
}

#[test]
fn invalid_fractional_and_unsafe_targets_leave_the_database_unchanged() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("data.sqlite3")).unwrap();
    b.set_test_time(local("2026-11-26T12:00"));
    let id = add(&mut b, "Keep", Cycle::Daily);
    for minutes in [1.5, 1e300] {
        let mut invalid = draft("Changed", Cycle::Daily);
        invalid.target_minutes = minutes;
        assert!(b
            .command(
                Action::SaveTask {
                    draft: invalid,
                    id: Some(id.clone())
                },
                true
            )
            .is_err());
        let s = b.snapshot(true).unwrap();
        assert_eq!(s.state.tasks.len(), 1);
        assert_eq!(s.state.tasks[0].title, "Keep");
        assert_eq!(s.state.tasks[0].target_minutes, 60.0);
    }
}

#[test]
fn changing_target_preserves_ended_period_targets_and_actuals() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("data.sqlite3")).unwrap();
    b.set_test_time(local("2026-11-26T12:00"));
    let id = add(&mut b, "A", Cycle::Daily);
    toggle(&mut b, &id);
    b.advance(40 * 60_000);
    toggle(&mut b, &id);
    let mut d = draft("A", Cycle::Daily);
    d.target_minutes = 90.0;
    let s = b
        .command(
            Action::SaveTask {
                draft: d.clone(),
                id: Some(id.clone()),
            },
            true,
        )
        .unwrap();
    assert_eq!(s.state.tasks[0].elapsed_seconds, 2400.0);
    assert_eq!(s.state.tasks[0].target_minutes, 90.0);
    b.advance(24 * 60 * 60_000);
    d.target_minutes = 120.0;
    b.command(
        Action::SaveTask {
            draft: d,
            id: Some(id.clone()),
        },
        true,
    )
    .unwrap();
    let current = task_row(&b.conn, &id).unwrap().schedule;
    assert_eq!(
        target_at(&b.conn, &current, local("2026-11-26T00:00")).unwrap(),
        90.0
    );
    assert_eq!(
        target_at(&b.conn, &current, local("2026-11-27T00:00")).unwrap(),
        120.0
    );
    assert_eq!(
        b.snapshot(true).unwrap().state.records[0].duration_seconds,
        2400.0
    );
}

#[test]
fn importer_keeps_local_task_and_session_while_appending_new_record_ids() {
    let temp = Temp::new();
    let export = temp.file("copy.sqlite3");
    let mut source = Backend::open(&temp.file("source.sqlite3")).unwrap();
    source.set_test_time(local("2026-11-26T12:00"));
    let id = add(&mut source, "Remote", Cycle::Total);
    source.export_to(&export).unwrap();
    let mut dest = Backend::open(&temp.file("dest.sqlite3")).unwrap();
    dest.set_test_time(local("2026-11-26T12:00"));
    dest.import_from(&export).unwrap();
    dest.command(
        Action::SaveTask {
            id: Some(id.clone()),
            draft: draft("Local", Cycle::Total),
        },
        false,
    )
    .unwrap();
    let active = toggle(&mut dest, &id).state.active_record_id;
    dest.advance(10_000);
    source
        .command(
            Action::SaveRecord {
                id: None,
                draft: ManualRecordDraft {
                    task_id: id.clone(),
                    started_at: "2026-11-25T12:00".into(),
                    duration_minutes: 12.5,
                },
            },
            true,
        )
        .unwrap();
    source.export_to(&export).unwrap();
    let report = dest.import_from(&export).unwrap();
    assert_eq!((report.tasks, report.records, report.skipped), (0, 1, 1));
    let s = dest.snapshot(true).unwrap();
    assert_eq!(s.state.tasks[0].title, "Local");
    assert_eq!(s.state.active_record_id, active);
    assert!(s.state.is_running);
    assert_eq!(s.state.records.len(), 2);
}

#[test]
fn import_failure_rolls_back_prior_inserts_and_timer_flush() {
    let temp = Temp::new();
    let source_path = temp.file("source.sqlite3");
    let mut source = Backend::open(&source_path).unwrap();
    source.set_test_time(local("2026-11-26T12:00"));
    add(&mut source, "First", Cycle::Total);
    add(&mut source, "Second", Cycle::Total);
    source.shutdown().unwrap();
    drop(source);
    let mut dest = Backend::open(&temp.file("dest.sqlite3")).unwrap();
    dest.set_test_time(local("2026-11-26T12:00"));
    let id = add(&mut dest, "Existing", Cycle::Total);
    toggle(&mut dest, &id);
    dest.advance(20_000);
    dest.conn.execute_batch("CREATE TEMP TRIGGER fail_import BEFORE INSERT ON tasks WHEN json_extract(NEW.draft,'$.title')='Second' BEGIN SELECT RAISE(ABORT,'injected write failure'); END;").unwrap();
    assert!(dest.import_from(&source_path).is_err());
    assert_eq!(task_rows(&dest.conn).unwrap().len(), 1);
    assert_eq!(
        overlap_sum(
            &dest.conn,
            None,
            local("2026-11-26T00:00"),
            local("2026-11-27T00:00")
        )
        .unwrap(),
        0
    );
    assert!(dest.session.running.is_some());
    dest.conn.execute_batch("DROP TRIGGER fail_import").unwrap();
    assert_eq!(
        dest.snapshot(true).unwrap().state.records[0].duration_seconds,
        20.0
    );
}

#[test]
fn paused_total_task_still_notifies_at_midnight_and_unknown_versions_are_preserved() {
    let temp = Temp::new();
    let path = temp.file("version.sqlite3");
    let mut b = Backend::open(&path).unwrap();
    b.set_test_time(local("2026-11-26T23:59"));
    add(&mut b, "A", Cycle::Total);
    b.advance(60_000);
    assert!(b.checkpoint().unwrap());
    b.shutdown().unwrap();
    drop(b);
    {
        let conn = Connection::open(&path).unwrap();
        conn.pragma_update(None, "user_version", 999).unwrap();
    }
    let bytes = fs::read(&path).unwrap();
    assert!(Backend::open(&path).is_err());
    assert_eq!(fs::read(&path).unwrap(), bytes);
}

#[test]
fn manual_actuals_outside_validity_do_not_create_plan_progress() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("data.sqlite3")).unwrap();
    b.set_test_time(local("2026-11-26T12:00"));
    let mut d = draft("A", Cycle::Total);
    d.valid_from = "2026-11-26T12:00".into();
    d.valid_until = "2026-11-26T13:00".into();
    let id = b
        .command(Action::SaveTask { draft: d, id: None }, true)
        .unwrap()
        .state
        .tasks[0]
        .id
        .clone();
    for started_at in ["2026-11-26T11:00", "2026-11-26T14:00"] {
        b.command(
            Action::SaveRecord {
                id: None,
                draft: ManualRecordDraft {
                    task_id: id.clone(),
                    started_at: started_at.into(),
                    duration_minutes: 30.0,
                },
            },
            true,
        )
        .unwrap();
    }
    let s = b.snapshot(true).unwrap();
    assert_eq!(s.today_seconds, 3600.0);
    assert_eq!(s.state.tasks[0].elapsed_seconds, 0.0);
    assert_eq!(s.state.records.len(), 2);
}

#[test]
fn command_snapshot_read_failure_rolls_back_the_write_and_session() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("data.sqlite3")).unwrap();
    b.set_test_time(local("2026-11-26T12:00"));
    let id = add(&mut b, "Existing", Cycle::Total);
    b.conn.execute("INSERT INTO records(id,task_id,started_ms,source) VALUES('unreadable-history',?1,?2,'manual')", params![id, i64::MAX]).unwrap();
    assert!(b
        .command(
            Action::SaveTask {
                draft: draft("Must roll back", Cycle::Total),
                id: None
            },
            true
        )
        .is_err());
    let rows = task_rows(&b.conn).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].draft.title, "Existing");
    assert_eq!(b.session.saved.selected, id);
}

#[test]
fn failed_shutdown_freezes_time_until_the_pause_can_be_saved() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("data.sqlite3")).unwrap();
    b.set_test_time(local("2026-11-26T12:00"));
    let id = add(&mut b, "A", Cycle::Total);
    let record = toggle(&mut b, &id).state.active_record_id;
    b.advance(20_000);
    b.conn.execute_batch("CREATE TEMP TRIGGER fail_pause BEFORE UPDATE ON segments BEGIN SELECT RAISE(ABORT,'injected full disk'); END;").unwrap();
    assert!(b.shutdown().is_err());
    b.advance(60 * 60_000);
    let s = b.snapshot(true).unwrap();
    assert!(!s.state.is_running);
    assert_eq!(s.state.records[0].duration_seconds, 20.0);
    assert!(b.checkpoint().is_err());
    assert!(b.shutdown().is_err());
    b.conn.execute_batch("DROP TRIGGER fail_pause").unwrap();
    assert!(b.checkpoint().unwrap());
    let s = b.snapshot(true).unwrap();
    assert!(!s.state.is_running);
    assert_eq!(s.state.records[0].duration_seconds, 20.0);
    assert_eq!(s.state.active_record_id, record);
    toggle(&mut b, &id);
    b.advance(10_000);
    let s = toggle(&mut b, &id);
    assert_eq!(s.state.records[0].duration_seconds, 30.0);
}

#[test]
fn advancing_a_future_validity_makes_daily_weekly_and_total_progress_available() {
    for cycle in [Cycle::Daily, Cycle::Weekly, Cycle::Total] {
        let temp = Temp::new();
        let mut b = Backend::open(&temp.file("data.sqlite3")).unwrap();
        b.set_test_time(local("2026-11-26T12:00"));
        let mut d = draft("Future", cycle);
        d.valid_from = "2026-12-01T00:00".into();
        let id = b
            .command(
                Action::SaveTask {
                    draft: d.clone(),
                    id: None,
                },
                false,
            )
            .unwrap()
            .state
            .tasks[0]
            .id
            .clone();
        b.command(
            Action::SaveRecord {
                draft: ManualRecordDraft {
                    task_id: id.clone(),
                    started_at: "2026-11-26T11:00".into(),
                    duration_minutes: 10.0,
                },
                id: None,
            },
            false,
        )
        .unwrap();
        d.valid_from = "2026-11-26T00:00".into();
        let s = b
            .command(
                Action::SaveTask {
                    draft: d,
                    id: Some(id),
                },
                true,
            )
            .unwrap();
        assert_eq!(s.state.tasks[0].elapsed_seconds, 600.0);
        assert_eq!(s.state.tasks[0].availability, "active");
    }
}

#[test]
fn explicit_power_cutoff_excludes_time_after_the_callback_even_after_a_late_flush() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("data.sqlite3")).unwrap();
    b.set_test_time(local("2026-11-26T12:00"));
    let id = add(&mut b, "A", Cycle::Total);
    toggle(&mut b, &id);
    b.advance(20_000);
    let cutoff = b.clock.now();
    b.advance(60 * 60_000);
    b.checkpoint().unwrap();
    let revision = b.revision();
    b.freeze_at(cutoff.utc, cutoff.mono);
    assert!(b.revision() > revision);
    let s = b.snapshot(true).unwrap();
    assert!(!s.state.is_running);
    assert_eq!(s.state.records[0].duration_seconds, 20.0);
    assert_eq!(s.today_seconds, 20.0);
    assert_eq!(s.state.records[0].allocations[0].duration_seconds, 20.0);
    b.shutdown().unwrap();
    assert_eq!(
        b.snapshot(true).unwrap().state.records[0].duration_seconds,
        20.0
    );
}

#[test]
fn unannounced_resume_pauses_at_last_saved_checkpoint() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("data.sqlite3")).unwrap();
    b.set_test_time(local("2026-11-26T12:00"));
    let id = add(&mut b, "A", Cycle::Total);
    toggle(&mut b, &id);
    b.advance(20_000);
    b.checkpoint().unwrap();
    b.advance(1_000);
    b.advance(60 * 60_000);
    b.pause_after_unannounced_resume();
    let s = b.snapshot(true).unwrap();
    assert!(!s.state.is_running);
    assert_eq!(s.state.records[0].duration_seconds, 20.0);
    b.shutdown().unwrap();
    assert_eq!(
        b.snapshot(true).unwrap().state.records[0].duration_seconds,
        20.0
    );
}

fn utc(s: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(s)
        .unwrap()
        .timestamp_millis()
}

fn zone(b: &mut Backend, name: &str) -> Result<Snapshot, String> {
    b.command(
        Action::Preferences {
            patch: PreferencePatch {
                time_zone: Some(name.into()),
                ..PreferencePatch::default()
            },
        },
        true,
    )
}

#[test]
fn time_zone_preferences_default_for_old_files_and_persist_in_current_format() {
    let temp = Temp::new();
    let path = temp.file("time-zone.sqlite3");
    let mut b = Backend::open(&path).unwrap();
    assert_eq!(b.snapshot(false).unwrap().preferences.time_zone, "system");
    b.conn.execute(r#"UPDATE meta SET value='{"soundEnabled":false,"pinned":true}' WHERE key='preferences'"#, []).unwrap();
    drop(b);
    let mut b = Backend::open(&path).unwrap();
    assert_eq!(b.snapshot(false).unwrap().preferences.time_zone, "system");
    assert!(!b.snapshot(false).unwrap().preferences.sound_enabled);
    zone(&mut b, "Asia/Shanghai").unwrap();
    drop(b);
    let mut b = Backend::open(&path).unwrap();
    assert_eq!(
        b.snapshot(false).unwrap().preferences.time_zone,
        "Asia/Shanghai"
    );
    assert_eq!(
        b.conn
            .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        3
    );
}

#[test]
fn invalid_time_zone_rolls_back_preferences_and_pending_timer_flush() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("invalid-zone.sqlite3")).unwrap();
    b.set_test_time(utc("2026-11-26T12:00:00Z"));
    zone(&mut b, "UTC").unwrap();
    let id = add(&mut b, "Keep", Cycle::Daily);
    toggle(&mut b, &id);
    b.advance(20_000);
    assert!(zone(&mut b, "Mars/Olympus").is_err());
    assert!(zone(&mut b, "").is_err());
    assert_eq!(b.preferences.time_zone, "UTC");
    assert_eq!(
        overlap_sum(
            &b.conn,
            None,
            utc("2026-11-26T00:00:00Z"),
            utc("2026-11-27T00:00:00Z")
        )
        .unwrap(),
        0
    );
    assert_eq!(
        b.snapshot(true).unwrap().state.records[0].duration_seconds,
        20.0
    );
}

#[test]
fn selected_zone_controls_manual_input_and_history_midnight_without_changing_instants() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("zone-history.sqlite3")).unwrap();
    b.set_test_time(utc("2026-11-27T01:00:00Z"));
    zone(&mut b, "Asia/Shanghai").unwrap();
    let id = add(&mut b, "A", Cycle::Daily);
    let s = b
        .command(
            Action::SaveRecord {
                id: None,
                draft: ManualRecordDraft {
                    task_id: id.clone(),
                    started_at: "2026-11-26T23:50".into(),
                    duration_minutes: 20.0,
                },
            },
            true,
        )
        .unwrap();
    let record_id = s.state.records[0].id.clone();
    assert_eq!(s.state.records[0].started_at, "2026-11-26T15:50:00.000Z");
    assert_eq!(s.today_seconds, 600.0);
    assert_eq!(
        s.state.records[0]
            .allocations
            .iter()
            .map(|a| (a.date.as_str(), a.duration_seconds))
            .collect::<Vec<_>>(),
        vec![("2026-11-26", 600.0), ("2026-11-27", 600.0)]
    );
    let from = task_row(&b.conn, &id).unwrap().from;
    let s = zone(&mut b, "UTC").unwrap();
    assert_eq!(task_row(&b.conn, &id).unwrap().from, from);
    assert_eq!(s.state.tasks[0].valid_from, "2025-12-31T16:00:00.000+00:00");
    assert_eq!(s.today_seconds, 0.0);
    assert_eq!(s.state.records[0].id, record_id);
    assert_eq!(s.state.records[0].duration_seconds, 1200.0);
    assert_eq!(s.state.records[0].allocations.len(), 1);
    assert_eq!(s.state.records[0].allocations[0].date, "2026-11-26");
    assert_eq!(s.state.records[0].allocations[0].duration_seconds, 1200.0);
}

#[test]
fn selected_zone_daily_and_monday_week_boundaries_and_dst_use_calendar_days() {
    let ny = AppTimeZone::parse("America/New_York").unwrap();
    for (instant, hours) in [("2026-03-08T16:00:00Z", 23), ("2026-11-01T16:00:00Z", 25)] {
        let (from, until) = day_bounds(utc(instant), &ny).unwrap();
        assert_eq!(until - from, hours * 60 * 60_000);
    }
    let weekly = Schedule {
        id: "s".into(),
        task: "t".into(),
        cycle: Cycle::Weekly,
        custom_ms: 90 * 60_000,
        from: utc("2026-01-01T00:00:00Z"),
        until: None,
    };
    let (from, until) = period(&weekly, utc("2026-11-02T02:00:00Z"), &ny).unwrap();
    assert_eq!(from, utc("2026-10-26T04:00:00Z"));
    assert_eq!(until, utc("2026-11-02T05:00:00Z"));
    let custom = Schedule {
        cycle: Cycle::Custom,
        ..weekly
    };
    let now = utc("2026-11-01T06:30:00Z");
    let a = period(&custom, now, &ny).unwrap();
    let b = period(&custom, now, &AppTimeZone::parse("Asia/Shanghai").unwrap()).unwrap();
    assert_eq!(a, b);
    assert_eq!(a.1 - a.0, 90 * 60_000);
}

#[test]
fn selected_zone_parsing_rejects_dst_gap_and_chooses_first_fold() {
    let ny = AppTimeZone::parse("America/New_York").unwrap();
    assert!(parse_timestamp("2026-03-08T02:30", false, &ny).is_err());
    assert_eq!(
        parse_timestamp("2026-11-01T01:30", false, &ny).unwrap(),
        utc("2026-11-01T05:30:00Z")
    );
    assert_eq!(
        parse_timestamp("2026-11-01T01:30:00-05:00", false, &ny).unwrap(),
        utc("2026-11-01T06:30:00Z")
    );
    assert_eq!(
        parse_timestamp("2026-03-08", true, &ny).unwrap(),
        utc("2026-03-09T04:00:00Z")
    );
}

#[test]
fn time_zone_switch_preserves_current_target_completion_alarm_and_running_session() {
    let temp = Temp::new();
    let path = temp.file("zone-switch.sqlite3");
    let mut b = Backend::open(&path).unwrap();
    b.set_test_time(utc("2026-11-26T12:00:00Z"));
    zone(&mut b, "UTC").unwrap();
    let mut d = draft("A", Cycle::Daily);
    d.target_minutes = 1.0;
    let id = b
        .command(
            Action::SaveTask {
                draft: d.clone(),
                id: None,
            },
            true,
        )
        .unwrap()
        .state
        .tasks[0]
        .id
        .clone();
    b.advance(24 * 60 * 60_000);
    d.target_minutes = 2.0;
    b.command(
        Action::SaveTask {
            draft: d,
            id: Some(id.clone()),
        },
        true,
    )
    .unwrap();
    b.command(Action::Complete { id: id.clone() }, true)
        .unwrap();
    let record = toggle(&mut b, &id).state.active_record_id;
    b.advance(2 * 60_000);
    b.checkpoint().unwrap();
    assert!(b.take_alarm());
    let schedule_id = task_row(&b.conn, &id).unwrap().schedule;
    let s = zone(&mut b, "Asia/Shanghai").unwrap();
    assert_eq!(s.state.tasks[0].target_minutes, 2.0);
    assert!(s.state.tasks[0].completed);
    assert!(s.state.is_running);
    assert_eq!(s.state.active_record_id, record);
    assert_eq!(task_row(&b.conn, &id).unwrap().schedule, schedule_id);
    assert_eq!(s.state.records[0].duration_seconds, 120.0);
    assert!(!b.take_alarm());
    b.advance(60_000);
    b.checkpoint().unwrap();
    assert!(!b.take_alarm());
    let mut changed = draft("A", Cycle::Daily);
    changed.valid_from = s.state.tasks[0].valid_from.clone();
    changed.target_minutes = 3.0;
    assert_eq!(
        b.command(
            Action::SaveTask {
                draft: changed,
                id: Some(id.clone())
            },
            true
        )
        .unwrap()
        .state
        .tasks[0]
            .target_minutes,
        3.0
    );
    assert!(zone(&mut b, "UTC").unwrap().state.tasks[0].completed);
    b.shutdown().unwrap();
    drop(b);
    let mut b = Backend::open(&path).unwrap();
    b.set_test_time(utc("2026-11-27T18:00:00Z"));
    let s = b.snapshot(true).unwrap();
    assert!(!s.state.is_running);
    assert_eq!(s.state.records[0].duration_seconds, 180.0);
    assert!(s.state.tasks[0].completed);
    assert_eq!(s.state.tasks[0].target_minutes, 3.0);
    assert!(!b.take_alarm());
}

#[test]
fn changing_zone_with_newly_reached_progress_does_not_raise_an_alarm() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("reached-zone.sqlite3")).unwrap();
    b.set_test_time(utc("2026-11-27T00:30:00Z"));
    zone(&mut b, "UTC").unwrap();
    let id = add(&mut b, "A", Cycle::Daily);
    b.command(
        Action::SaveRecord {
            id: None,
            draft: ManualRecordDraft {
                task_id: id.clone(),
                started_at: "2026-11-26T23:00:00Z".into(),
                duration_minutes: 70.0,
            },
        },
        true,
    )
    .unwrap();
    assert_eq!(
        b.snapshot(true).unwrap().state.tasks[0].elapsed_seconds,
        600.0
    );
    let s = zone(&mut b, "America/New_York").unwrap();
    assert_eq!(s.state.tasks[0].elapsed_seconds, 4200.0);
    assert!(!b.take_alarm());
    toggle(&mut b, &id);
    b.advance(60_000);
    b.checkpoint().unwrap();
    assert!(!b.take_alarm());
}

#[test]
fn validity_round_trip_keeps_fold_occurrence_and_milliseconds_after_zone_change() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("precise-validity.sqlite3")).unwrap();
    b.set_test_time(utc("2026-11-01T16:00:00Z"));
    zone(&mut b, "UTC").unwrap();
    let mut d = draft("Before", Cycle::Daily);
    d.valid_from = "2026-11-01T01:15:22.789-05:00".into();
    d.valid_until = "2026-11-02T01:15:22.456-05:00".into();
    let s = b
        .command(
            Action::SaveTask {
                draft: d.clone(),
                id: None,
            },
            true,
        )
        .unwrap();
    let id = s.state.tasks[0].id.clone();
    let row = task_row(&b.conn, &id).unwrap();
    let original = (row.from, row.until, row.schedule);
    zone(&mut b, "Asia/Shanghai").unwrap();
    let s = zone(&mut b, "America/New_York").unwrap();
    assert_eq!(s.state.tasks[0].valid_from, "2026-11-01T01:15:22.789-05:00");
    d.title = "After".into();
    d.valid_from = s.state.tasks[0].valid_from.clone();
    d.valid_until = s.state.tasks[0].valid_until.clone();
    b.command(
        Action::SaveTask {
            draft: d,
            id: Some(id.clone()),
        },
        true,
    )
    .unwrap();
    let row = task_row(&b.conn, &id).unwrap();
    assert_eq!((row.from, row.until, row.schedule), original);
}

#[test]
fn failed_zone_preference_write_rolls_back_transferred_completion_and_actuals() {
    let temp = Temp::new();
    let mut b = Backend::open(&temp.file("atomic-zone.sqlite3")).unwrap();
    b.set_test_time(utc("2026-11-26T12:00:00Z"));
    zone(&mut b, "UTC").unwrap();
    let id = add(&mut b, "A", Cycle::Daily);
    b.command(Action::Complete { id: id.clone() }, false)
        .unwrap();
    let record = toggle(&mut b, &id).state.active_record_id;
    b.advance(20_000);
    b.conn.execute_batch("CREATE TEMP TRIGGER fail_zone BEFORE UPDATE ON meta WHEN NEW.key='preferences' BEGIN SELECT RAISE(ABORT,'injected settings failure'); END;").unwrap();
    assert!(zone(&mut b, "Asia/Shanghai").is_err());
    assert_eq!(b.preferences.time_zone, "UTC");
    assert_eq!(
        read_meta::<Preferences>(&b.conn, "preferences")
            .unwrap()
            .time_zone,
        "UTC"
    );
    assert_eq!(
        b.conn
            .query_row("SELECT COUNT(*) FROM completions", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        overlap_sum(
            &b.conn,
            None,
            utc("2026-11-26T00:00:00Z"),
            utc("2026-11-27T00:00:00Z")
        )
        .unwrap(),
        0
    );
    assert!(b.session.running.is_some());
    assert_eq!(b.session.saved.record, record);
    b.conn.execute_batch("DROP TRIGGER fail_zone").unwrap();
    let s = zone(&mut b, "Asia/Shanghai").unwrap();
    assert!(s.state.tasks[0].completed);
    assert_eq!(s.state.records[0].duration_seconds, 20.0);
}

#[test]
fn daylight_saving_changes_keep_timer_duration_in_actual_minutes() {
    for instant in ["2026-03-08T06:30:00Z", "2026-11-01T05:30:00Z"] {
        let temp = Temp::new();
        let mut b = Backend::open(&temp.file("dst-actuals.sqlite3")).unwrap();
        b.set_test_time(utc(instant));
        zone(&mut b, "America/New_York").unwrap();
        let id = add(&mut b, "A", Cycle::Daily);
        toggle(&mut b, &id);
        b.advance(120 * 60_000);
        let s = toggle(&mut b, &id);
        assert_eq!(s.state.records[0].duration_seconds, 7200.0);
        assert_eq!(s.state.tasks[0].elapsed_seconds, 7200.0);
        assert_eq!(s.today_seconds, 7200.0);
        assert_eq!(s.state.records[0].allocations.len(), 1);
        assert_eq!(s.state.records[0].allocations[0].duration_seconds, 7200.0);
    }
}

fn legacy_file(path: &Path, from_text: &str, until_text: &str, from: i64, until: i64) -> String {
    let mut b = Backend::open(path).unwrap();
    b.set_test_time(from + 60 * 60_000);
    let mut d = draft("Legacy task", Cycle::Daily);
    d.valid_from = Utc.timestamp_millis_opt(from).unwrap().to_rfc3339();
    d.valid_until = Utc.timestamp_millis_opt(until).unwrap().to_rfc3339();
    let id = b
        .command(Action::SaveTask { draft: d, id: None }, true)
        .unwrap()
        .state
        .tasks[0]
        .id
        .clone();
    b.command(
        Action::SaveRecord {
            id: None,
            draft: ManualRecordDraft {
                task_id: id.clone(),
                started_at: Utc.timestamp_millis_opt(from).unwrap().to_rfc3339(),
                duration_minutes: 1.0,
            },
        },
        true,
    )
    .unwrap();
    b.command(Action::Complete { id: id.clone() }, false)
        .unwrap();
    let mut stored = task_row(&b.conn, &id).unwrap().draft;
    stored.valid_from = from_text.into();
    stored.valid_until = until_text.into();
    b.conn
        .execute(
            "UPDATE tasks SET draft=?1 WHERE id=?2",
            params![serde_json::to_string(&stored).unwrap(), id],
        )
        .unwrap();
    b.conn.execute(r#"UPDATE meta SET value='{"soundEnabled":true,"pinned":true}' WHERE key='preferences'"#, []).unwrap();
    id
}

#[test]
fn legacy_naive_validity_survives_zone_switch_reopen_and_export_import() {
    let temp = Temp::new();
    let path = temp.file("legacy.sqlite3");
    let from = parse_timestamp("2026-11-26T00:00", false, &AppTimeZone::System).unwrap();
    let until = parse_timestamp("2026-11-26", true, &AppTimeZone::System).unwrap();
    let id = legacy_file(&path, "2026-11-26T00:00", "2026-11-26", from, until);
    let mut b = Backend::open(&path).unwrap();
    b.set_test_time(from + 60 * 60_000);
    let original_schedule = task_row(&b.conn, &id).unwrap().schedule;
    zone(&mut b, "Asia/Shanghai").unwrap();
    let stored = task_row(&b.conn, &id).unwrap();
    assert_eq!((stored.from, stored.until), (from, Some(until)));
    assert_eq!(stored.schedule, original_schedule);
    assert!(chrono::DateTime::parse_from_rfc3339(&stored.draft.valid_from).is_ok());
    assert_eq!(utc(&stored.draft.valid_until), until);
    drop(b);
    let mut b = Backend::open(&path).unwrap();
    b.set_test_time(from + 60 * 60_000);
    let export = temp.file("legacy-export.sqlite3");
    b.export_to(&export).unwrap();
    let receiver_path = temp.file("receiver.sqlite3");
    let mut receiver = Backend::open(&receiver_path).unwrap();
    zone(&mut receiver, "UTC").unwrap();
    let report = receiver.import_from(&export).unwrap();
    assert_eq!((report.tasks, report.records), (1, 1));
    drop(receiver);
    let mut receiver = Backend::open(&receiver_path).unwrap();
    let s = receiver.snapshot(true).unwrap();
    assert_eq!(s.state.records[0].duration_seconds, 60.0);
    let stored = task_row(&receiver.conn, &id).unwrap();
    assert_eq!((stored.from, stored.until), (from, Some(until)));
}

#[test]
fn foreign_legacy_wall_time_imports_into_both_zones_without_losing_fold_or_millis() {
    let temp = Temp::new();
    let source_path = temp.file("foreign-legacy.sqlite3");
    let wall = "2026-11-01T01:15:22.789";
    let mut from = utc("2026-11-01T01:15:22.789-05:00");
    if parse_timestamp(wall, false, &AppTimeZone::System).unwrap() == from {
        from = utc("2026-11-01T01:15:22.789-04:00");
    }
    let until = utc("2026-11-03T00:00:00-05:00");
    let id = legacy_file(&source_path, wall, "2026-11-02", from, until);
    let mut source = Backend::open(&source_path).unwrap();
    source
        .export_to(&temp.file("foreign-export.sqlite3"))
        .unwrap();
    drop(source);
    let original = fs::read(&source_path).unwrap();
    for (index, name) in ["UTC", "Asia/Shanghai"].into_iter().enumerate() {
        let receiver_path = temp.file(&format!("receiver-{index}.sqlite3"));
        let mut receiver = Backend::open(&receiver_path).unwrap();
        zone(&mut receiver, name).unwrap();
        let report = receiver.import_from(&source_path).unwrap();
        assert_eq!((report.tasks, report.records), (1, 1));
        let stored = task_row(&receiver.conn, &id).unwrap();
        assert_eq!((stored.from, stored.until), (from, Some(until)));
        assert_eq!(utc(&stored.draft.valid_from), from);
        assert_eq!(stored.draft.valid_until, "2026-11-03T05:00:00.000Z");
        drop(receiver);
        let mut receiver = Backend::open(&receiver_path).unwrap();
        assert_eq!(
            receiver.snapshot(true).unwrap().state.records[0].duration_seconds,
            60.0
        );
    }
    assert_eq!(fs::read(&source_path).unwrap(), original);
}

#[test]
fn legacy_calendar_and_explicit_timestamp_corruption_are_rejected_atomically() {
    let temp = Temp::new();
    let from = utc("2026-11-26T00:00:00Z");
    let until = utc("2026-11-27T00:00:00Z");
    for (index, (start, end)) in [
        ("2026-02-30T00:00", "2026-11-26"),
        ("2026-11-26T25:00", "2026-11-26"),
        ("2026-11-26T00:00", "2026-11-31"),
        ("2026-11-26T00:00", ""),
        ("2026-11-26T00:00:00.001Z", "2026-11-26"),
        ("2026-11-26T00:00", "2026-11-27T00:00:00.001Z"),
    ]
    .into_iter()
    .enumerate()
    {
        let path = temp.file(&format!("invalid-legacy-{index}.sqlite3"));
        legacy_file(&path, start, end, from, until);
        let original = fs::read(&path).unwrap();
        assert!(Backend::open(&path).is_err(), "accepted {start} / {end}");
        let mut receiver = Backend::open(&temp.file(&format!("receiver-{index}.sqlite3"))).unwrap();
        assert!(receiver.import_from(&path).is_err());
        assert!(task_rows(&receiver.conn).unwrap().is_empty());
        assert_eq!(fs::read(&path).unwrap(), original);
    }
}

#[test]
fn legacy_validity_canonicalization_rolls_back_with_failed_zone_or_import() {
    let temp = Temp::new();
    let path = temp.file("legacy-atomic.sqlite3");
    let from = parse_timestamp("2026-11-26T00:00", false, &AppTimeZone::System).unwrap();
    let until = parse_timestamp("2026-11-26", true, &AppTimeZone::System).unwrap();
    let id = legacy_file(&path, "2026-11-26T00:00", "2026-11-26", from, until);
    let mut source = Backend::open(&path).unwrap();
    source.conn.execute_batch("CREATE TEMP TRIGGER fail_zone BEFORE UPDATE ON meta WHEN NEW.key='preferences' BEGIN SELECT RAISE(ABORT,'injected settings failure'); END;").unwrap();
    assert!(zone(&mut source, "Asia/Shanghai").is_err());
    assert_eq!(source.preferences.time_zone, "system");
    let stored = task_row(&source.conn, &id).unwrap();
    assert_eq!(stored.draft.valid_from, "2026-11-26T00:00");
    assert_eq!(stored.draft.valid_until, "2026-11-26");
    let mut receiver = Backend::open(&temp.file("receiver.sqlite3")).unwrap();
    zone(&mut receiver, "UTC").unwrap();
    receiver.conn.execute_batch("CREATE TEMP TRIGGER fail_import BEFORE INSERT ON records BEGIN SELECT RAISE(ABORT,'injected record failure'); END;").unwrap();
    assert!(receiver.import_from(&path).is_err());
    assert!(task_rows(&receiver.conn).unwrap().is_empty());
    receiver
        .conn
        .execute_batch("DROP TRIGGER fail_import")
        .unwrap();
    receiver.import_from(&path).unwrap();
    assert!(chrono::DateTime::parse_from_rfc3339(
        &task_row(&receiver.conn, &id).unwrap().draft.valid_from
    )
    .is_ok());
}
