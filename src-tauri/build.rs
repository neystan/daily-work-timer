fn main() {
    // Register app commands with the ACL instead of exposing them by default.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "native_open_timer",
            "native_open_main",
            "native_present_mode",
            "native_begin_motion",
            "native_step_motion",
            "native_finish_motion",
            "native_set_pinned",
            "native_set_immersive",
            "native_set_widget_layout",
            "native_set_webview_floor",
            "native_cursor_inside",
            "native_runtime_info",
            "native_probe_report",
            "backend_snapshot",
            "backend_command",
            "backend_export",
            "backend_import",
            "business_probe_transfer",
            "business_probe_write_lock",
            "business_probe_failed_pause",
            "business_probe_finish",
        ]),
    ))
    .expect("failed to build Tauri feasibility shell");
}
