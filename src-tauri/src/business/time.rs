use super::*;
use chrono::{DateTime, Datelike, Days, FixedOffset, Local, NaiveDate, NaiveDateTime, TimeZone};
use chrono_tz::Tz;

#[derive(Clone, Copy)]
pub(super) enum AppTimeZone {
    System,
    Named(Tz),
}

impl AppTimeZone {
    pub(super) fn parse(name: &str) -> BResult<Self> {
        if name == "system" {
            return Ok(Self::System);
        }
        name.parse::<Tz>()
            .map(Self::Named)
            .map_err(|_| invalid("时区无效，请选择系统时区或有效的 IANA 时区。"))
    }

    pub(super) fn at(self, millis: i64) -> BResult<DateTime<FixedOffset>> {
        let instant = Utc
            .timestamp_millis_opt(millis)
            .single()
            .ok_or_else(|| invalid("日期时间无效。"))?;
        Ok(match self {
            Self::System => instant.with_timezone(&Local).fixed_offset(),
            Self::Named(zone) => instant.with_timezone(&zone).fixed_offset(),
        })
    }

    fn local(self, value: &NaiveDateTime) -> Option<i64> {
        // Preserve the existing earliest-occurrence policy for an ambiguous fall-back input.
        match self {
            Self::System => Local
                .from_local_datetime(value)
                .earliest()
                .map(|d| d.timestamp_millis()),
            Self::Named(zone) => zone
                .from_local_datetime(value)
                .earliest()
                .map(|d| d.timestamp_millis()),
        }
    }
}

pub(super) const MAX_TIME: i64 = 253_402_300_799_999;
const MIN_TIME: i64 = -62_135_596_800_000;
pub(super) const MAX_MINUTES: f64 = ((MAX_TIME - MIN_TIME) / 60_000) as f64;

pub(super) fn parse_timestamp(
    value: &str,
    inclusive_date: bool,
    zone: &AppTimeZone,
) -> BResult<i64> {
    if let Ok(time) = chrono::DateTime::parse_from_rfc3339(value) {
        return supported(time.timestamp_millis());
    }
    if let Ok(date) = NaiveDate::parse_from_str(value, "%Y-%m-%d") {
        let date = if inclusive_date {
            date.checked_add_days(Days::new(1))
                .ok_or_else(|| invalid("日期超出支持范围。"))?
        } else {
            date
        };
        return supported(midnight(date, zone)?);
    }
    for format in [
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M:%S%.f",
    ] {
        if let Ok(time) = NaiveDateTime::parse_from_str(value, format) {
            return supported(
                zone.local(&time)
                    .ok_or_else(|| invalid("该本地时间不存在，请检查夏令时日期。"))?,
            );
        }
    }
    Err(invalid("日期时间无效。"))
}

fn supported(value: i64) -> BResult<i64> {
    if (MIN_TIME..=MAX_TIME).contains(&value) {
        Ok(value)
    } else {
        Err(invalid("日期超出支持范围。"))
    }
}
fn midnight(date: NaiveDate, zone: &AppTimeZone) -> BResult<i64> {
    let base = date
        .and_hms_opt(0, 0, 0)
        .ok_or_else(|| invalid("日期无效。"))?;
    // Some time zones move their clocks at midnight, and a skipped local date has no midnight.
    for minute in 0..=1440 {
        let candidate = base
            .checked_add_signed(chrono::Duration::minutes(minute))
            .ok_or_else(|| invalid("日期超出支持范围。"))?;
        if let Some(time) = zone.local(&candidate) {
            return Ok(time);
        }
    }
    Err(invalid("无法解析当地日期边界。"))
}

pub(super) fn validate_draft(
    draft: &mut TaskDraft,
    zone: &AppTimeZone,
) -> BResult<(i64, Option<i64>)> {
    draft.title = draft.title.trim().to_owned();
    draft.note = draft.note.trim().to_owned();
    if draft.title.is_empty() {
        return Err(invalid("请输入任务名称。"));
    }
    if !draft.target_minutes.is_finite()
        || draft.target_minutes < 1.0
        || draft.target_minutes.fract() != 0.0
        || draft.target_minutes > MAX_MINUTES
    {
        return Err(invalid("计划时长必须是支持范围内的正整数分钟。"));
    }
    if !draft.custom_minutes.is_finite()
        || draft.custom_minutes < 1.0
        || draft.custom_minutes.fract() != 0.0
        || draft.custom_minutes > MAX_MINUTES
    {
        return Err(invalid("自定义周期必须是支持范围内的正整数分钟。"));
    }
    let from = parse_timestamp(&draft.valid_from, false, zone)?;
    let until = if draft.valid_until.is_empty() {
        None
    } else {
        Some(parse_timestamp(&draft.valid_until, true, zone)?)
    };
    if until.is_some_and(|until| until <= from) {
        return Err(invalid("结束时间必须晚于开始时间。"));
    }
    draft.valid_from = utc_string(from)?;
    draft.valid_until = until.map(utc_string).transpose()?.unwrap_or_default();
    Ok((from, until))
}

// Version 1 originally saved naive wall text alongside authoritative UTC columns.
// Its originating system zone was not saved, so resolving that text in today's zone
// can change the instant (and cannot recover a fall-back occurrence reliably).
pub(super) fn normalize_stored_draft(
    draft: &mut TaskDraft,
    from: i64,
    until: Option<i64>,
) -> BResult<bool> {
    let legacy_from = validate_stored_timestamp(&draft.valid_from, false, from)?;
    let legacy_until = match (draft.valid_until.is_empty(), until) {
        (true, None) => false,
        (false, Some(until)) => validate_stored_timestamp(&draft.valid_until, true, until)?,
        _ => return Err(invalid("任务有效期数据不一致。")),
    };
    let mut normalized = draft.clone();
    normalized.valid_from = utc_string(from)?;
    // A legacy date-only end has already been advanced in until_ms.
    normalized.valid_until = until.map(utc_string).transpose()?.unwrap_or_default();
    validate_draft(&mut normalized, &AppTimeZone::System)?;
    let legacy = legacy_from || legacy_until;
    if legacy {
        *draft = normalized;
    }
    Ok(legacy)
}

fn validate_stored_timestamp(value: &str, inclusive_date: bool, expected: i64) -> BResult<bool> {
    if let Ok(time) = DateTime::parse_from_rfc3339(value) {
        if supported(time.timestamp_millis())? != expected {
            return Err(invalid("任务有效期数据不一致。"));
        }
        return Ok(false);
    }
    if let Ok(date) = NaiveDate::parse_from_str(value, "%Y-%m-%d") {
        if inclusive_date {
            date.checked_add_days(Days::new(1))
                .ok_or_else(|| invalid("日期超出支持范围。"))?;
        }
        return Ok(true);
    }
    for format in [
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M:%S%.f",
    ] {
        if NaiveDateTime::parse_from_str(value, format).is_ok() {
            return Ok(true);
        }
    }
    Err(invalid("日期时间无效。"))
}

fn utc_string(ms: i64) -> BResult<String> {
    Ok(Utc
        .timestamp_millis_opt(ms)
        .single()
        .ok_or_else(|| invalid("日期时间无效。"))?
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
}
pub(super) fn local_input(ms: i64, zone: &AppTimeZone) -> BResult<String> {
    Ok(zone
        .at(ms)?
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, false))
}

pub(super) fn availability(from: i64, until: Option<i64>, now: i64) -> &'static str {
    if now < from {
        "scheduled"
    } else if until.is_some_and(|until| now >= until) {
        "expired"
    } else {
        "active"
    }
}
pub(super) fn day_bounds(now: i64, zone: &AppTimeZone) -> BResult<(i64, i64)> {
    let date = zone.at(now)?.date_naive();
    let next = date
        .checked_add_days(Days::new(1))
        .ok_or_else(|| invalid("日期超出支持范围。"))?;
    Ok((midnight(date, zone)?, midnight(next, zone)?))
}
pub(super) fn period(schedule: &Schedule, now: i64, zone: &AppTimeZone) -> BResult<(i64, i64)> {
    let now = now.max(schedule.from);
    let (start, end) = match schedule.cycle {
        Cycle::Total => (schedule.from, MAX_TIME),
        Cycle::Custom => {
            let size = schedule.custom_ms;
            let index = (now - schedule.from) / size;
            let start = schedule.from.saturating_add(index.saturating_mul(size));
            (start, start.saturating_add(size).min(MAX_TIME))
        }
        Cycle::Daily => day_bounds(now, zone)?,
        Cycle::Weekly => {
            let date = zone.at(now)?.date_naive();
            let start = date
                .checked_sub_days(Days::new(date.weekday().num_days_from_monday() as u64))
                .ok_or_else(|| invalid("日期超出支持范围。"))?;
            let end = start
                .checked_add_days(Days::new(7))
                .ok_or_else(|| invalid("日期超出支持范围。"))?;
            (midnight(start, zone)?, midnight(end, zone)?)
        }
    };
    Ok((
        start.max(schedule.from),
        end.min(schedule.until.unwrap_or(MAX_TIME)),
    ))
}
pub(super) fn intersect(a: i64, b: i64, c: i64, d: i64) -> i64 {
    (b.min(d) - a.max(c)).max(0)
}
pub(super) fn signed_intersect(a: i64, b: i64, c: i64, d: i64) -> i64 {
    if a <= b {
        intersect(a, b, c, d)
    } else {
        -intersect(b, a, c, d)
    }
}

pub(super) fn boundary_signature(
    conn: &Connection,
    now: i64,
    zone: &AppTimeZone,
) -> BResult<String> {
    let mut signature = format!("day:{};", day_bounds(now, zone)?.0);
    for task in task_rows(conn)? {
        let schedule = schedule(conn, &task.schedule)?;
        let (start, _) = period(&schedule, now, zone)?;
        signature.push_str(&format!(
            "{}:{}:{};",
            task.id,
            start,
            availability(task.from, task.until, now)
        ));
    }
    Ok(signature)
}
