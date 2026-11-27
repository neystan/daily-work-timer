//! Opt-in, same-process native integration checks. No OS UI automation or synthetic input.
//! The normal app registers the report command but rejects it because this state is inactive.

use super::*;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const WAIT_LIMIT: Duration = Duration::from_secs(15);

#[cfg(windows)]
#[link(name = "user32")]
unsafe extern "system" {
    fn GetWindowLongPtrW(hwnd: *mut std::ffi::c_void, index: i32) -> isize;
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct FrontendReport {
    token: String,
    document_id: String,
    is_running: bool,
    active_record_id: Option<String>,
    elapsed_seconds: f64,
    record_duration_seconds: f64,
    timer_ui: bool,
    visible: bool,
}

#[derive(Clone)]
struct ReceivedReport {
    report: FrontendReport,
    at: Instant,
}

#[derive(Default)]
struct Mailbox {
    pending: HashSet<String>,
    received: HashMap<String, ReceivedReport>,
}

pub(super) struct ProbeState {
    output: Option<PathBuf>,
    observe_seconds: u64,
    minimal: bool,
    mailbox: Mutex<Mailbox>,
}

impl ProbeState {
    pub(super) fn new(config: Option<(PathBuf, u64, bool)>) -> std::io::Result<Self> {
        let (output, observe_seconds, minimal) = match config {
            Some((output, seconds, minimal)) => {
                fs::create_dir_all(output.join("webview-data"))?;
                (Some(output), seconds, minimal)
            }
            None => (None, 0, false),
        };
        Ok(Self {
            output,
            observe_seconds,
            minimal,
            mailbox: Mutex::new(Mailbox::default()),
        })
    }

    pub(super) fn active(&self) -> bool {
        self.output.is_some()
    }
    pub(super) fn minimal(&self) -> bool {
        self.active() && self.minimal
    }
    pub(super) fn data_directory(&self) -> Option<PathBuf> {
        self.output
            .as_ref()
            .map(|output| output.join("webview-data"))
    }
}

#[tauri::command]
pub(super) fn native_probe_report(app: AppHandle, report: FrontendReport) -> Result<(), String> {
    let state = app.state::<ProbeState>();
    if !state.active() {
        return Err("Resource probe is inactive".into());
    }
    if report.token.len() > 128
        || report.document_id.is_empty()
        || report.document_id.len() > 256
        || report
            .active_record_id
            .as_ref()
            .is_some_and(|id| id.len() > 256)
        || !report.elapsed_seconds.is_finite()
        || report.elapsed_seconds < 0.0
        || !report.record_duration_seconds.is_finite()
        || report.record_duration_seconds < 0.0
    {
        return Err("Invalid resource probe report".into());
    }
    let mut mailbox = state.mailbox.lock().map_err(|error| error.to_string())?;
    if mailbox.received.contains_key(&report.token)
        || (report.token != "ready" && !mailbox.pending.remove(&report.token))
    {
        return Err("Unexpected resource probe report token".into());
    }
    mailbox.received.insert(
        report.token.clone(),
        ReceivedReport {
            report,
            at: Instant::now(),
        },
    );
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeSnapshot {
    window_mode: WindowMode,
    window_mode_revision: u64,
    hwnd: String,
    window_count: usize,
    webview_count: usize,
    width: u32,
    height: u32,
    logical_width: f64,
    logical_height: f64,
    x: i32,
    y: i32,
    visible: bool,
    minimized: bool,
    shell_minimized: bool,
    shell_transitioning: bool,
    maximized: bool,
    focused: bool,
    enabled: bool,
    decorated: bool,
    resizable: bool,
    always_on_top: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    windows_extended_style: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    taskbar_eligible_windows: Option<bool>,
}

fn window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| "Probe main window disappeared".into())
}

fn snapshot(app: &AppHandle) -> Result<NativeSnapshot, String> {
    let window = window(app)?;
    let size = native(window.inner_size())?;
    let position = native(window.outer_position())?;
    let scale = native(window.scale_factor())?;
    let mode =
        WindowModeChange::from_packed(app.state::<ShellState>().window_mode.load(Ordering::SeqCst));
    #[cfg(windows)]
    let hwnd = format!("0x{:x}", native(window.hwnd())?.0 as usize);
    #[cfg(not(windows))]
    let hwnd = "unsupported".to_string();
    #[cfg(windows)]
    let windows_extended_style = Some(unsafe {
        // GWL_EXSTYLE. Tao sets WS_EX_APPWINDOW for its unowned top-level windows.
        GetWindowLongPtrW(native(window.hwnd())?.0 as *mut std::ffi::c_void, -20) as u32
    });
    #[cfg(not(windows))]
    let windows_extended_style: Option<u32> = None;
    Ok(NativeSnapshot {
        window_mode: mode.mode,
        window_mode_revision: mode.revision,
        hwnd,
        window_count: app.webview_windows().len(),
        webview_count: window.as_ref().window().webviews().len(),
        width: size.width,
        height: size.height,
        logical_width: f64::from(size.width) / scale,
        logical_height: f64::from(size.height) / scale,
        x: position.x,
        y: position.y,
        visible: native(window.is_visible())?,
        minimized: native(window.is_minimized())?,
        shell_minimized: app.state::<ShellState>().minimized.load(Ordering::SeqCst),
        shell_transitioning: app
            .state::<ShellState>()
            .transitioning
            .load(Ordering::SeqCst),
        maximized: native(window.is_maximized())?,
        focused: native(window.is_focused())?,
        enabled: native(window.is_enabled())?,
        decorated: native(window.is_decorated())?,
        resizable: native(window.is_resizable())?,
        always_on_top: native(window.is_always_on_top())?,
        windows_extended_style,
        // Native style eligibility is independent of whether Explorer has painted an icon.
        taskbar_eligible_windows: windows_extended_style
            .map(|style| style & 0x0004_0000 != 0 && style & 0x0000_0080 == 0),
    })
}

fn require(condition: bool, message: impl Into<String>) -> Result<(), String> {
    if condition {
        Ok(())
    } else {
        Err(message.into())
    }
}

fn poll<T>(
    description: &str,
    mut inspect: impl FnMut() -> Result<Option<T>, String>,
) -> Result<T, String> {
    let deadline = Instant::now() + WAIT_LIMIT;
    loop {
        if let Some(value) = inspect()? {
            return Ok(value);
        }
        if Instant::now() >= deadline {
            return Err(format!("Timed out waiting for {description}"));
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

fn get_report(app: &AppHandle, token: &str, request: bool) -> Result<ReceivedReport, String> {
    if request {
        app.state::<ProbeState>()
            .mailbox
            .lock()
            .map_err(|error| error.to_string())?
            .pending
            .insert(token.to_string());
        native(window(app)?.emit("native-probe-inspect", token))?;
    }
    poll(&format!("frontend report {token}"), || {
        Ok(app
            .state::<ProbeState>()
            .mailbox
            .lock()
            .map_err(|error| error.to_string())?
            .received
            .get(token)
            .cloned())
    })
}

fn verify_frontend(
    baseline: &ReceivedReport,
    previous: &ReceivedReport,
    latest: &ReceivedReport,
    timer: bool,
) -> Result<(), String> {
    let report = &latest.report;
    require(
        report.document_id == baseline.report.document_id,
        "Frontend document reloaded",
    )?;
    require(
        report.active_record_id.is_some()
            && report.active_record_id == baseline.report.active_record_id,
        "Active timer record changed",
    )?;
    require(
        report.is_running,
        "The timer stopped during native window transitions",
    )?;
    require(report.visible, "The live frontend document is not visible")?;
    require(
        report.timer_ui == timer,
        "Rendered frontend mode does not match the native mode",
    )?;
    require(
        report.elapsed_seconds >= previous.report.elapsed_seconds,
        "Elapsed timer seconds went backwards",
    )?;
    require(
        report.record_duration_seconds >= previous.report.record_duration_seconds,
        "Active record duration went backwards",
    )?;
    let wall_seconds = latest.at.duration_since(baseline.at).as_secs_f64();
    require(
        (report.elapsed_seconds - baseline.report.elapsed_seconds - wall_seconds).abs() <= 3.0,
        "Elapsed timer seconds diverged from native wall time by more than 3 seconds",
    )?;
    require(
        (report.record_duration_seconds - baseline.report.record_duration_seconds - wall_seconds)
            .abs()
            <= 3.0,
        "Active record duration diverged from native wall time by more than 3 seconds",
    )
}

fn verify_identity(s: &NativeSnapshot, hwnd: &str) -> Result<(), String> {
    require(s.hwnd == hwnd, "Native HWND changed")?;
    require(
        s.window_count == 1 && s.webview_count == 1,
        "The app created a second window or WebView",
    )?;
    require(!s.focused, "The resource probe took keyboard focus")?;
    require(s.enabled, "The resource probe window is disabled")?;
    require(
        s.taskbar_eligible_windows != Some(false),
        "The native window styles exclude taskbar recovery",
    )?;
    require(
        s.visible && !s.minimized,
        "The probe window is not visibly restored",
    )
}

fn wait_mode(app: &AppHandle, target: WindowMode, hwnd: &str) -> Result<NativeSnapshot, String> {
    let s = poll("actual native mode geometry", || {
        let s = snapshot(app)?;
        let geometry = match target {
            WindowMode::Timer => {
                (s.logical_width - 344.0).abs() <= 1.0
                    && (s.logical_height - 176.0).abs() <= 1.0
                    && !s.decorated
                    && !s.resizable
            }
            WindowMode::Main => {
                s.logical_width >= 759.0 && s.logical_height >= 639.0 && s.decorated && s.resizable
            }
        };
        Ok((s.window_mode == target && geometry && s.visible && !s.minimized).then_some(s))
    })?;
    verify_identity(&s, hwnd)?;
    Ok(s)
}

fn minimize_and_restore(
    app: &AppHandle,
    before: &NativeSnapshot,
    stage: &str,
    stages: &mut Vec<Value>,
) -> Result<NativeSnapshot, String> {
    let window = window(app)?;
    native(window.minimize())?;
    let mut native_minimized_seen = false;
    let mut shell_minimized_seen = false;
    let minimized_result = poll("an ordinary native minimized state", || {
        let s = snapshot(app)?;
        native_minimized_seen |= s.minimized;
        shell_minimized_seen |= s.shell_minimized;
        // Frameless Windows widgets can retain a nonzero minimized client size.
        // IsIconic is authoritative; the shell's zero-size hint is diagnostic only.
        Ok(s.minimized.then_some(()))
    });
    if let Err(error) = minimized_result {
        stages.push(json!({"stage":format!("{stage}-minimize-timeout"),
            "nativeMinimizedSeen":native_minimized_seen,
            "shellMinimizedSeen":shell_minimized_seen,
            "native":snapshot(app)?}));
        return Err(error);
    }
    // Give the event loop time to expose any accidental automatic mode switch.
    std::thread::sleep(Duration::from_millis(2200));
    let minimized = snapshot(app)?;
    require(
        minimized.minimized
            && minimized.window_mode == before.window_mode
            && minimized.window_mode_revision == before.window_mode_revision
            && minimized.hwnd == before.hwnd
            && minimized.window_count == 1
            && minimized.webview_count == 1,
        "Native minimize changed the mode, restored itself, or replaced the window",
    )?;
    stages.push(json!({"stage":format!("{stage}-minimized"), "native":minimized}));
    // This is the native restoration a taskbar activation requests. Never switch modes.
    native(window.unminimize())?;
    let restored = wait_mode(app, before.window_mode, &before.hwnd)?;
    require(
        restored.window_mode_revision == before.window_mode_revision
            && restored.maximized == before.maximized
            && restored.x == before.x
            && restored.y == before.y
            && restored.width == before.width
            && restored.height == before.height,
        "Native restoration changed the mode or window placement",
    )?;
    Ok(restored)
}

fn unix_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn write_json(output: &std::path::Path, filename: &str, value: &Value) -> Result<(), String> {
    // Both filenames and the directory originate in this native harness, never in IPC.
    let temporary = output.join(format!("{filename}.tmp"));
    fs::write(
        &temporary,
        serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;
    let target = output.join(filename);
    if target.exists() {
        fs::remove_file(&target).map_err(|error| error.to_string())?;
    }
    fs::rename(temporary, target).map_err(|error| error.to_string())
}

fn smoke(
    app: &AppHandle,
    checks: &mut Vec<String>,
    stages: &mut Vec<Value>,
) -> Result<(NativeSnapshot, ReceivedReport, ReceivedReport), String> {
    let baseline = get_report(app, "ready", false)?;
    require(
        baseline.report.is_running && baseline.report.active_record_id.is_some(),
        "The isolated frontend did not start its disposable timer",
    )?;
    let initial = snapshot(app)?;
    let hwnd = initial.hwnd.clone();
    let minimal = app.state::<ProbeState>().minimal();
    verify_identity(&initial, &hwnd)?;
    verify_frontend(&baseline, &baseline, &baseline, minimal)?;
    stages.push(json!({"stage":"ready", "native":initial, "frontend":baseline.report}));
    checks.push(
        "isolated frontend ready with one visible unfocused native window and one WebView".into(),
    );
    if minimal {
        // This diagnoses a cold Timer-only startup; it deliberately does not exercise Main.
        let native = wait_mode(app, WindowMode::Timer, &hwnd)?;
        std::thread::sleep(Duration::from_millis(2200));
        let ready = get_report(app, "benchmark-ready", true)?;
        verify_frontend(&baseline, &baseline, &ready, true)?;
        require(
            ready.report.elapsed_seconds > baseline.report.elapsed_seconds,
            "The minimal diagnostic timer never advanced",
        )?;
        stages.push(json!({"stage":"minimal-timer-benchmark-ready", "native":native, "frontend":ready.report}));
        checks.push("minimal diagnostic started directly as a 344x176 Timer; no Main transitions or maximize checks were performed".into());
        return Ok((native, baseline, ready));
    }
    let mut previous = baseline.clone();

    // Exercise the actual production controller repeatedly; focus is suppressed only in this probe.
    for (index, target) in [
        WindowMode::Timer,
        WindowMode::Main,
        WindowMode::Timer,
        WindowMode::Main,
    ]
    .into_iter()
    .enumerate()
    {
        switch_window_mode(app, target, false)?;
        let native = wait_mode(app, target, &hwnd)?;
        let report = get_report(app, &format!("direct-{index}"), true)?;
        verify_frontend(&baseline, &previous, &report, target == WindowMode::Timer)?;
        stages.push(
            json!({"stage":format!("direct-{index}"), "native":native, "frontend":report.report}),
        );
        previous = report;
    }
    checks.push("direct Timer/Main cycles preserve the HWND, WebView, document, running record, and elapsed clock".into());

    let main = window(app)?;
    native(main.maximize())?;
    poll("native maximize and its completed observation", || {
        let s = snapshot(app)?;
        verify_identity(&s, &hwnd)?;
        Ok((s.maximized
            && app
                .state::<ShellState>()
                .restore_main_maximized
                .load(Ordering::SeqCst))
        .then_some(()))
    })?;
    let maximized = snapshot(app)?;
    stages.push(json!({"stage":"maximized", "native":maximized}));
    let restored = minimize_and_restore(app, &maximized, "maximized-main", stages)?;
    let report = get_report(app, "restored-maximized-main", true)?;
    verify_frontend(&baseline, &previous, &report, false)?;
    require(
        report.report.elapsed_seconds > previous.report.elapsed_seconds,
        "The timer did not advance while Main was minimized",
    )?;
    stages.push(
        json!({"stage":"restored-maximized-main", "native":restored, "frontend":report.report}),
    );
    previous = report;
    checks.push("ordinary native minimize keeps maximized Main in Main mode; native restoration preserves placement and the running timer".into());

    switch_window_mode(app, WindowMode::Timer, false)?;
    let timer = wait_mode(app, WindowMode::Timer, &hwnd)?;
    let report = get_report(app, "explicit-timer-after-minimize", true)?;
    verify_frontend(&baseline, &previous, &report, true)?;
    stages.push(
        json!({"stage":"explicit-timer-after-minimize", "native":timer, "frontend":report.report}),
    );
    previous = report;
    let restored_timer = minimize_and_restore(app, &timer, "timer", stages)?;
    let report = get_report(app, "restored-timer", true)?;
    verify_frontend(&baseline, &previous, &report, true)?;
    require(
        report.report.elapsed_seconds > previous.report.elapsed_seconds,
        "The timer did not advance while Timer was minimized",
    )?;
    stages
        .push(json!({"stage":"restored-timer", "native":restored_timer, "frontend":report.report}));
    previous = report;
    switch_window_mode(app, WindowMode::Main, false)?;
    let restored = wait_mode(app, WindowMode::Main, &hwnd)?;
    require(
        restored.maximized,
        "Returning from Timer lost the maximized Main window",
    )?;
    let report = get_report(app, "returned-maximized-main", true)?;
    verify_frontend(&baseline, &previous, &report, false)?;
    previous = report;
    checks.push("explicit Timer mode also survives ordinary minimize/restoration and returns to maximized Main".into());

    native(main.unmaximize())?;
    native(main.set_size(LogicalSize::new(960.0, 720.0)))?;
    poll("normal Main sizing", || {
        let s = snapshot(app)?;
        Ok((!s.maximized
            && (s.logical_width - 960.0).abs() <= 1.0
            && (s.logical_height - 720.0).abs() <= 1.0
            && !app
                .state::<ShellState>()
                .restore_main_maximized
                .load(Ordering::SeqCst))
        .then_some(()))
    })?;
    let normal_before = snapshot(app)?;
    let normal_restored = minimize_and_restore(app, &normal_before, "normal-main", stages)?;
    let report = get_report(app, "restored-normal-main", true)?;
    verify_frontend(&baseline, &previous, &report, false)?;
    require(
        report.report.elapsed_seconds > previous.report.elapsed_seconds,
        "The timer did not advance while normal Main was minimized",
    )?;
    stages.push(
        json!({"stage":"restored-normal-main", "native":normal_restored, "frontend":report.report}),
    );
    previous = report;
    switch_window_mode(app, WindowMode::Timer, false)?;
    wait_mode(app, WindowMode::Timer, &hwnd)?;
    let report = get_report(app, "normal-size-timer", true)?;
    verify_frontend(&baseline, &previous, &report, true)?;
    previous = report;
    switch_window_mode(app, WindowMode::Main, false)?;
    let normal = wait_mode(app, WindowMode::Main, &hwnd)?;
    require(
        !normal.maximized
            && (normal.logical_width - 960.0).abs() <= 1.0
            && (normal.logical_height - 720.0).abs() <= 1.0,
        "Normal Main dimensions were not preserved",
    )?;
    let report = get_report(app, "normal-size-main", true)?;
    verify_frontend(&baseline, &previous, &report, false)?;
    stages.push(json!({"stage":"normal-main-restored", "native":normal, "frontend":report.report}));
    previous = report;
    checks
        .push("normal Main size survives Timer/Main transition after maximized restoration".into());

    switch_window_mode(app, WindowMode::Timer, false)?;
    let final_native = wait_mode(app, WindowMode::Timer, &hwnd)?;
    std::thread::sleep(Duration::from_millis(2200));
    let final_report = get_report(app, "benchmark-ready", true)?;
    verify_frontend(&baseline, &previous, &final_report, true)?;
    require(
        final_report.report.elapsed_seconds > baseline.report.elapsed_seconds,
        "The running timer never advanced during native smoke checks",
    )?;
    stages.push(
        json!({"stage":"benchmark-ready", "native":final_native, "frontend":final_report.report}),
    );
    checks.push("visible 344x176 Timer remains unfocused and its running clock advances against native wall time".into());
    Ok((final_native, baseline, final_report))
}

pub(super) fn start(app: &AppHandle) {
    let state = app.state::<ProbeState>();
    let Some(output) = state.output.clone() else {
        return;
    };
    let observe_seconds = state.observe_seconds;
    let minimal = state.minimal();
    let app = app.clone();
    std::thread::spawn(move || {
        let started_at = unix_ms();
        let mut checks = Vec::new();
        let mut stages = Vec::new();
        let result = smoke(&app, &mut checks, &mut stages);
        let (native, baseline, ready) = match result {
            Ok(result) => result,
            Err(error) => {
                let _ = write_json(
                    &output,
                    "native-smoke.json",
                    &json!({"passed":false, "error":error,
                    "minimalDiagnostic":minimal,
                    "checks":checks, "stages":stages, "rootProcessId":std::process::id(),
                    "startedAtUnixMs":started_at, "finishedAtUnixMs":unix_ms()}),
                );
                app.exit(2);
                return;
            }
        };
        let publish = || -> Result<(), String> {
            write_json(
                &output,
                "native-smoke.json",
                &json!({"passed":true, "checks":checks,
                "minimalDiagnostic":minimal,
                "stages":stages, "rootProcessId":std::process::id(),
                "startedAtUnixMs":started_at, "finishedAtUnixMs":unix_ms()}),
            )?;
            let mut value = serde_json::to_value(&native).map_err(|error| error.to_string())?;
            let object = value.as_object_mut().ok_or("Invalid native snapshot")?;
            object.insert("rootProcessId".into(), json!(std::process::id()));
            object.insert("frontend".into(), json!(ready.report));
            object.insert("observeSeconds".into(), json!(observe_seconds));
            object.insert("minimalDiagnostic".into(), json!(minimal));
            object.insert("readyAtUnixMs".into(), json!(unix_ms()));
            write_json(&output, "probe-ready.json", &value)
        };
        if let Err(error) = publish() {
            let _ = write_json(
                &output,
                "native-smoke.json",
                &json!({"passed":false, "error":error, "checks":checks,
                "minimalDiagnostic":minimal}),
            );
            app.exit(2);
            return;
        }

        // One sleeping controller thread; zero polling, inspection IPC, hiding or rendering changes during sampling.
        std::thread::sleep(Duration::from_secs(observe_seconds));
        let final_result = (|| -> Result<Value, String> {
            let final_native = wait_mode(&app, WindowMode::Timer, &native.hwnd)?;
            let report = get_report(&app, "benchmark-finished", true)?;
            verify_frontend(&baseline, &ready, &report, true)?;
            let elapsed = report.report.elapsed_seconds - ready.report.elapsed_seconds;
            require(
                (elapsed - observe_seconds as f64).abs() <= 3.0,
                "Timer did not continue advancing during resource sampling",
            )?;
            Ok(
                json!({"passed":true, "rootProcessId":std::process::id(), "native":final_native,
                "minimalDiagnostic":minimal,
                "frontend":report.report, "observedWallSeconds":report.at.duration_since(ready.at).as_secs_f64(),
                "elapsedGainSeconds":elapsed, "finishedAtUnixMs":unix_ms()}),
            )
        })();
        match final_result {
            Ok(report) => {
                if write_json(&output, "probe-finished.json", &report).is_ok() {
                    app.exit(0);
                } else {
                    app.exit(2);
                }
            }
            Err(error) => {
                let _ = write_json(
                    &output,
                    "probe-finished.json",
                    &json!({"passed":false,
                    "minimalDiagnostic":minimal,
                    "rootProcessId":std::process::id(), "error":error, "finishedAtUnixMs":unix_ms()}),
                );
                app.exit(2);
            }
        }
    });
}
