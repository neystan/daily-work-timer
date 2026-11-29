//! Single-WebView desktop shell with a durable Rust timer and isolated preview probes.

use serde::Serialize;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Mutex,
};
use tauri::{
    webview::NewWindowResponse, AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition,
    PhysicalSize, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
};
#[cfg(windows)]
use windows_core::Interface;

const MAIN_WINDOW: &str = "main";
mod alarm_audio;
pub mod business;
mod business_bridge;
mod business_probe;
#[cfg(windows)]
mod power_events;
mod probe;
#[cfg(windows)]
mod webview_anchor;
mod window_motion;

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum WindowMode {
    Main,
    Timer,
}

#[derive(Clone, Copy, Serialize)]
struct WindowModeChange {
    mode: WindowMode,
    revision: u64,
}

impl WindowModeChange {
    fn from_packed(packed: u64) -> Self {
        Self {
            mode: if packed & 1 == 0 {
                WindowMode::Main
            } else {
                WindowMode::Timer
            },
            revision: packed >> 1,
        }
    }
    fn packed(self) -> u64 {
        (self.revision << 1) | u64::from(self.mode == WindowMode::Timer)
    }
}

struct ShellState {
    // Native operations acquire this only on async paths, never in UI callbacks.
    timer_pinned: Mutex<bool>,
    // One atomic makes the mode/revision runtime snapshot coherent.
    window_mode: AtomicU64,
    transitioning: AtomicBool,
    minimized: AtomicBool,
    focused: AtomicBool,
    main_size: AtomicU64,
    main_position: AtomicU64,
    main_position_valid: AtomicBool,
    timer_position: AtomicU64,
    timer_position_valid: AtomicBool,
    timer_size: AtomicU64,
    restore_main_maximized: AtomicBool,
    main_immersive: AtomicBool,
    pending_presentation: AtomicU64,
    presentation_focus: AtomicBool,
    widget_layout_revision: AtomicU64,
    widget_layout_bottom: AtomicU64,
    motion_sequence: AtomicU64,
    active_motion_token: AtomicU64,
    motion: Mutex<Option<window_motion::NativeMotion>>,
    main_client_rect: Mutex<Option<window_motion::MotionRect>>,
    #[cfg(windows)]
    memory_policy_pending: AtomicBool,
    exiting: AtomicBool,
    exit_ready: AtomicBool,
}

impl Default for ShellState {
    fn default() -> Self {
        Self {
            timer_pinned: Mutex::new(true),
            window_mode: AtomicU64::new(0),
            transitioning: AtomicBool::new(false),
            minimized: AtomicBool::new(false),
            focused: AtomicBool::new(true),
            main_size: AtomicU64::new(0),
            main_position: AtomicU64::new(0),
            main_position_valid: AtomicBool::new(false),
            timer_position: AtomicU64::new(0),
            timer_position_valid: AtomicBool::new(false),
            timer_size: AtomicU64::new(0),
            restore_main_maximized: AtomicBool::new(false),
            main_immersive: AtomicBool::new(false),
            pending_presentation: AtomicU64::new(0),
            presentation_focus: AtomicBool::new(false),
            widget_layout_revision: AtomicU64::new(0),
            widget_layout_bottom: AtomicU64::new(0),
            motion_sequence: AtomicU64::new(0),
            active_motion_token: AtomicU64::new(0),
            motion: Mutex::new(None),
            main_client_rect: Mutex::new(None),
            #[cfg(windows)]
            memory_policy_pending: AtomicBool::new(false),
            exiting: AtomicBool::new(false),
            exit_ready: AtomicBool::new(false),
        }
    }
}

struct TransitionGuard<'a>(&'a AtomicBool);
impl Drop for TransitionGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeInfo {
    app_version: String,
    root_process_id: u32,
    mode: &'static str,
    window_mode: WindowMode,
    window_mode_revision: u64,
}

fn native<T>(result: tauri::Result<T>) -> Result<T, String> {
    result.map_err(|error| error.to_string())
}
fn pack_size(size: PhysicalSize<u32>) -> u64 {
    (u64::from(size.width) << 32) | u64::from(size.height)
}
fn unpack_size(packed: u64) -> PhysicalSize<u32> {
    PhysicalSize::new((packed >> 32) as u32, packed as u32)
}
fn pack_position(position: PhysicalPosition<i32>) -> u64 {
    (u64::from(position.x as u32) << 32) | u64::from(position.y as u32)
}
fn unpack_position(packed: u64) -> PhysicalPosition<i32> {
    PhysicalPosition::new((packed >> 32) as u32 as i32, packed as u32 as i32)
}
fn save_position(state: &ShellState, mode: WindowMode, position: PhysicalPosition<i32>) {
    // Windows parks minimized windows here. Retain their visible placement.
    if cfg!(windows) && position.x <= -30_000 && position.y <= -30_000 {
        return;
    }
    let (saved, valid) = match mode {
        WindowMode::Main => (&state.main_position, &state.main_position_valid),
        WindowMode::Timer => (&state.timer_position, &state.timer_position_valid),
    };
    saved.store(pack_position(position), Ordering::SeqCst);
    valid.store(true, Ordering::SeqCst);
}
fn local_navigation_only(url: &tauri::Url) -> bool {
    let bundled = (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (url.scheme() == "http"
            && url.host_str() == Some("tauri.localhost")
            && url.port().is_none());
    let development = cfg!(debug_assertions)
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(5174);
    bundled || development
}

// Queue from setup or async paths. Its UI callback never acquires an operation lock.
#[cfg(windows)]
fn update_memory_policy(app: &AppHandle) {
    let state = app.state::<ShellState>();
    if state.memory_policy_pending.swap(true, Ordering::SeqCst) {
        return;
    }
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        state.memory_policy_pending.store(false, Ordering::SeqCst);
        return;
    };
    let callback_app = app.clone();
    if let Err(error) = window.with_webview(move |webview| {
        let state = callback_app.state::<ShellState>();
        state.memory_policy_pending.store(false, Ordering::SeqCst);
        if state.exiting.load(Ordering::SeqCst) {
            return;
        }
        let inactive =
            state.minimized.load(Ordering::SeqCst) || !state.focused.load(Ordering::SeqCst);
        let level = if inactive {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };
        // This supported hint preserves the JS context, scripts, and storage.
        let result = unsafe { webview.controller().CoreWebView2() }
            .and_then(|core| core.cast::<ICoreWebView2_19>())
            .and_then(|core| unsafe { core.SetMemoryUsageTargetLevel(level) });
        match result {
            Ok(()) => eprintln!(
                "WebView2 memory preference: main={}",
                if inactive { "Low" } else { "Normal" }
            ),
            Err(error) => eprintln!("Could not set main WebView2 memory preference: {error}"),
        }
    }) {
        state.memory_policy_pending.store(false, Ordering::SeqCst);
        eprintln!("Could not schedule main WebView2 memory preference: {error}");
    }
}
#[cfg(not(windows))]
fn update_memory_policy(_app: &AppHandle) {}

fn apply_window_mode(
    window: &WebviewWindow,
    state: &ShellState,
    target: WindowMode,
    pinned: bool,
    focus: bool,
    present: bool,
) -> Result<(), String> {
    native(window.set_fullscreen(false))?;
    native(window.unminimize())?;
    native(window.unmaximize())?;
    match target {
        WindowMode::Timer => {
            state.widget_layout_revision.store(0, Ordering::SeqCst);
            // Clear the main minimum before assigning the smaller widget size.
            native(window.set_min_size(None::<LogicalSize<f64>>))?;
            native(window.set_decorations(false))?;
            native(window.set_resizable(true))?;
            native(window.set_always_on_top(pinned))?;
            // Keep a taskbar recovery path for the undecorated widget as well.
            native(window.set_skip_taskbar(false))?;
            native(window.set_title("时迹 · 悬浮窗"))?;
            native(window.set_size(LogicalSize::new(160.0, 52.0)))?;
            let timer_size = native(window.inner_size())?;
            let position = if state.timer_position_valid.load(Ordering::SeqCst) {
                Some(window_motion::restored_timer_position(
                    unpack_position(state.timer_position.load(Ordering::SeqCst)),
                    unpack_size(state.timer_size.load(Ordering::SeqCst)).height,
                    timer_size.height,
                ))
            } else if state.main_position_valid.load(Ordering::SeqCst) {
                Some(unpack_position(state.main_position.load(Ordering::SeqCst)))
            } else {
                None
            };
            if let Some(position) = position {
                native(window.set_position(position))?;
            }
        }
        WindowMode::Main => {
            native(window.set_decorations(true))?;
            native(window.set_resizable(true))?;
            native(window.set_min_size(Some(LogicalSize::new(760.0, 640.0))))?;
            native(window.set_always_on_top(false))?;
            native(window.set_skip_taskbar(false))?;
            native(window.set_title("时迹"))?;
            let size = state.main_size.load(Ordering::SeqCst);
            if size == 0 {
                native(window.set_size(LogicalSize::new(1180.0, 850.0)))?;
            } else {
                native(window.set_size(unpack_size(size)))?;
            }
            if state.main_position_valid.load(Ordering::SeqCst) {
                native(
                    window
                        .set_position(unpack_position(state.main_position.load(Ordering::SeqCst))),
                )?;
            }
            if state.restore_main_maximized.load(Ordering::SeqCst) {
                native(window.maximize())?;
            }
            if state.main_immersive.load(Ordering::SeqCst) {
                native(window.set_fullscreen(true))?;
            }
        }
    }
    if present {
        native(window.show())?;
    }
    native(window.unminimize())?;
    if present && focus {
        native(window.set_focus())?;
    }
    // A getter drains preceding native setters while geometry events are suppressed.
    let size = native(window.inner_size())?;
    state
        .minimized
        .store(size.width == 0 && size.height == 0, Ordering::SeqCst);
    Ok(())
}

// All callers are async. UI event callbacks may only update atomics and spawn work.
fn switch_window_mode(app: &AppHandle, target: WindowMode, focus: bool) -> Result<(), String> {
    switch_window_mode_with_presentation(app, target, focus, false)
}

// UI切换时先在隐藏窗口内完成几何变化，系统恢复入口仍沿用立即显示路径。
fn switch_window_mode_with_presentation(
    app: &AppHandle,
    target: WindowMode,
    focus: bool,
    defer_presentation: bool,
) -> Result<(), String> {
    let probe_active = app.state::<probe::ProbeState>().active();
    let focus = focus && !probe_active;
    let state = app.state::<ShellState>();
    let pinned = state
        .timer_pinned
        .lock()
        .map_err(|error| error.to_string())?;
    if state.exiting.load(Ordering::SeqCst) {
        return Err("The app is exiting".into());
    }
    let current = WindowModeChange::from_packed(state.window_mode.load(Ordering::SeqCst));
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| "The main window is unavailable".to_string())?;
    window_motion::cancel_for_external(app, &window, *pinned)?;
    if current.mode == target {
        state.pending_presentation.store(0, Ordering::SeqCst);
        native(window.show())?;
        native(window.unminimize())?;
        if focus {
            native(window.set_focus())?;
        }
        let size = native(window.inner_size())?;
        state
            .minimized
            .store(size.width == 0 && size.height == 0, Ordering::SeqCst);
        update_memory_policy(app);
        return Ok(());
    }
    state.transitioning.store(true, Ordering::SeqCst);
    let transition = TransitionGuard(&state.transitioning);
    state.pending_presentation.store(0, Ordering::SeqCst);
    if current.mode == WindowMode::Main {
        // Unmaximize before recording normal bounds, including a minimized main.
        // Tao clears its maximized flag on SIZE_MINIMIZED. In that case retain
        // the last visible-state observation instead of overwriting it with false.
        if !state.minimized.load(Ordering::SeqCst) && !state.main_immersive.load(Ordering::SeqCst) {
            state
                .restore_main_maximized
                .store(native(window.is_maximized())?, Ordering::SeqCst);
        }
        native(window.set_fullscreen(false))?;
        native(window.unminimize())?;
        native(window.unmaximize())?;
        let size = native(window.inner_size())?;
        if size.width > 0 && size.height > 0 {
            state.main_size.store(pack_size(size), Ordering::SeqCst);
            save_position(&state, WindowMode::Main, native(window.outer_position())?);
        }
    } else {
        window_motion::save_timer_placement(&window, &state)?;
    }
    if defer_presentation {
        native(window.hide())?;
    }
    if let Err(error) =
        apply_window_mode(&window, &state, target, *pinned, focus, !defer_presentation)
    {
        eprintln!("Could not switch the native window mode: {error}");
        if let Err(restore_error) =
            apply_window_mode(&window, &state, current.mode, *pinned, !probe_active, true)
        {
            eprintln!("Could not restore the previous native window mode: {restore_error}");
        }
        return Err(error);
    }
    let changed = WindowModeChange {
        mode: target,
        revision: current.revision + 1,
    };
    state.window_mode.store(changed.packed(), Ordering::SeqCst);
    if defer_presentation {
        state.presentation_focus.store(focus, Ordering::SeqCst);
        state
            .pending_presentation
            .store(changed.packed() + 2, Ordering::SeqCst);
        let recovery = app.clone();
        // 前端加载失败时也保留恢复路径；旧恢复任务不能显示后来的窗口模式。
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1500));
            if let Err(error) = present_window_mode(&recovery, changed) {
                eprintln!("Could not recover window presentation: {error}");
            }
        });
    }
    drop(transition);
    native(window.emit("native-window-mode", changed))?;
    eprintln!(
        "Native window mode: {} (revision {})",
        if target == WindowMode::Timer {
            "timer"
        } else {
            "main"
        },
        changed.revision
    );
    update_memory_policy(app);
    Ok(())
}

#[tauri::command]
async fn native_open_timer(
    app: AppHandle,
    defer_presentation: Option<bool>,
) -> Result<WindowModeChange, String> {
    switch_window_mode_with_presentation(
        &app,
        WindowMode::Timer,
        false,
        defer_presentation.unwrap_or(false),
    )?;
    Ok(WindowModeChange::from_packed(
        app.state::<ShellState>().window_mode.load(Ordering::SeqCst),
    ))
}
#[tauri::command]
async fn native_open_main(
    app: AppHandle,
    defer_presentation: Option<bool>,
) -> Result<WindowModeChange, String> {
    switch_window_mode_with_presentation(
        &app,
        WindowMode::Main,
        true,
        defer_presentation.unwrap_or(false),
    )?;
    Ok(WindowModeChange::from_packed(
        app.state::<ShellState>().window_mode.load(Ordering::SeqCst),
    ))
}

// 只有当前模式的精确版本可以揭示已准备好的窗口，过期确认不能抢焦点。
fn present_window_mode(app: &AppHandle, requested: WindowModeChange) -> Result<bool, String> {
    let state = app.state::<ShellState>();
    let _lock = state
        .timer_pinned
        .lock()
        .map_err(|error| error.to_string())?;
    if state.exiting.load(Ordering::SeqCst)
        || state.window_mode.load(Ordering::SeqCst) != requested.packed()
    {
        return Ok(false);
    }
    if !presentation_matches(
        state.window_mode.load(Ordering::SeqCst),
        state.pending_presentation.load(Ordering::SeqCst),
        requested,
    ) {
        return Ok(true);
    }
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| "窗口暂时无法显示。".to_string())?;
    native(window.show())?;
    if state.presentation_focus.load(Ordering::SeqCst) {
        native(window.set_focus())?;
    }
    state.pending_presentation.store(0, Ordering::SeqCst);
    Ok(true)
}

// 模式和版本同时一致才允许显示待揭示的窗口，旧确认与旧恢复计时器均无效。
fn presentation_matches(current: u64, pending: u64, requested: WindowModeChange) -> bool {
    current == requested.packed() && pending == requested.packed() + 2
}

// 前端在目标布局落地后才确认显示，不在隐藏窗口内等待动画帧。
#[tauri::command]
async fn native_present_mode(app: AppHandle, mode: String, revision: u64) -> Result<bool, String> {
    if revision > (u64::MAX - 3) / 2 {
        return Err("窗口版本无效。".into());
    }
    let mode = match mode.as_str() {
        "main" => WindowMode::Main,
        "timer" => WindowMode::Timer,
        _ => return Err("窗口模式无效。".into()),
    };
    present_window_mode(&app, WindowModeChange { mode, revision })
}
#[tauri::command]
async fn native_set_pinned(app: AppHandle, pinned: bool) -> Result<(), String> {
    let state = app.state::<ShellState>();
    let mut saved = state
        .timer_pinned
        .lock()
        .map_err(|error| error.to_string())?;
    if state.exiting.load(Ordering::SeqCst) {
        return Err("The app is exiting".into());
    }
    if WindowModeChange::from_packed(state.window_mode.load(Ordering::SeqCst)).mode
        == WindowMode::Timer
    {
        let window = app
            .get_webview_window(MAIN_WINDOW)
            .ok_or_else(|| "The main window is unavailable".to_string())?;
        native(window.set_always_on_top(pinned))?;
    }
    *saved = pinned;
    Ok(())
}

// 沉浸只作用于主窗口，和模式切换共用锁，防止迟到的请求让小窗进入全屏。
#[tauri::command]
async fn native_set_immersive(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let state = app.state::<ShellState>();
    let _lock = state
        .timer_pinned
        .lock()
        .map_err(|error| error.to_string())?;
    if state.active_motion_token.load(Ordering::SeqCst) != 0 {
        return Ok(state.main_immersive.load(Ordering::SeqCst));
    }
    if state.exiting.load(Ordering::SeqCst)
        || WindowModeChange::from_packed(state.window_mode.load(Ordering::SeqCst)).mode
            != WindowMode::Main
    {
        return Ok(false);
    }
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| "主窗口暂时无法进入沉浸模式。".to_string())?;
    window_motion::set_immersive_direct(&app, &window, enabled)
}

// 只在小窗模式下应用内容尺寸，和模式切换共用锁，迟到的请求不能缩小主窗口。
#[tauri::command]
async fn native_set_widget_layout(
    app: AppHandle,
    width: f64,
    height: f64,
    expanded: bool,
    layout_revision: Option<u64>,
) -> Result<(), String> {
    if !width.is_finite()
        || !height.is_finite()
        || !(64.0..=16384.0).contains(&width)
        || !(36.0..=16384.0).contains(&height)
    {
        return Err("小窗尺寸无效。".into());
    }
    let state = app.state::<ShellState>();
    let _lock = state
        .timer_pinned
        .lock()
        .map_err(|error| error.to_string())?;
    if state.exiting.load(Ordering::SeqCst)
        || WindowModeChange::from_packed(state.window_mode.load(Ordering::SeqCst)).mode
            != WindowMode::Timer
    {
        return Ok(());
    }
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| "小窗暂时无法调整。".to_string())?;
    window_motion::apply_widget_layout(
        &app,
        &window,
        width,
        height,
        expanded,
        layout_revision.unwrap_or(0),
    )
}

// 小窗展开尺寸作为 WebView 下限；收起和悬停伸缩只裁切窗口，不再移动或重排网页。
#[tauri::command]
fn native_set_webview_floor(app: AppHandle, width: f64, height: f64, top: Option<bool>) -> Result<(), String> {
    if !width.is_finite() || !height.is_finite() || !(0.0..=16384.0).contains(&width) || !(0.0..=16384.0).contains(&height) {
        return Err("小窗尺寸无效。".into());
    }
    #[cfg(windows)]
    {
        let window = app
            .get_webview_window(MAIN_WINDOW)
            .ok_or_else(|| "小窗暂时无法调整。".to_string())?;
        let scale = window.scale_factor().map_err(|error| error.to_string())?;
        let top = top.unwrap_or(false);
        // 小窗下限与展开态的系统最小尺寸一致，展开到底时 WebView 恰好等于客户区。
        let (width, height) = if width <= 0.0 || height <= 0.0 { (0.0, 0.0) } else if top { (width, height) } else { (width.max(180.0), height.max(72.0)) };
        webview_anchor::set_floor(&window, (width * scale).round() as u32, (height * scale).round() as u32, top)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, width, height, top);
        Ok(())
    }
}

// 网页离开事件的坐标仍在卡片内时（窗口伸缩或光标经过其他子窗口），按真实光标位置确认是否离开。
#[tauri::command]
fn native_cursor_inside(app: AppHandle) -> Result<bool, String> {
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| "窗口暂时不可用。".to_string())?;
    #[cfg(windows)]
    {
        webview_anchor::cursor_inside(&window)
    }
    #[cfg(not(windows))]
    {
        let cursor = window.cursor_position().map_err(|error| error.to_string())?;
        let origin = window.inner_position().map_err(|error| error.to_string())?;
        let size = window.inner_size().map_err(|error| error.to_string())?;
        Ok(cursor.x >= f64::from(origin.x)
            && cursor.y >= f64::from(origin.y)
            && cursor.x < f64::from(origin.x) + f64::from(size.width)
            && cursor.y < f64::from(origin.y) + f64::from(size.height))
    }
}

#[cfg(test)]
mod window_handoff_tests;
#[tauri::command]
fn native_runtime_info(app: AppHandle) -> RuntimeInfo {
    let current =
        WindowModeChange::from_packed(app.state::<ShellState>().window_mode.load(Ordering::SeqCst));
    RuntimeInfo {
        app_version: app.package_info().version.to_string(),
        root_process_id: std::process::id(),
        mode: if app.state::<probe::ProbeState>().active() {
            "feasibility"
        } else {
            "native"
        },
        window_mode: current.mode,
        window_mode_revision: current.revision,
    }
}

pub fn run() {
    run_with_probe(None);
}

/// Runs the same bundled application with isolated storage and an internal native smoke test.
pub fn run_probe(output: PathBuf) {
    run_probe_for(output, 90);
}

pub fn run_probe_for(output: PathBuf, observe_seconds: u64) {
    run_probe_mode(output, observe_seconds, false);
}

/// Timer-only mode is a disposable diagnostic, not a full functional acceptance run.
pub fn run_probe_mode(output: PathBuf, observe_seconds: u64, minimal: bool) {
    run_with_probe(Some((output, observe_seconds, minimal)));
}

fn run_with_probe(output: Option<(PathBuf, u64, bool)>) {
    run_with_options(output, None);
}

/// Disposable real-IPC integration test; it has no access to the normal data directory.
pub fn run_business_probe(output: PathBuf) {
    run_with_options(None, Some(output));
}

fn run_with_options(output: Option<(PathBuf, u64, bool)>, business_output: Option<PathBuf>) {
    let probe_state =
        probe::ProbeState::new(output).expect("could not initialize resource probe output");
    let ordinary = !probe_state.active() && business_output.is_none();
    let shell_state = ShellState::default();
    if probe_state.minimal() {
        shell_state.window_mode.store(
            WindowModeChange {
                mode: WindowMode::Timer,
                revision: 0,
            }
            .packed(),
            Ordering::SeqCst,
        );
    }
    let mut app_builder = tauri::Builder::default();
    if ordinary {
        app_builder = app_builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = switch_window_mode(&app, WindowMode::Main, true) {
                    eprintln!("Could not restore existing timer: {error}");
                }
            });
        }));
    }
    app_builder
        .plugin(tauri_plugin_dialog::init())
        .manage(shell_state)
        .manage(probe_state)
        .manage(business_bridge::BusinessState::default())
        .manage(business_probe::BusinessProbe::new(business_output))
        .setup(|app| {
            let preview_probe = app.state::<probe::ProbeState>().active();
            let business_output = app.state::<business_probe::BusinessProbe>().output.clone();
            business_bridge::initialize(
                app.handle(),
                preview_probe,
                business_output
                    .as_ref()
                    .map(|p| p.join("daily-timer.sqlite3")),
            );
            // Exactly one WebView and HWND, created once. Never navigate on mode changes.
            let config = app
                .config()
                .app
                .windows
                .iter()
                .find(|config| config.label == MAIN_WINDOW)
                .ok_or_else(|| {
                    std::io::Error::new(
                        std::io::ErrorKind::NotFound,
                        "Missing main window configuration",
                    )
                })?;
            let mut builder = WebviewWindowBuilder::from_config(app.handle(), config)?
                .on_navigation(local_navigation_only)
                .on_new_window(|_, _| NewWindowResponse::Deny);
            if let Some(directory) = app.state::<probe::ProbeState>().data_directory() {
                builder = builder
                    .data_directory(directory)
                    .initialization_script("window.__DAILY_TIMER_RESOURCE_PROBE__ = true;")
                    .focused(false)
                    .focusable(false);
            }
            if let Some(directory) = &business_output {
                builder = builder
                    .data_directory(directory.join("webview-data"))
                    .initialization_script("window.__DAILY_TIMER_BUSINESS_PROBE__ = true;")
                    .focused(false)
                    .focusable(false);
            }
            let minimal = app.state::<probe::ProbeState>().minimal();
            if minimal {
                // Apply Timer geometry before creating/showing the sole native window.
                builder = builder
                    .initialization_script("window.__DAILY_TIMER_MINIMAL_PROBE__ = true;")
                    .min_inner_size(0.0, 0.0)
                    .inner_size(344.0, 176.0)
                    .decorations(false)
                    .resizable(false)
                    .always_on_top(true)
                    .skip_taskbar(false)
                    .title("时迹 · 最小计时诊断");
            }
            let window = builder.build()?;
            if !preview_probe {
                #[cfg(windows)]
                power_events::install(&window, app.handle()).map_err(std::io::Error::other)?;
            }
            #[cfg(windows)]
            if let Err(error) = webview_anchor::install(&window) {
                eprintln!("WebView anchor unavailable: {error}");
            }
            let state = app.state::<ShellState>();
            if app.state::<probe::ProbeState>().active() {
                state.focused.store(false, Ordering::SeqCst);
            }
            if !minimal {
                if let Ok(size) = window.inner_size() {
                    if size.width > 0 && size.height > 0 {
                        state.main_size.store(pack_size(size), Ordering::SeqCst);
                    }
                }
            }
            if let Ok(position) = window.outer_position() {
                save_position(
                    &state,
                    if minimal {
                        WindowMode::Timer
                    } else {
                        WindowMode::Main
                    },
                    position,
                );
            }
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                update_memory_policy(&handle);
            });
            probe::start(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            native_open_timer,
            native_open_main,
            native_present_mode,
            native_set_pinned,
            native_set_immersive,
            native_set_widget_layout,
            native_set_webview_floor,
            native_cursor_inside,
            window_motion::native_begin_motion,
            window_motion::native_step_motion,
            window_motion::native_finish_motion,
            native_runtime_info,
            probe::native_probe_report,
            business_bridge::backend_snapshot,
            business_bridge::backend_command,
            business_bridge::backend_export,
            business_bridge::backend_import,
            business_probe::business_probe_transfer,
            business_probe::business_probe_write_lock,
            business_probe::business_probe_failed_pause,
            business_probe::business_probe_finish,
        ])
        .on_window_event(|window, event| {
            if window.label() != MAIN_WINDOW {
                return;
            }
            let state = window.state::<ShellState>();
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let mode =
                        WindowModeChange::from_packed(state.window_mode.load(Ordering::SeqCst))
                            .mode;
                    let app = window.app_handle().clone();
                    if mode == WindowMode::Main {
                        business_bridge::request_exit(app);
                    } else {
                        tauri::async_runtime::spawn(async move {
                            if let Err(error) = switch_window_mode(&app, WindowMode::Main, true) {
                                eprintln!(
                                    "Could not return to main after closing the timer: {error}"
                                );
                            }
                        });
                    }
                }
                WindowEvent::Focused(focused) => {
                    if state.focused.swap(*focused, Ordering::SeqCst) != *focused {
                        let app = window.app_handle().clone();
                        tauri::async_runtime::spawn(async move {
                            update_memory_policy(&app);
                        });
                    }
                }
                WindowEvent::Resized(size) => {
                    // Minimize stays in the current mode and remains recoverable from
                    // the taskbar. Never save its zero client size as visible bounds.
                    let minimized = size.width == 0 && size.height == 0;
                    let was_minimized = state.minimized.swap(minimized, Ordering::SeqCst);
                    let transitioning = state.transitioning.load(Ordering::SeqCst);
                    let mode =
                        WindowModeChange::from_packed(state.window_mode.load(Ordering::SeqCst))
                            .mode;
                    if !transitioning
                        && !minimized
                        && mode == WindowMode::Main
                        && !state.main_immersive.load(Ordering::SeqCst)
                    {
                        state.main_size.store(pack_size(*size), Ordering::SeqCst);
                        let app = window.app_handle().clone();
                        tauri::async_runtime::spawn(async move {
                            let state = app.state::<ShellState>();
                            let _window_operation = match state.timer_pinned.lock() {
                                Ok(guard) => guard,
                                Err(error) => {
                                    eprintln!("Could not observe the main window state: {error}");
                                    return;
                                }
                            };
                            let visible_main = || {
                                !state.minimized.load(Ordering::SeqCst)
                                    && !state.transitioning.load(Ordering::SeqCst)
                                    && !state.main_immersive.load(Ordering::SeqCst)
                                    && WindowModeChange::from_packed(
                                        state.window_mode.load(Ordering::SeqCst),
                                    )
                                    .mode
                                        == WindowMode::Main
                            };
                            if !visible_main() {
                                return;
                            }
                            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                                if let Ok(maximized) = window.is_maximized() {
                                    if visible_main() {
                                        state
                                            .restore_main_maximized
                                            .store(maximized, Ordering::SeqCst);
                                    }
                                }
                            }
                        });
                    }
                    if was_minimized != minimized {
                        let app = window.app_handle().clone();
                        tauri::async_runtime::spawn(async move {
                            update_memory_policy(&app);
                        });
                    }
                }
                WindowEvent::Moved(position) => {
                    if !state.transitioning.load(Ordering::SeqCst)
                        && !state.minimized.load(Ordering::SeqCst)
                    {
                        let mode =
                            WindowModeChange::from_packed(state.window_mode.load(Ordering::SeqCst))
                                .mode;
                        if mode == WindowMode::Main && state.main_immersive.load(Ordering::SeqCst) {
                            return;
                        }
                        save_position(&state, mode, *position);
                    }
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build the timer application")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                let state = app.state::<ShellState>();
                if !app.state::<probe::ProbeState>().active()
                    && !state.exit_ready.load(Ordering::SeqCst)
                {
                    api.prevent_exit();
                    business_bridge::request_exit(app.clone());
                }
            }
        });
}
