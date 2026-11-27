//! Windows suspend/end-session notifications for the existing Tauri window.
//! The callback writes no UI and never calls a native window getter while holding the data lock.
use std::ffi::c_void;
use tauri::{AppHandle, WebviewWindow};

type SubclassProc =
    unsafe extern "system" fn(*mut c_void, u32, usize, isize, usize, usize) -> isize;
#[link(name = "comctl32")]
unsafe extern "system" {
    fn SetWindowSubclass(
        hwnd: *mut c_void,
        callback: Option<SubclassProc>,
        id: usize,
        data: usize,
    ) -> i32;
    fn RemoveWindowSubclass(hwnd: *mut c_void, callback: Option<SubclassProc>, id: usize) -> i32;
    fn DefSubclassProc(hwnd: *mut c_void, message: u32, wparam: usize, lparam: isize) -> isize;
}

const SUBCLASS_ID: usize = 0x4454_504f;
const WM_POWERBROADCAST: u32 = 0x0218;
const PBT_APMSUSPEND: usize = 4;
const PBT_APMRESUMESUSPEND: usize = 7;
const PBT_APMRESUMEAUTOMATIC: usize = 18;
const WM_QUERYENDSESSION: u32 = 0x0011;
const WM_ENDSESSION: u32 = 0x0016;
const WM_NCDESTROY: u32 = 0x0082;

unsafe extern "system" fn procedure(
    hwnd: *mut c_void,
    message: u32,
    wparam: usize,
    lparam: isize,
    id: usize,
    data: usize,
) -> isize {
    let app = unsafe { &*(data as *const AppHandle) };
    if (message == WM_POWERBROADCAST && wparam == PBT_APMSUSPEND)
        || message == WM_QUERYENDSESSION
        || (message == WM_ENDSESSION && wparam != 0)
    {
        crate::business_bridge::system_suspend(app);
    }
    if (message == WM_POWERBROADCAST
        && (wparam == PBT_APMRESUMESUSPEND || wparam == PBT_APMRESUMEAUTOMATIC))
        || (message == WM_ENDSESSION && wparam == 0)
    {
        crate::business_bridge::system_resume(
            app,
            wparam != PBT_APMRESUMESUSPEND || message == WM_ENDSESSION,
        );
    }
    if message == WM_NCDESTROY {
        unsafe {
            RemoveWindowSubclass(hwnd, Some(procedure), id);
        }
        // No further access to this instance after removing its window callback.
        drop(unsafe { Box::from_raw(data as *mut AppHandle) });
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

pub(crate) fn install(window: &WebviewWindow, app: &AppHandle) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as *mut c_void;
    let data = Box::into_raw(Box::new(app.clone())) as usize;
    if unsafe { SetWindowSubclass(hwnd, Some(procedure), SUBCLASS_ID, data) } == 0 {
        drop(unsafe { Box::from_raw(data as *mut AppHandle) });
        return Err("无法监听系统休眠事件，计时功能未启动。".into());
    }
    Ok(())
}
