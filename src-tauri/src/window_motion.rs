//! 单窗口有限几何过渡；前端只提交同一条时间线的进度，不重建 WebView。
use super::*;
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MotionRect {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(Clone, Copy)]
pub(super) struct NativeMotion {
    token: u64,
    source: WindowModeChange,
    target: WindowMode,
    previous_immersive: bool,
    immersive: bool,
    maximized: bool,
    from: MotionRect,
    to: MotionRect,
    progress: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MotionPlan {
    token: u64,
    from: MotionRect,
    to: MotionRect,
    scale_factor: f64,
}

#[derive(Serialize)]
pub(super) struct MotionResult {
    mode: WindowMode,
    revision: u64,
    immersive: bool,
}

/** 从当前客户区取得屏幕坐标，避免标题栏和缩放比例混入界面尺寸。 */
fn client_rect(window: &WebviewWindow) -> Result<MotionRect, String> {
    let position = native(window.inner_position())?;
    let size = native(window.inner_size())?;
    Ok(MotionRect {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    })
}

/** 对整条轨迹使用同一进度；取整仅发生在最终物理像素上。 */
fn interpolate(from: MotionRect, to: MotionRect, progress: f64) -> MotionRect {
    let progress = progress.clamp(0.0, 1.0);
    let lerp = |a: f64, b: f64| a + (b - a) * progress;
    MotionRect {
        x: lerp(f64::from(from.x), f64::from(to.x)).round() as i32,
        y: lerp(f64::from(from.y), f64::from(to.y)).round() as i32,
        width: lerp(f64::from(from.width), f64::from(to.width))
            .round()
            .max(1.0) as u32,
        height: lerp(f64::from(from.height), f64::from(to.height))
            .round()
            .max(1.0) as u32,
    }
}

/** 每帧必须仍属于原模式、原令牌且进度不倒退，系统恢复会使旧轨迹失效。 */
fn accepts_progress(
    motion: NativeMotion,
    token: u64,
    active: u64,
    current: u64,
    progress: f64,
) -> bool {
    motion.token == token
        && active == token
        && current == motion.source.packed()
        && progress.is_finite()
        && (motion.progress..=1.0).contains(&progress)
}

/** 只有主窗与小窗交接才增加模式版本，单纯全屏变化沿用原版本。 */
fn committed_change(source: WindowModeChange, target: WindowMode) -> WindowModeChange {
    WindowModeChange {
        mode: target,
        revision: source.revision + u64::from(target != source.mode),
    }
}

/** 窗口可完整显示时只作必要让位；超出工作区的尺寸固定到工作区起点。 */
fn clamp_rect(rect: MotionRect, work: MotionRect) -> MotionRect {
    let max_x = i64::from(work.x) + i64::from(work.width.saturating_sub(rect.width));
    let max_y = i64::from(work.y) + i64::from(work.height.saturating_sub(rect.height));
    MotionRect {
        x: i64::from(rect.x).clamp(i64::from(work.x), max_x) as i32,
        y: i64::from(rect.y).clamp(i64::from(work.y), max_y) as i32,
        ..rect
    }
}

/** 依据目标所在屏幕选择工作区，保留负坐标多显示器上的小窗位置。 */
fn monitor_rect(
    window: &WebviewWindow,
    rect: MotionRect,
    full: bool,
) -> Result<MotionRect, String> {
    let monitors = native(window.available_monitors())?;
    let center_x = i64::from(rect.x) + i64::from(rect.width) / 2;
    let center_y = i64::from(rect.y) + i64::from(rect.height) / 2;
    let selected = monitors
        .iter()
        .find(|monitor| {
            let p = monitor.position();
            let s = monitor.size();
            center_x >= i64::from(p.x)
                && center_x < i64::from(p.x) + i64::from(s.width)
                && center_y >= i64::from(p.y)
                && center_y < i64::from(p.y) + i64::from(s.height)
        })
        .cloned()
        .or(native(window.current_monitor())?)
        .ok_or_else(|| "无法读取显示器范围。".to_string())?;
    if full {
        Ok(MotionRect {
            x: selected.position().x,
            y: selected.position().y,
            width: selected.size().width,
            height: selected.size().height,
        })
    } else {
        let work = selected.work_area();
        Ok(MotionRect {
            x: work.position.x,
            y: work.position.y,
            width: work.size.width,
            height: work.size.height,
        })
    }
}

/** 保持左下角不动；悬停增大仅向上、右展开，屏幕边缘才整体让位。 */
pub(super) fn widget_rect(
    position: PhysicalPosition<i32>,
    old_size: PhysicalSize<u32>,
    size: PhysicalSize<u32>,
    work: MotionRect,
) -> MotionRect {
    clamp_rect(
        MotionRect {
            x: position.x,
            y: position
                .y
                .saturating_add(old_size.height as i32)
                .saturating_sub(size.height as i32),
            width: size.width,
            height: size.height,
        },
        work,
    )
}

/** 返回小窗时按离开前的物理高度补偿纵坐标，展开态离开也能保留数字基线。 */
pub(super) fn restored_timer_position(
    position: PhysicalPosition<i32>,
    saved_height: u32,
    target_height: u32,
) -> PhysicalPosition<i32> {
    if saved_height == 0 {
        return position;
    }
    PhysicalPosition::new(
        position.x,
        position
            .y
            .saturating_add(saved_height as i32)
            .saturating_sub(target_height as i32),
    )
}

/** 离开小窗前一起保存当前位置和实际尺寸，不把展开态顶边误作收起态顶边。 */
pub(super) fn save_timer_placement(
    window: &WebviewWindow,
    state: &ShellState,
) -> Result<(), String> {
    let size = native(window.inner_size())?;
    if size.width == 0 || size.height == 0 {
        return Ok(());
    }
    save_position(state, WindowMode::Timer, native(window.outer_position())?);
    state.timer_size.store(pack_size(size), Ordering::SeqCst);
    Ok(())
}

/** 悬停每批只保存一次左下角；原生尺寸与位置在同一帧落地。 */
pub(super) fn apply_widget_layout(
    app: &AppHandle,
    window: &WebviewWindow,
    width: f64,
    height: f64,
    expanded: bool,
    revision: u64,
) -> Result<(), String> {
    let state = app.state::<ShellState>();
    if state.active_motion_token.load(Ordering::SeqCst) != 0 {
        return Ok(());
    }
    let scale = native(window.scale_factor())?;
    let old_size = native(window.inner_size())?;
    let old_position = native(window.inner_position())?;
    if revision == 0 || state.widget_layout_revision.load(Ordering::SeqCst) != revision {
        state.widget_layout_bottom.store(
            pack_position(PhysicalPosition::new(
                old_position.x,
                old_position.y.saturating_add(old_size.height as i32),
            )),
            Ordering::SeqCst,
        );
        state
            .widget_layout_revision
            .store(revision, Ordering::SeqCst);
    }
    let minimum = if expanded {
        LogicalSize::new(180.0, 72.0)
    } else {
        LogicalSize::new(64.0, 36.0)
    };
    let size = PhysicalSize::new(
        (width.max(minimum.width) * scale).round() as u32,
        (height.max(minimum.height) * scale).round() as u32,
    );
    let anchor = unpack_position(state.widget_layout_bottom.load(Ordering::SeqCst));
    let target = MotionRect {
        x: anchor.x,
        y: anchor.y.saturating_sub(size.height as i32),
        width: size.width,
        height: size.height,
    };
    let rect = widget_rect(
        PhysicalPosition::new(anchor.x, anchor.y.saturating_sub(old_size.height as i32)),
        old_size,
        size,
        monitor_rect(window, target, false)?,
    );
    if old_size == size && old_position.x == rect.x && old_position.y == rect.y {
        return native(window.set_min_size(Some(minimum)));
    }
    native(window.set_min_size(None::<LogicalSize<f64>>))?;
    let _ = native(window.inner_size())?;
    apply_rect(app, window, rect, None)?;
    native(window.set_min_size(Some(minimum)))
}

/** 在同一次系统调用中改变位置和尺寸，返回实际客户区以供同帧界面布局使用。 */
pub(super) fn apply_rect(
    app: &AppHandle,
    window: &WebviewWindow,
    rect: MotionRect,
    token: Option<u64>,
) -> Result<Option<MotionRect>, String> {
    apply_rect_after(app, window, rect, token, None)
}

/** 窗口样式切换，在落定客户区之前于同一主线程任务内执行。 */
type Restyle = Box<dyn FnOnce(&WebviewWindow) -> Result<(), String> + Send>;

/**
 * 先切换标题栏或全屏状态，再立即落定客户区；两步之间不让出主线程，
 * 系统来不及合成"标题栏已变、尺寸未校正"的中间画面。
 */
fn apply_rect_after(
    app: &AppHandle,
    window: &WebviewWindow,
    rect: MotionRect,
    token: Option<u64>,
    restyle: Option<Restyle>,
) -> Result<Option<MotionRect>, String> {
    #[cfg(windows)]
    {
        let hwnd = native(window.hwnd())?.0 as usize;
        let app = app.clone();
        let target = window.clone();
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        native(window.run_on_main_thread(move || {
            let state = app.state::<ShellState>();
            let valid = match token {
                Some(token) => state.active_motion_token.load(Ordering::SeqCst) == token,
                None => {
                    state.active_motion_token.load(Ordering::SeqCst) == 0
                        && WindowModeChange::from_packed(state.window_mode.load(Ordering::SeqCst))
                            .mode
                            == WindowMode::Timer
                }
            };
            let result = if valid && !state.exiting.load(Ordering::SeqCst) {
                // 小窗悬停只移动窗口边界，网页容器在 WM_WINDOWPOSCHANGED 里补偿回原位；
                // 先等系统完成本帧合成，移动和补偿都落在下一帧之前，合成器看不到两者之间的状态。
                if token.is_none() {
                    win32::flush();
                }
                // 主线程上的窗口设置会直接执行，返回时样式已经生效，可立即按新边距计算外框。
                restyle
                    .map_or(Ok(()), |restyle| restyle(&target))
                    .and_then(|()| win32::apply(hwnd, rect).map(Some))
            } else {
                Ok(None)
            };
            let _ = send.send(result);
        }))?;
        receive
            .recv_timeout(Duration::from_secs(2))
            .map_err(|_| "窗口尺寸更新暂未完成。".to_string())?
    }
    #[cfg(not(windows))]
    {
        let state = app.state::<ShellState>();
        if token.is_some_and(|token| state.active_motion_token.load(Ordering::SeqCst) != token) {
            return Ok(None);
        }
        if let Some(restyle) = restyle {
            restyle(window)?;
        }
        native(window.set_size(PhysicalSize::new(rect.width, rect.height)))?;
        native(window.set_position(PhysicalPosition::new(rect.x, rect.y)))?;
        client_rect(window).map(Some)
    }
}

/** 保存正常窗口的恢复位置；最大化窗口直接读取系统保存值，不先显露恢复过程。 */
fn save_main_placement(
    window: &WebviewWindow,
    state: &ShellState,
    from: MotionRect,
    maximized: bool,
    immersive: bool,
) -> Result<(), String> {
    if immersive {
        return Ok(());
    }
    state
        .restore_main_maximized
        .store(maximized, Ordering::SeqCst);
    let normal = if maximized {
        #[cfg(windows)]
        {
            let work = monitor_rect(window, from, false)?;
            let full = monitor_rect(window, from, true)?;
            win32::normal_rect(
                native(window.hwnd())?.0 as usize,
                from,
                PhysicalPosition::new(work.x - full.x, work.y - full.y),
            )?
        }
        #[cfg(not(windows))]
        {
            state
                .main_client_rect
                .lock()
                .map_err(|error| error.to_string())?
                .unwrap_or(from)
        }
    } else {
        from
    };
    *state
        .main_client_rect
        .lock()
        .map_err(|error| error.to_string())? = Some(normal);
    state.main_size.store(
        pack_size(PhysicalSize::new(normal.width, normal.height)),
        Ordering::SeqCst,
    );
    let outer = native(window.outer_position())?;
    let inner = native(window.inner_position())?;
    save_position(
        state,
        WindowMode::Main,
        PhysicalPosition::new(
            normal.x - (inner.x - outer.x),
            normal.y - (inner.y - outer.y),
        ),
    );
    Ok(())
}

/** 系统恢复入口沿用即时全屏切换，同时使用保存的正常客户区恢复大小。 */
pub(super) fn set_immersive_direct(
    app: &AppHandle,
    window: &WebviewWindow,
    enabled: bool,
) -> Result<bool, String> {
    let state = app.state::<ShellState>();
    let previous = state.main_immersive.load(Ordering::SeqCst);
    if previous == enabled {
        return Ok(enabled);
    }
    if enabled {
        save_main_placement(
            window,
            &state,
            client_rect(window)?,
            native(window.is_maximized())?,
            previous,
        )?;
    }
    state.transitioning.store(true, Ordering::SeqCst);
    let _transition = TransitionGuard(&state.transitioning);
    state.main_immersive.store(enabled, Ordering::SeqCst);
    let operation = (|| {
        native(window.set_fullscreen(enabled))?;
        let _ = native(window.inner_size())?;
        if !enabled {
            native(window.set_decorations(true))?;
            let _ = native(window.inner_size())?;
            let saved = *state
                .main_client_rect
                .lock()
                .map_err(|error| error.to_string())?;
            if state.restore_main_maximized.load(Ordering::SeqCst) {
                native(window.maximize())?;
                let _ = native(window.inner_size())?;
                #[cfg(windows)]
                if let Some(saved) = saved {
                    win32::restore_normal(window, saved)?;
                }
            } else if let Some(saved) = saved {
                apply_rect(app, window, saved, Some(0))?;
            }
        }
        Ok::<(), String>(())
    })();
    if let Err(error) = operation {
        state.main_immersive.store(previous, Ordering::SeqCst);
        return Err(error);
    }
    Ok(enabled)
}

/** 从稳定源状态开始，暂时统一为无边框窗口，真实窗口始终可见。 */
#[tauri::command]
pub(super) async fn native_begin_motion(
    app: AppHandle,
    target: String,
    widget_width: Option<f64>,
    widget_height: Option<f64>,
) -> Result<MotionPlan, String> {
    let state = app.state::<ShellState>();
    let pinned = state
        .timer_pinned
        .lock()
        .map_err(|error| error.to_string())?;
    if state.exiting.load(Ordering::SeqCst) {
        return Err("程序正在退出。".into());
    }
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| "窗口暂时无法切换。".to_string())?;
    cancel_for_external(&app, &window, *pinned)?;
    let source = WindowModeChange::from_packed(state.window_mode.load(Ordering::SeqCst));
    let previous_immersive = state.main_immersive.load(Ordering::SeqCst);
    let (mode, immersive) = match target.as_str() {
        "main" => (WindowMode::Main, previous_immersive),
        "timer" => (WindowMode::Timer, previous_immersive),
        "immersive" if source.mode == WindowMode::Main => (WindowMode::Main, true),
        "windowed" if source.mode == WindowMode::Main => (WindowMode::Main, false),
        _ => return Err("窗口切换目标无效。".into()),
    };
    let from = client_rect(&window)?;
    let scale = native(window.scale_factor())?;
    let maximized = native(window.is_maximized())?;
    if source.mode == WindowMode::Main {
        save_main_placement(&window, &state, from, maximized, previous_immersive)?;
    } else {
        save_timer_placement(&window, &state)?;
    }
    let main_anchor = if source.mode == WindowMode::Timer {
        state
            .main_client_rect
            .lock()
            .map_err(|error| error.to_string())?
            .unwrap_or(from)
    } else {
        from
    };
    let to = if mode == WindowMode::Timer {
        let width = widget_width.unwrap_or(140.0);
        let height = widget_height.unwrap_or(48.0);
        if !width.is_finite()
            || !height.is_finite()
            || !(64.0..=16384.0).contains(&width)
            || !(36.0..=16384.0).contains(&height)
        {
            return Err("小窗尺寸无效。".into());
        }
        let target_height = (height * scale).round() as u32;
        let position = if state.timer_position_valid.load(Ordering::SeqCst) {
            restored_timer_position(
                unpack_position(state.timer_position.load(Ordering::SeqCst)),
                unpack_size(state.timer_size.load(Ordering::SeqCst)).height,
                target_height,
            )
        } else {
            PhysicalPosition::new(from.x, from.y)
        };
        let rect = MotionRect {
            x: position.x,
            y: position.y,
            width: (width * scale).round() as u32,
            height: target_height,
        };
        clamp_rect(rect, monitor_rect(&window, rect, false)?)
    } else if immersive {
        monitor_rect(&window, main_anchor, true)?
    } else if state.restore_main_maximized.load(Ordering::SeqCst) {
        let work = monitor_rect(&window, main_anchor, false)?;
        #[cfg(windows)]
        {
            win32::maximized_client(native(window.hwnd())?.0 as usize, work)?
        }
        #[cfg(not(windows))]
        {
            work
        }
    } else {
        state
            .main_client_rect
            .lock()
            .map_err(|error| error.to_string())?
            .unwrap_or(from)
    };
    let token = state.motion_sequence.fetch_add(1, Ordering::SeqCst) + 1;
    let motion = NativeMotion {
        token,
        source,
        target: mode,
        previous_immersive,
        immersive,
        maximized,
        from,
        to,
        progress: 0.0,
    };
    *state.motion.lock().map_err(|error| error.to_string())? = Some(motion);
    state.active_motion_token.store(token, Ordering::SeqCst);
    state.transitioning.store(true, Ordering::SeqCst);
    state.pending_presentation.store(0, Ordering::SeqCst);
    let preparation = (|| {
        #[cfg(windows)]
        win32::transitions(&window, true)?;
        native(window.set_min_size(None::<LogicalSize<f64>>))?;
        native(window.unminimize())?;
        // 退出全屏、取消最大化、去掉标题栏与回到来源客户区在同一主线程任务内完成；
        // 期间网页钉在原屏幕位置，系统样式切换的中间客户区不带着画面跳动。
        #[cfg(windows)]
        let _pinned = PinnedWebview::new(&window);
        apply_rect_after(
            &app,
            &window,
            from,
            Some(token),
            Some(Box::new(|window: &WebviewWindow| {
                native(window.set_fullscreen(false))?;
                native(window.unmaximize())?;
                native(window.set_decorations(false))
            })),
        )?;
        Ok::<(), String>(())
    })();
    if let Err(error) = preparation {
        let _ = finish_locked(&app, &window, *pinned, token, true);
        return Err(error);
    }
    let recovery = app.clone();
    // 仅有界兜底一次；前端热更新或失败不能把窗口永久留在过渡尺寸。
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(4));
        let state = recovery.state::<ShellState>();
        if state.active_motion_token.load(Ordering::SeqCst) != token {
            return;
        }
        let Ok(pinned) = state.timer_pinned.lock() else {
            return;
        };
        if let Some(window) = recovery.get_webview_window(MAIN_WINDOW) {
            let _ = finish_locked(&recovery, &window, *pinned, token, true);
        }
    });
    Ok(MotionPlan {
        token,
        from,
        to,
        scale_factor: scale,
    })
}

/** 过期或反向进度不能修改新窗口；前端提供已经过缓动计算的单调进度。 */
#[tauri::command]
pub(super) async fn native_step_motion(
    app: AppHandle,
    token: u64,
    progress: f64,
) -> Result<Option<MotionRect>, String> {
    if !progress.is_finite() || !(0.0..=1.0).contains(&progress) {
        return Err("窗口过渡进度无效。".into());
    }
    let state = app.state::<ShellState>();
    let _lock = state
        .timer_pinned
        .lock()
        .map_err(|error| error.to_string())?;
    let motion = {
        let mut saved = state.motion.lock().map_err(|error| error.to_string())?;
        let Some(motion) = saved.as_mut().filter(|motion| motion.token == token) else {
            return Ok(None);
        };
        if !accepts_progress(
            *motion,
            token,
            state.active_motion_token.load(Ordering::SeqCst),
            state.window_mode.load(Ordering::SeqCst),
            progress,
        ) {
            return Ok(None);
        }
        motion.progress = progress;
        *motion
    };
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| "窗口暂时无法调整。".to_string())?;
    apply_rect(
        &app,
        &window,
        interpolate(motion.from, motion.to, progress),
        Some(token),
    )
}

/** 作用域内把 WebView 钉在当前屏幕位置，离开作用域（含出错返回）时解除。 */
#[cfg(windows)]
struct PinnedWebview<'a>(&'a WebviewWindow);

#[cfg(windows)]
impl<'a> PinnedWebview<'a> {
    fn new(window: &'a WebviewWindow) -> Self {
        crate::webview_anchor::pin();
        Self(window)
    }
}

#[cfg(windows)]
impl Drop for PinnedWebview<'_> {
    fn drop(&mut self) {
        let _ = crate::webview_anchor::unpin(self.0);
    }
}

/** 将稳定目标交回原生窗口管理；只在末帧恢复装饰、最大化和系统全屏。 */
fn finish_locked(
    app: &AppHandle,
    window: &WebviewWindow,
    pinned: bool,
    token: u64,
    cancel: bool,
) -> Result<Option<MotionResult>, String> {
    let state = app.state::<ShellState>();
    let motion = {
        let mut slot = state.motion.lock().map_err(|error| error.to_string())?;
        if slot.as_ref().is_none_or(|motion| motion.token != token)
            || state.active_motion_token.load(Ordering::SeqCst) != token
        {
            return Ok(None);
        }
        slot.take().unwrap()
    };
    let target = if cancel {
        motion.source.mode
    } else {
        motion.target
    };
    let immersive = if cancel {
        motion.previous_immersive
    } else {
        motion.immersive
    };
    let rect = if cancel { motion.from } else { motion.to };
    let finalize = (|| {
        apply_rect(app, window, rect, Some(token))?;
        // 终点矩形已落定：此后恢复标题栏、提交全屏或最大化的中间客户区都不应移动网页。
        #[cfg(windows)]
        let _pinned = PinnedWebview::new(window);
        // 全屏终点保持无标题栏，避免提交系统全屏之前短暂亮出装饰区；恢复标题栏与校正客户区同任务完成。
        let decorated = target == WindowMode::Main && !immersive;
        apply_rect_after(
            app,
            window,
            rect,
            Some(token),
            Some(Box::new(move |window: &WebviewWindow| {
                native(window.set_decorations(decorated))
            })),
        )?;
        native(window.set_resizable(true))?;
        native(window.set_always_on_top(target == WindowMode::Timer && pinned))?;
        native(window.set_skip_taskbar(false))?;
        native(window.set_title(if target == WindowMode::Timer {
            "时迹 · 悬浮窗"
        } else {
            "时迹"
        }))?;
        if target == WindowMode::Main {
            native(window.set_min_size(Some(LogicalSize::new(760.0, 640.0))))?;
            if immersive {
                native(window.set_fullscreen(true))?;
            } else if if cancel {
                motion.maximized
            } else {
                state.restore_main_maximized.load(Ordering::SeqCst)
            } {
                native(window.maximize())?;
                let _ = native(window.inner_size())?;
                #[cfg(windows)]
                if let Some(saved) = *state
                    .main_client_rect
                    .lock()
                    .map_err(|error| error.to_string())?
                {
                    win32::restore_normal(window, saved)?;
                }
            }
        } else {
            state.widget_layout_revision.store(0, Ordering::SeqCst);
            native(window.set_min_size(Some(LogicalSize::new(64.0, 36.0))))?;
        }
        let _ = native(window.inner_size())?;
        if target == WindowMode::Main && !app.state::<probe::ProbeState>().active() {
            native(window.set_focus())?;
        }
        Ok::<(), String>(())
    })();
    state.active_motion_token.store(0, Ordering::SeqCst);
    #[cfg(windows)]
    let _ = win32::transitions(window, false);
    if let Err(error) = finalize {
        state
            .main_immersive
            .store(motion.previous_immersive, Ordering::SeqCst);
        let _ = apply_window_mode(window, &state, motion.source.mode, pinned, false, true);
        state.transitioning.store(false, Ordering::SeqCst);
        return Err(error);
    }
    state.main_immersive.store(immersive, Ordering::SeqCst);
    let changed = committed_change(motion.source, target);
    state.window_mode.store(changed.packed(), Ordering::SeqCst);
    state.transitioning.store(false, Ordering::SeqCst);
    if target != motion.source.mode {
        // 命令返回值仍是交接依据，事件发送失败不能把已落地的模式伪报为失败。
        if let Err(error) = window.emit("native-window-mode", changed) {
            eprintln!("Could not announce the completed window motion: {error}");
        }
    }
    update_memory_policy(app);
    Ok(Some(MotionResult {
        mode: target,
        revision: changed.revision,
        immersive,
    }))
}

/** 完成与取消都绑定同一令牌；失效的完成回复不会覆盖后续窗口模式。 */
#[tauri::command]
pub(super) async fn native_finish_motion(
    app: AppHandle,
    token: u64,
    cancel: Option<bool>,
) -> Result<Option<MotionResult>, String> {
    let state = app.state::<ShellState>();
    let pinned = state
        .timer_pinned
        .lock()
        .map_err(|error| error.to_string())?;
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| "窗口暂时无法恢复。".to_string())?;
    finish_locked(&app, &window, *pinned, token, cancel.unwrap_or(false))
}

/** 托盘和任务栏恢复先终止前端动画，随后保留原来的直接恢复行为。 */
pub(super) fn cancel_for_external(
    app: &AppHandle,
    window: &WebviewWindow,
    pinned: bool,
) -> Result<(), String> {
    let token = app
        .state::<ShellState>()
        .active_motion_token
        .load(Ordering::SeqCst);
    if token != 0 {
        finish_locked(app, window, pinned, token, true)?;
    }
    Ok(())
}

#[cfg(windows)]
mod win32 {
    use super::*;
    use std::ffi::c_void;
    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }
    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct Point {
        x: i32,
        y: i32,
    }
    #[repr(C)]
    #[derive(Default)]
    struct Placement {
        length: u32,
        flags: u32,
        show: u32,
        min: Point,
        max: Point,
        normal: Rect,
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn SetWindowPos(
            hwnd: *mut c_void,
            after: *mut c_void,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
            flags: u32,
        ) -> i32;
        fn GetClientRect(hwnd: *mut c_void, rect: *mut Rect) -> i32;
        fn GetWindowRect(hwnd: *mut c_void, rect: *mut Rect) -> i32;
        fn ClientToScreen(hwnd: *mut c_void, point: *mut Point) -> i32;
        fn GetWindowPlacement(hwnd: *mut c_void, placement: *mut Placement) -> i32;
        fn SetWindowPlacement(hwnd: *mut c_void, placement: *const Placement) -> i32;
        fn GetWindowLongPtrW(hwnd: *mut c_void, index: i32) -> isize;
        fn GetDpiForWindow(hwnd: *mut c_void) -> u32;
        fn AdjustWindowRectExForDpi(
            rect: *mut Rect,
            style: u32,
            menu: i32,
            ex_style: u32,
            dpi: u32,
        ) -> i32;
    }
    #[link(name = "dwmapi")]
    unsafe extern "system" {
        fn DwmFlush() -> i32;
        fn DwmSetWindowAttribute(
            hwnd: *mut c_void,
            attribute: u32,
            value: *const c_void,
            size: u32,
        ) -> i32;
    }

    /** 以系统错误文本报告原生几何失败。 */
    fn checked(result: i32) -> Result<(), String> {
        if result != 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error().to_string())
        }
    }

    /** 读取同一线程内的客户区和屏幕原点，不通过异步窗口事件反推。 */
    fn rect(hwnd: *mut c_void) -> Result<MotionRect, String> {
        let mut client = Rect::default();
        let mut point = Point::default();
        unsafe {
            checked(GetClientRect(hwnd, &mut client))?;
            checked(ClientToScreen(hwnd, &mut point))?;
        }
        Ok(MotionRect {
            x: point.x,
            y: point.y,
            width: (client.right - client.left).max(1) as u32,
            height: (client.bottom - client.top).max(1) as u32,
        })
    }

    /** 阻塞到系统完成下一次合成；之后约一帧内的窗口改动会一起显示。 */
    pub(super) fn flush() {
        unsafe {
            DwmFlush();
        }
    }

    /** 按当前非客户区边距换算，一次移动和缩放避免中间帧数字跳位。 */
    pub(super) fn apply(handle: usize, target: MotionRect) -> Result<MotionRect, String> {
        let hwnd = handle as *mut c_void;
        let before = rect(hwnd)?;
        let mut outer = Rect::default();
        unsafe {
            checked(GetWindowRect(hwnd, &mut outer))?;
        }
        let left = before.x - outer.left;
        let top = before.y - outer.top;
        let horizontal = outer.right - outer.left - before.width as i32;
        let vertical = outer.bottom - outer.top - before.height as i32;
        unsafe {
            checked(SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                target.x - left,
                target.y - top,
                target.width as i32 + horizontal,
                target.height as i32 + vertical,
                0x0014,
            ))?;
        }
        rect(hwnd)
    }

    /** 正常装饰窗口边距用于计算恢复和最大化后的客户区。 */
    fn frame(handle: usize) -> Result<Rect, String> {
        let hwnd = handle as *mut c_void;
        let mut frame = Rect::default();
        unsafe {
            let style = (GetWindowLongPtrW(hwnd, -16) as u32 | 0x00CF0000) & !0x21000000;
            let ex = GetWindowLongPtrW(hwnd, -20) as u32;
            checked(AdjustWindowRectExForDpi(
                &mut frame,
                style,
                0,
                ex,
                GetDpiForWindow(hwnd).max(96),
            ))?;
        }
        Ok(frame)
    }

    /** 最大化状态仍可读取原来的正常窗口，避免动画前先恢复并闪跳。 */
    pub(super) fn normal_rect(
        handle: usize,
        fallback: MotionRect,
        workspace_offset: PhysicalPosition<i32>,
    ) -> Result<MotionRect, String> {
        let mut placement = Placement {
            length: std::mem::size_of::<Placement>() as u32,
            ..Placement::default()
        };
        unsafe {
            checked(GetWindowPlacement(handle as *mut c_void, &mut placement))?;
        }
        let frame = frame(handle)?;
        let normal = placement.normal;
        let width = normal.right - normal.left - (frame.right - frame.left);
        let height = normal.bottom - normal.top - (frame.bottom - frame.top);
        if width <= 0 || height <= 0 {
            return Ok(fallback);
        }
        Ok(MotionRect {
            x: normal.left - frame.left + workspace_offset.x,
            y: normal.top - frame.top + workspace_offset.y,
            width: width as u32,
            height: height as u32,
        })
    }

    /** 最大化客户区覆盖工作区宽度，仅扣除标题栏的实际高度。 */
    pub(super) fn maximized_client(handle: usize, work: MotionRect) -> Result<MotionRect, String> {
        let frame = frame(handle)?;
        let caption = (-frame.top - frame.bottom).max(0) as u32;
        Ok(MotionRect {
            y: work.y + caption as i32,
            height: work.height.saturating_sub(caption),
            ..work
        })
    }

    /** 最大化末帧保留系统的正常恢复矩形，不能把近全屏过渡尺寸记作正常窗口。 */
    pub(super) fn restore_normal(window: &WebviewWindow, saved: MotionRect) -> Result<(), String> {
        let handle = native(window.hwnd())?.0 as usize;
        let work = monitor_rect(window, saved, false)?;
        let full = monitor_rect(window, saved, true)?;
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        native(window.run_on_main_thread(move || {
            let operation = (|| {
                let hwnd = handle as *mut c_void;
                let mut placement = Placement {
                    length: std::mem::size_of::<Placement>() as u32,
                    ..Placement::default()
                };
                unsafe {
                    checked(GetWindowPlacement(hwnd, &mut placement))?;
                }
                let frame = frame(handle)?;
                let x = saved.x - (work.x - full.x);
                let y = saved.y - (work.y - full.y);
                placement.normal = Rect {
                    left: x + frame.left,
                    top: y + frame.top,
                    right: x + saved.width as i32 + frame.right,
                    bottom: y + saved.height as i32 + frame.bottom,
                };
                unsafe { checked(SetWindowPlacement(hwnd, &placement)) }
            })();
            let _ = send.send(operation);
        }))?;
        receive
            .recv_timeout(Duration::from_secs(2))
            .map_err(|_| "正常窗口位置暂未恢复。".to_string())?
    }

    /** 过渡期间暂停系统自带的窗口动画，避免和应用的唯一几何时间线叠加。 */
    pub(super) fn transitions(window: &WebviewWindow, disabled: bool) -> Result<(), String> {
        let hwnd = native(window.hwnd())?.0 as usize;
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        native(window.run_on_main_thread(move || {
            let disabled = i32::from(disabled);
            let result = unsafe {
                DwmSetWindowAttribute(
                    hwnd as *mut c_void,
                    3,
                    &disabled as *const i32 as *const c_void,
                    4,
                )
            };
            let _ = send.send(if result >= 0 {
                Ok(())
            } else {
                Err(format!("窗口动画设置失败：{result:#x}"))
            });
        }))?;
        receive
            .recv_timeout(Duration::from_secs(2))
            .map_err(|_| "窗口动画设置暂未完成。".to_string())?
    }
}

#[cfg(test)]
#[path = "window_motion_tests.rs"]
mod tests;
