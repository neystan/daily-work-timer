use super::*;

/** 展开小窗离开再以不同格式高度返回，物理左下角和数字基线应保持原位。 */
#[test]
fn widget_mode_round_trips_restore_bottom_even_after_hover_expansion() {
    let mut position = PhysicalPosition::new(-500, 240);
    let mut height = 103;
    let bottom = position.y + height as i32;
    for _ in 0..20 {
        // 包含125%DPI下的展开高、默认52px入口与不同字号收起高。
        for next_height in [65, 60, 103, 78, 103] {
            position = restored_timer_position(position, height, next_height);
            height = next_height;
            assert_eq!(position.x, -500);
            assert_eq!(position.y + height as i32, bottom);
        }
    }
    assert_eq!(position, PhysicalPosition::new(-500, 240));
}

/** 首次进入小窗尚无尺寸记录时使用原位置，不能凭空上移一个窗口高度。 */
#[test]
fn widget_without_saved_size_keeps_initial_position() {
    let position = PhysicalPosition::new(80, 120);
    assert_eq!(restored_timer_position(position, 0, 52), position);
}

/** 插值端点必须精确，跨负屏幕坐标时各轴同向变化。 */
#[test]
fn geometry_endpoints_and_direction_are_stable() {
    let from = MotionRect {
        x: -1200,
        y: -60,
        width: 1180,
        height: 850,
    };
    let to = MotionRect {
        x: -80,
        y: 240,
        width: 140,
        height: 48,
    };
    assert_eq!(interpolate(from, to, 0.0), from);
    assert_eq!(interpolate(from, to, 1.0), to);
    let mut last = from;
    for index in 1..=100 {
        let next = interpolate(from, to, f64::from(index) / 100.0);
        assert!(
            next.x >= last.x
                && next.y >= last.y
                && next.width <= last.width
                && next.height <= last.height
        );
        last = next;
    }
}
/** 相同左下角承受奇偶物理尺寸和非整数DPI的多轮伸缩后不能漂移。 */
#[test]
fn widget_bottom_left_stays_fixed_without_accumulated_rounding() {
    let work = MotionRect {
        x: -2000,
        y: -1000,
        width: 4000,
        height: 3000,
    };
    let mut rect = MotionRect {
        x: -1599,
        y: 300,
        width: 175,
        height: 60,
    };
    let bottom = rect.y + rect.height as i32;
    for _ in 0..20 {
        for (width, height) in [(175, 61), (206, 79), (290, 103), (206, 79), (175, 60)] {
            rect = widget_rect(
                PhysicalPosition::new(rect.x, rect.y),
                PhysicalSize::new(rect.width, rect.height),
                PhysicalSize::new(width, height),
                work,
            );
            assert_eq!(rect.x, -1599);
            assert_eq!(rect.y + rect.height as i32, bottom);
        }
    }
}
/** 靠上边和右边时只作必要的整体让位，保证操作仍在屏幕内。 */
#[test]
fn widget_edges_clamp_only_when_required() {
    let work = MotionRect {
        x: -1920,
        y: 0,
        width: 1920,
        height: 1040,
    };
    let expanded = widget_rect(
        PhysicalPosition::new(-140, 4),
        PhysicalSize::new(140, 48),
        PhysicalSize::new(232, 82),
        work,
    );
    assert_eq!(expanded.x, -232);
    assert_eq!(expanded.y, 0);
    let oversized = clamp_rect(
        MotionRect {
            x: 100,
            y: 100,
            width: 3000,
            height: 2000,
        },
        work,
    );
    assert_eq!(oversized.x, -1920);
    assert_eq!(oversized.y, 0);
}

/** 旧令牌、旧模式、反向进度与非法数值不能推动当前窗口。 */
#[test]
fn stale_frames_and_reversed_progress_are_rejected() {
    let source = WindowModeChange {
        mode: WindowMode::Main,
        revision: 8,
    };
    let rect = MotionRect {
        x: 50,
        y: 40,
        width: 1180,
        height: 850,
    };
    let motion = NativeMotion {
        token: 4,
        source,
        target: WindowMode::Timer,
        previous_immersive: false,
        immersive: false,
        maximized: false,
        from: rect,
        to: rect,
        progress: 0.4,
    };
    assert!(accepts_progress(motion, 4, 4, source.packed(), 0.4));
    assert!(accepts_progress(motion, 4, 4, source.packed(), 1.0));
    for (token, active, mode, progress) in [
        (3, 4, source.packed(), 0.8),
        (4, 0, source.packed(), 0.8),
        (4, 4, source.packed() + 1, 0.8),
        (4, 4, source.packed(), 0.3),
        (4, 4, source.packed(), 1.1),
        (4, 4, source.packed(), f64::NAN),
    ] {
        assert!(!accepts_progress(motion, token, active, mode, progress));
    }
}

/** 沉浸切换不会触发模式交接，真正的大小窗切换才递增一次。 */
#[test]
fn fullscreen_keeps_revision_but_mode_handoff_advances_it() {
    let source = WindowModeChange {
        mode: WindowMode::Main,
        revision: 8,
    };
    assert_eq!(
        committed_change(source, WindowMode::Main).packed(),
        source.packed()
    );
    let timer = committed_change(source, WindowMode::Timer);
    assert!(timer.mode == WindowMode::Timer);
    assert_eq!(timer.revision, 9);
    let main = committed_change(timer, WindowMode::Main);
    assert!(main.mode == WindowMode::Main);
    assert_eq!(main.revision, 10);
}
