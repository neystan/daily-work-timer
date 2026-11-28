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
    restore_main_maximized: AtomicBool,
    main_immersive: AtomicBool,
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
            restore_main_maximized: AtomicBool::new(false),
            main_immersive: AtomicBool::new(false),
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
) -> Result<(), String> {
    native(window.set_fullscreen(false))?;
    native(window.unminimize())?;
    native(window.unmaximize())?;
    match target {
        WindowMode::Timer => {
            // Clear the main minimum before assigning the smaller widget size.
            native(window.set_min_size(None::<LogicalSize<f64>>))?;
            native(window.set_decorations(false))?;
            native(window.set_resizable(true))?;
            native(window.set_always_on_top(pinned))?;
            // Keep a taskbar recovery path for the undecorated widget as well.
            native(window.set_skip_taskbar(false))?;
            native(window.set_title("时迹 · 悬浮窗"))?;
            native(window.set_size(LogicalSize::new(160.0, 52.0)))?;
            let position = if state.timer_position_valid.load(Ordering::SeqCst) {
                Some(state.timer_position.load(Ordering::SeqCst))
            } else if state.main_position_valid.load(Ordering::SeqCst) {
                Some(state.main_position.load(Ordering::SeqCst))
            } else {
                None
            };
            if let Some(position) = position {
                native(window.set_position(unpack_position(position)))?;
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
    native(window.show())?;
    native(window.unminimize())?;
    if focus {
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
    if current.mode == target {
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
        save_position(&state, WindowMode::Timer, native(window.outer_position())?);
    }
    if let Err(error) = apply_window_mode(&window, &state, target, *pinned, focus) {
        eprintln!("Could not switch the native window mode: {error}");
        if let Err(restore_error) =
            apply_window_mode(&window, &state, current.mode, *pinned, !probe_active)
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
async fn native_open_timer(app: AppHandle) -> Result<(), String> {
    switch_window_mode(&app, WindowMode::Timer, false)
}
#[tauri::command]
async fn native_open_main(app: AppHandle) -> Result<(), String> {
    switch_window_mode(&app, WindowMode::Main, true)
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
    if state.exiting.load(Ordering::SeqCst)
        || WindowModeChange::from_packed(state.window_mode.load(Ordering::SeqCst)).mode
            != WindowMode::Main
    {
        return Ok(false);
    }
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| "主窗口暂时无法进入沉浸模式。".to_string())?;
    let previous = state.main_immersive.load(Ordering::SeqCst);
    if previous == enabled {
        return Ok(enabled);
    }
    state.transitioning.store(true, Ordering::SeqCst);
    let _transition = TransitionGuard(&state.transitioning);
    if enabled {
        state
            .restore_main_maximized
            .store(native(window.is_maximized())?, Ordering::SeqCst);
    }
    state.main_immersive.store(enabled, Ordering::SeqCst);
    if let Err(error) = window.set_fullscreen(enabled) {
        state.main_immersive.store(previous, Ordering::SeqCst);
        return Err(error.to_string());
    }
    // 读取尺寸等待此前设置完成，几何事件不覆盖普通窗口的恢复信息。
    let _ = native(window.inner_size())?;
    Ok(enabled)
}

// 只在小窗模式下应用内容尺寸，和模式切换共用锁，迟到的请求不能缩小主窗口。
#[tauri::command]
async fn native_set_widget_layout(
    app: AppHandle,
    width: f64,
    height: f64,
    expanded: bool,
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
    let scale = native(window.scale_factor())?;
    let old_size = native(window.inner_size())?;
    let old_position = native(window.outer_position())?;
    let minimum = if expanded {
        LogicalSize::new(180.0, 72.0)
    } else {
        LogicalSize::new(64.0, 36.0)
    };
    let size = LogicalSize::new(width.max(minimum.width), height.max(minimum.height));
    // 系统拉伸后的尺寸已匹配时只更新下限，避免 resize 事件再触发同一轮设置。
    if (old_size.width as f64 / scale - size.width).abs() < 0.8
        && (old_size.height as f64 / scale - size.height).abs() < 0.8
    {
        return native(window.set_min_size(Some(minimum)));
    }
    native(window.set_min_size(None::<LogicalSize<f64>>))?;
    native(window.set_size(size))?;
    native(window.set_min_size(Some(minimum)))?;
    // 展开与收起共用中心，鼠标不会因窗口边缘位移反复触发悬停。
    native(window.set_position(PhysicalPosition::new(
        old_position.x + ((old_size.width as f64 - size.width * scale) / 2.0).round() as i32,
        old_position.y + ((old_size.height as f64 - size.height * scale) / 2.0).round() as i32,
    )))?;
    Ok(())
}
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
            native_set_pinned,
            native_set_immersive,
            native_set_widget_layout,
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
