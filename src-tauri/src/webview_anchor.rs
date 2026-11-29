//! 小窗悬停时让网页内容停在屏幕原位，只移动原生窗口的边界。
//!
//! wry 在每次 WM_SIZE 都把 WebView 铺满客户区。窗口顶边上移时，渲染进程还没交新帧，
//! 系统先把旧画面贴到新的左上角显示，计时数字就会随顶边上跳一下。这里接管 wry 在父窗口上
//! 做的三件事（尺寸、焦点、位置通知），并让 WebView 不小于"下限尺寸"、贴住客户区左下角：
//! 小窗收起时下限等于展开尺寸，悬停伸缩只改变父窗口裁切，WebView 既不移动也不重排。
//! 下限为零时与 wry 原本的铺满行为一致。
//!
//! 无边框小窗只保留网页自己的八方向缩放手柄：Tauri 盖在顶边的系统缩放条和窗口外侧看不见的
//! 缩放边都会让网页收不到指针事件，也不知道窗口正在被拉伸。拉伸期间由这里按宽度实时保证
//! 最小高度，结束时立即通知网页，不再等鼠标移回窗口才结算。
use serde::Serialize;
use std::cell::Cell;
use std::ffi::c_void;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Controller, COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC,
};
use windows::Win32::Foundation::{HWND, RECT};

type SubclassProc =
    unsafe extern "system" fn(*mut c_void, u32, usize, isize, usize, usize) -> isize;

#[repr(C)]
#[derive(Default)]
struct ClientRect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[link(name = "comctl32")]
unsafe extern "system" {
    fn SetWindowSubclass(hwnd: *mut c_void, callback: Option<SubclassProc>, id: usize, data: usize)
        -> i32;
    fn RemoveWindowSubclass(hwnd: *mut c_void, callback: Option<SubclassProc>, id: usize) -> i32;
    fn DefSubclassProc(hwnd: *mut c_void, message: u32, wparam: usize, lparam: isize) -> isize;
}
#[repr(C)]
#[derive(Default)]
struct ScreenPoint {
    x: i32,
    y: i32,
}

#[link(name = "user32")]
unsafe extern "system" {
    fn GetClientRect(hwnd: *mut c_void, rect: *mut ClientRect) -> i32;
    fn GetWindowRect(hwnd: *mut c_void, rect: *mut ClientRect) -> i32;
    fn ClientToScreen(hwnd: *mut c_void, point: *mut ScreenPoint) -> i32;
    fn SetWindowPos(
        hwnd: *mut c_void,
        after: *mut c_void,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        flags: u32,
    ) -> i32;
    fn SendMessageW(hwnd: *mut c_void, message: u32, wparam: usize, lparam: isize) -> isize;
    fn PostMessageW(hwnd: *mut c_void, message: u32, wparam: usize, lparam: isize) -> i32;
    fn FindWindowExW(parent: *mut c_void, after: *mut c_void, class: *const u16, title: *const u16) -> *mut c_void;
    fn ShowWindow(hwnd: *mut c_void, command: i32) -> i32;
    fn IsWindowVisible(hwnd: *mut c_void) -> i32;
    fn GetWindowLongW(hwnd: *mut c_void, index: i32) -> i32;
    fn GetCursorPos(point: *mut ScreenPoint) -> i32;
    fn GetDpiForWindow(hwnd: *mut c_void) -> u32;
}

const SUBCLASS_ID: usize = 0x5741_4e43;
/// wry 0.57 收到这条消息会移除它在父窗口上的子类并释放控制器引用。
const WRY_PARENT_DESTROY: u32 = 0x0400 + 0x65;
/// 下限改变后在主线程上立即按当前客户区重新摆放。
const RELAYOUT: u32 = 0x8000 + 0x57;
const WM_SIZE: u32 = 0x0005;
const WM_WINDOWPOSCHANGED: u32 = 0x0047;
const WM_MOVE: u32 = 0x0003;
const WM_MOVING: u32 = 0x0216;
const WM_SETFOCUS: u32 = 0x0007;
const WM_NCDESTROY: u32 = 0x0082;
const SIZE_MINIMIZED: usize = 1;
const SWP_NOZORDER: u32 = 0x0004;
const SWP_NOACTIVATE: u32 = 0x0010;
const SWP_NOOWNERZORDER: u32 = 0x0200;
const WM_PARENTNOTIFY: u32 = 0x0210;
const WM_CREATE: usize = 0x0001;
const WM_NCHITTEST: u32 = 0x0084;
const WM_SIZING: u32 = 0x0214;
const WM_ENTERSIZEMOVE: u32 = 0x0231;
const WM_EXITSIZEMOVE: u32 = 0x0232;
const HTLEFT: isize = 10;
const HTBOTTOMRIGHT: isize = 17;
const HTNOWHERE: isize = 0;
const GWL_STYLE: i32 = -16;
const WS_CAPTION: i32 = 0x00C0_0000;
const SW_HIDE: i32 = 0;
/// 子窗口创建过程中仍会被设为可见，创建完成后再隐藏 Tauri 的缩放条。
const HIDE_STRIP: u32 = 0x8000 + 0x58;
/// Tauri 为无边框窗口加在顶边的系统缩放条（tauri-runtime-wry undecorated_resizing）。
const RESIZE_STRIP_CLASS: &str = "TAURI_DRAG_RESIZE_BORDERS";
const WMSZ_LEFT: usize = 1;
const WMSZ_RIGHT: usize = 2;
const WMSZ_TOP: usize = 3;
const WMSZ_TOPRIGHT: usize = 5;

/// 物理像素下限：第 63 位为贴住左上角，第 32–62 位宽，低 32 位高；只在主线程读取，命令线程写入后发送 RELAYOUT。
static FLOOR: AtomicU64 = AtomicU64::new(0);
/// 当前 WebView 容器窗口，供样式切换前读取它的屏幕位置。
static CONTAINER: AtomicUsize = AtomicUsize::new(0);
/// 样式切换期间钉住的容器屏幕矩形；为空时按下限规则摆放。
static PIN: Mutex<Option<(i32, i32, i32, i32)>> = Mutex::new(None);

struct Anchor {
    app: AppHandle,
    controller: ICoreWebView2Controller,
    container: *mut c_void,
    bounds: Cell<(i32, i32)>,
    placed: Cell<(i32, i32, i32, i32)>,
    size_move: Cell<Option<SizeMove>>,
}

/// 一次系统移动/缩放循环：窗口框相对客户区的四边宽度、开始时的客户区高度、是否发生过缩放。
#[derive(Clone, Copy)]
struct SizeMove {
    insets: (i32, i32, i32, i32),
    start_height: i32,
    sized: bool,
}

/// 系统缩放循环结束时发给网页的客户区尺寸（CSS 像素）以及光标是否仍在窗口内。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ResizeEnd {
    width: f64,
    height: f64,
    inside: bool,
    sized: bool,
}

/** 与网页 widgetMinimumHeight 相同：字号随宽度在 24–42px 之间，最小高度容纳一行数字和标题行。 */
pub(crate) fn widget_min_height(width: f64) -> f64 {
    let font = ((width - 62.0) / 5.0).clamp(24.0, 42.0);
    ((font * 1.15).ceil() + 42.0).max(72.0)
}

/**
 * 按宽度修正系统给出的窗口矩形（物理像素）。只横向拖动时底边不动、高度取开始高度与最小高度的
 * 较大者；拖动顶边或底边时只把被拖的那条边推到最小高度。
 */
pub(crate) fn constrain_sizing(
    rect: (i32, i32, i32, i32),
    edge: usize,
    insets: (i32, i32, i32, i32),
    start_height: i32,
    scale: f64,
) -> (i32, i32, i32, i32) {
    let (left, mut top, right, mut bottom) = rect;
    let frame = insets.1 + insets.3;
    let width = (right - left - insets.0 - insets.2).max(1);
    let height = bottom - top - frame;
    let minimum = (widget_min_height(f64::from(width) / scale) * scale - 0.01).ceil() as i32;
    match edge {
        WMSZ_LEFT | WMSZ_RIGHT => top = bottom - start_height.max(minimum) - frame,
        WMSZ_TOP..=WMSZ_TOPRIGHT if height < minimum => top = bottom - minimum - frame,
        _ if edge > WMSZ_TOPRIGHT && height < minimum => bottom = top + minimum + frame,
        _ => {}
    }
    (left, top, right, bottom)
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/** 隐藏 Tauri 的顶边缩放条：它盖住网页的北向手柄，光标经过时网页只收到坐标仍在卡片内的离开事件。 */
unsafe fn hide_resize_strip(hwnd: *mut c_void) {
    let class = wide(RESIZE_STRIP_CLASS);
    let strip = unsafe { FindWindowExW(hwnd, std::ptr::null_mut(), class.as_ptr(), std::ptr::null()) };
    if !strip.is_null() && unsafe { IsWindowVisible(strip) } != 0 {
        unsafe { ShowWindow(strip, SW_HIDE) };
    }
}

/**
 * 没有标题栏：tao 的无边框窗口仍保留 WS_CAPTION 样式、只在非客户区计算里去掉边框，
 * 所以按客户区顶边到窗口顶边的距离判断（无边框只剩约 1px 的阴影边，带标题栏时为整条标题栏）。
 */
fn undecorated(hwnd: *mut c_void) -> bool {
    let mut frame = ClientRect::default();
    let Some((_, y, _, _)) = client_screen_rect(hwnd) else { return false };
    if unsafe { GetWindowRect(hwnd, &mut frame) } == 0 {
        return false;
    }
    let style = unsafe { GetWindowLongW(hwnd, GWL_STYLE) };
    style & WS_CAPTION == 0 || f64::from(y - frame.top) < 8.0 * scale_of(hwnd)
}

/** 客户区的屏幕矩形（原点与尺寸，物理像素）。 */
fn client_screen_rect(hwnd: *mut c_void) -> Option<(i32, i32, i32, i32)> {
    let mut client = ClientRect::default();
    let mut origin = ScreenPoint::default();
    if unsafe { GetClientRect(hwnd, &mut client) } == 0 || unsafe { ClientToScreen(hwnd, &mut origin) } == 0 {
        return None;
    }
    Some((origin.x, origin.y, client.right - client.left, client.bottom - client.top))
}

fn cursor_in(rect: (i32, i32, i32, i32)) -> bool {
    let mut cursor = ScreenPoint::default();
    let read = unsafe { GetCursorPos(&mut cursor) } != 0;
    read && cursor.x >= rect.0
        && cursor.x < rect.0 + rect.2
        && cursor.y >= rect.1
        && cursor.y < rect.1 + rect.3
}

fn scale_of(hwnd: *mut c_void) -> f64 {
    match unsafe { GetDpiForWindow(hwnd) } {
        0 => 1.0,
        dpi => f64::from(dpi) / 96.0,
    }
}

/**
 * 按客户区和下限摆放 WebView：宽高取较大者。小窗贴住左下角，悬停顶边移动时网页留在原处；
 * 沉浸过渡贴住左上角，起止都不移动网页原点，逐帧只移动窗口、不再按新尺寸重排网页。
 */
pub(crate) fn placement(client: (i32, i32), floor: (i32, i32), top: bool) -> (i32, i32, i32, i32) {
    let width = client.0.max(floor.0);
    let height = client.1.max(floor.1);
    (0, if top { 0 } else { client.1 - height }, width, height)
}

unsafe fn layout(hwnd: *mut c_void, anchor: &Anchor) {
    unsafe { hide_resize_strip(hwnd) };
    let mut client = ClientRect::default();
    if unsafe { GetClientRect(hwnd, &mut client) } == 0 {
        return;
    }
    let size = (client.right - client.left, client.bottom - client.top);
    if size.0 <= 0 || size.1 <= 0 {
        return;
    }
    let pinned = *PIN.lock().unwrap_or_else(|poison| poison.into_inner());
    let (x, y, width, height) = if let Some((left, top, width, height)) = pinned {
        // 钉住时按客户区当前的屏幕原点反推，容器在屏幕上原地不动。
        let mut origin = ScreenPoint::default();
        unsafe { ClientToScreen(hwnd, &mut origin) };
        (left - origin.x, top - origin.y, width, height)
    } else {
        let packed = FLOOR.load(Ordering::SeqCst);
        let floor = (((packed >> 32) & 0x7fff_ffff) as i32, (packed & 0xffff_ffff) as i32);
        placement(size, floor, packed >> 63 == 1)
    };
    if anchor.placed.replace((x, y, width, height)) == (x, y, width, height) {
        return;
    }
    unsafe {
        // 同一主线程任务内移动容器，父窗口这一步的边界变化与容器补偿一起交给合成器。
        SetWindowPos(
            anchor.container,
            std::ptr::null_mut(),
            x,
            y,
            width,
            height,
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
        );
        if anchor.bounds.get() != (width, height) {
            anchor.bounds.set((width, height));
            let _ = anchor.controller.SetBounds(RECT {
                left: 0,
                top: 0,
                right: width,
                bottom: height,
            });
        }
        let _ = anchor.controller.NotifyParentWindowPositionChanged();
    }
}

unsafe extern "system" fn procedure(
    hwnd: *mut c_void,
    message: u32,
    wparam: usize,
    lparam: isize,
    id: usize,
    data: usize,
) -> isize {
    let anchor = unsafe { &*(data as *const Anchor) };
    match message {
        // 父窗口刚移动或缩放、tao 尚未处理移动事件时就补偿容器：系统在这段间隙合成，
        // 才会出现"容器随顶边一起移动"的中间帧；等到 WM_SIZE 再摆放，间隙要长出几毫秒。
        WM_WINDOWPOSCHANGED => unsafe { layout(hwnd, anchor) },
        WM_SIZE if wparam != SIZE_MINIMIZED => unsafe { layout(hwnd, anchor) },
        RELAYOUT => {
            unsafe { layout(hwnd, anchor) };
            return 0;
        }
        WM_SETFOCUS => {
            let _ = unsafe { anchor.controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) };
        }
        WM_MOVE | WM_MOVING => {
            let _ = unsafe { anchor.controller.NotifyParentWindowPositionChanged() };
        }
        WM_PARENTNOTIFY if wparam & 0xffff == WM_CREATE => unsafe {
            PostMessageW(hwnd, HIDE_STRIP, 0, 0);
        },
        HIDE_STRIP => {
            unsafe { hide_resize_strip(hwnd) };
            return 0;
        }
        // 无边框时窗口外侧看不见的系统缩放边不再响应：光标一到那里网页就会收起小窗，
        // 系统缩放与收起动画会互相争夺窗口尺寸。网页手柄发起的缩放不经过命中测试。
        WM_NCHITTEST if undecorated(hwnd) => {
            let hit = unsafe { DefSubclassProc(hwnd, message, wparam, lparam) };
            return if (HTLEFT..=HTBOTTOMRIGHT).contains(&hit) { HTNOWHERE } else { hit };
        }
        WM_ENTERSIZEMOVE => {
            let mut frame = ClientRect::default();
            if let Some((x, y, width, height)) = client_screen_rect(hwnd) {
                if unsafe { GetWindowRect(hwnd, &mut frame) } != 0 {
                    anchor.size_move.set(Some(SizeMove {
                        insets: (x - frame.left, y - frame.top, frame.right - x - width, frame.bottom - y - height),
                        start_height: height,
                        sized: false,
                    }));
                }
            }
        }
        WM_SIZING if lparam != 0 => {
            if let Some(mut session) = anchor.size_move.get() {
                session.sized = true;
                anchor.size_move.set(Some(session));
                if undecorated(hwnd) {
                    let rect = unsafe { &mut *(lparam as *mut ClientRect) };
                    let (left, top, right, bottom) = constrain_sizing(
                        (rect.left, rect.top, rect.right, rect.bottom),
                        wparam,
                        session.insets,
                        session.start_height,
                        scale_of(hwnd),
                    );
                    *rect = ClientRect { left, top, right, bottom };
                }
            }
        }
        WM_EXITSIZEMOVE => {
            let session = anchor.size_move.take();
            if let Some(client) = client_screen_rect(hwnd) {
                let scale = scale_of(hwnd);
                let payload = ResizeEnd {
                    width: f64::from(client.2) / scale,
                    height: f64::from(client.3) / scale,
                    inside: cursor_in(client),
                    sized: session.is_some_and(|value| value.sized),
                };
                let app = anchor.app.clone();
                // 不在窗口过程里同步派发事件，避免重入运行时。
                tauri::async_runtime::spawn(async move {
                    let _ = app.emit("native-widget-resize-end", payload);
                });
            }
        }
        WM_NCDESTROY => unsafe {
            RemoveWindowSubclass(hwnd, Some(procedure), id);
            drop(Box::from_raw(data as *mut Anchor));
        },
        _ => {}
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

/** 窗口创建后接管 WebView 摆放；先装好自己的子类，成功后才让 wry 退出，失败时保留原行为。 */
pub(crate) fn install(window: &WebviewWindow) -> Result<(), String> {
    let parent = window.hwnd().map_err(|error| error.to_string())?.0 as usize;
    let app = window.app_handle().clone();
    window
        .with_webview(move |webview| {
            let controller = webview.controller();
            let mut container = HWND::default();
            if unsafe { controller.ParentWindow(&mut container) }.is_err() || container.0.is_null() {
                eprintln!("WebView anchor unavailable: no container window");
                return;
            }
            let anchor = Box::into_raw(Box::new(Anchor {
                app: app.clone(),
                controller,
                container: container.0,
                bounds: Cell::new((0, 0)),
                placed: Cell::new((0, 0, 0, 0)),
                size_move: Cell::new(None),
            }));
            let hwnd = parent as *mut c_void;
            CONTAINER.store(container.0 as usize, Ordering::SeqCst);
            unsafe {
                if SetWindowSubclass(hwnd, Some(procedure), SUBCLASS_ID, anchor as usize) == 0 {
                    drop(Box::from_raw(anchor));
                    eprintln!("WebView anchor unavailable: subclass failed");
                    return;
                }
                SendMessageW(hwnd, WRY_PARENT_DESTROY, 0, 0);
                layout(hwnd, &*anchor);
            }
        })
        .map_err(|error| error.to_string())
}

/**
 * 切换标题栏、全屏或最大化之前调用：把 WebView 钉在当前屏幕位置。系统切换样式时客户区会短暂
 * 变成别的原点和尺寸（例如进全屏时的 -8,-1 / 1936×1089），钉住后网页不随之跳动。
 * 调用方保证切换结束后客户区回到切换前的矩形，解除时容器自然落回原处。
 */
pub(crate) fn pin() {
    let container = CONTAINER.load(Ordering::SeqCst);
    if container == 0 {
        return;
    }
    let mut rect = ClientRect::default();
    if unsafe { GetWindowRect(container as *mut c_void, &mut rect) } != 0 {
        *PIN.lock().unwrap_or_else(|poison| poison.into_inner()) =
            Some((rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top));
    }
}

/** 解除钉住并按下限规则重新摆放。 */
pub(crate) fn unpin(window: &WebviewWindow) -> Result<(), String> {
    if PIN.lock().unwrap_or_else(|poison| poison.into_inner()).take().is_none() {
        return Ok(());
    }
    relayout(window)
}

fn relayout(window: &WebviewWindow) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|error| error.to_string())?.0 as usize;
    window
        .run_on_main_thread(move || unsafe {
            SendMessageW(hwnd as *mut c_void, RELAYOUT, 0, 0);
        })
        .map_err(|error| error.to_string())
}

/** 光标是否在窗口客户区内；网页离开事件的坐标仍落在卡片内时用它确认。 */
pub(crate) fn cursor_inside(window: &WebviewWindow) -> Result<bool, String> {
    let hwnd = window.hwnd().map_err(|error| error.to_string())?.0;
    Ok(client_screen_rect(hwnd).is_some_and(cursor_in))
}

/** 设置物理像素下限；与当前值相同时不触发重新摆放。 */
pub(crate) fn set_floor(window: &WebviewWindow, width: u32, height: u32, top: bool) -> Result<(), String> {
    let packed = (u64::from(top) << 63) | (u64::from(width.min(0x7fff_ffff)) << 32) | u64::from(height);
    if FLOOR.swap(packed, Ordering::SeqCst) == packed {
        return Ok(());
    }
    relayout(window)
}

#[cfg(test)]
mod tests {
    use super::{constrain_sizing, placement, widget_min_height};

    #[test]
    fn minimum_height_matches_the_page_formula() {
        // 网页 widgetMinimumHeight：232 → 字号 34 → 40 + 42 = 82；312 → 42 → 49 + 42 = 91；180 → 24 → 72。
        assert_eq!(widget_min_height(232.0), 82.0);
        assert_eq!(widget_min_height(312.0), 91.0);
        assert_eq!(widget_min_height(180.0), 72.0);
    }

    #[test]
    fn horizontal_drag_grows_upward_and_returns_to_start_height() {
        // 无缩放、窗框左右下各 8px、顶 1px；开始高度 82。拉宽到 312 时顶边上移 9px，缩回 232 时恢复。
        let insets = (8, 1, 8, 8);
        let wide = constrain_sizing((336, 485, 336 + 312 + 16, 485 + 82 + 9), 2, insets, 82, 1.0);
        assert_eq!(wide, (336, 476, 664, 576));
        let narrow = constrain_sizing((336, 476, 336 + 232 + 16, 576), 2, insets, 82, 1.0);
        assert_eq!(narrow, (336, 485, 584, 576));
    }

    #[test]
    fn vertical_drag_only_moves_the_dragged_edge() {
        let insets = (8, 1, 8, 8);
        // 顶边拖到 60 高：顶边被推回到 91 高；底边拖到 60 高：底边被推回；高于最小高度时不改。
        assert_eq!(constrain_sizing((0, 40, 328, 109), 3, insets, 91, 1.0), (0, 9, 328, 109));
        assert_eq!(constrain_sizing((0, 0, 328, 69), 6, insets, 91, 1.0), (0, 0, 328, 100));
        assert_eq!(constrain_sizing((0, 0, 328, 209), 6, insets, 91, 1.0), (0, 0, 328, 209));
    }

    #[test]
    fn floor_zero_fills_client() {
        assert_eq!(placement((1180, 850), (0, 0), false), (0, 0, 1180, 850));
    }

    #[test]
    fn collapsed_widget_keeps_expanded_webview_on_bottom_left() {
        // 收起 96×52、展开 232×82：WebView 顶边伸出客户区 30px，底边与左边对齐。
        assert_eq!(placement((96, 52), (232, 82), false), (0, -30, 232, 82));
        // 悬停中途 160×70：屏幕上的 WebView 顶边不变（客户区顶边上移 18px，偏移同步减少 18px）。
        assert_eq!(placement((160, 70), (232, 82), false), (0, -12, 232, 82));
    }

    #[test]
    fn immersive_floor_keeps_origin_and_size() {
        // 沉浸过渡：WebView 固定为两端较大的尺寸并贴住左上角，窗口逐帧变化时容器不移动也不缩放。
        assert_eq!(placement((1180, 850), (1920, 1080), true), (0, 0, 1920, 1080));
        assert_eq!(placement((1500, 960), (1920, 1080), true), (0, 0, 1920, 1080));
        assert_eq!(placement((1920, 1080), (1920, 1080), true), (0, 0, 1920, 1080));
    }

    #[test]
    fn larger_client_ignores_floor() {
        assert_eq!(placement((1180, 850), (232, 82), false), (0, 0, 1180, 850));
    }
}
