use super::*;

// 显示确认必须绑定该次请求，重复恢复和迟到的主窗确认不能揭示另一个模式。
#[test]
fn stale_window_ack_and_recovery_cannot_present_a_new_mode() {
    let first = WindowModeChange {
        mode: WindowMode::Main,
        revision: 3,
    };
    let next = WindowModeChange {
        mode: WindowMode::Timer,
        revision: 4,
    };
    assert!(presentation_matches(
        first.packed(),
        first.packed() + 2,
        first
    ));
    assert!(!presentation_matches(
        next.packed(),
        next.packed() + 2,
        first
    ));
    assert!(!presentation_matches(first.packed(), 0, first));
    assert!(!presentation_matches(
        first.packed(),
        next.packed() + 2,
        first
    ));
}
