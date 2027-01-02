//! Transient, capture-ID-bound provenance. Historical PNGs are never sufficient to place an overlay.
use super::{callout, native, CalloutRect, DesktopRect, DiagramPart, DisplayGeometry};
use std::{
    collections::VecDeque,
    mem::size_of,
    sync::Mutex,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, RECT},
    Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS},
    UI::{
        HiDpi::{
            GetDpiForWindow, SetThreadDpiAwarenessContext,
            DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        },
        WindowsAndMessaging::{
            EnumWindows, GetShellWindow, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
        },
    },
};

static RECENT: Mutex<VecDeque<(String, Snapshot)>> = Mutex::new(VecDeque::new());

#[derive(Clone, PartialEq, Eq)]
pub(super) struct WindowSnapshot {
    handle: isize,
    process: u32,
    thread: u32,
    rect: DesktopRect,
    dpi: u32,
    shell: bool,
}

#[derive(Clone)]
pub(super) struct Snapshot {
    at: Instant,
    bounds: DesktopRect,
    enabled: Vec<DesktopRect>,
    displays: Vec<DisplayGeometry>,
    windows: Vec<WindowSnapshot>,
}

impl Snapshot {
    pub(super) fn new(
        bounds: DesktopRect,
        enabled: Vec<DesktopRect>,
        displays: Vec<DisplayGeometry>,
        windows: Vec<WindowSnapshot>,
    ) -> Self {
        Self {
            at: Instant::now(),
            bounds,
            enabled,
            displays,
            windows,
        }
    }
}

pub(super) fn remember(id: &str, snapshot: Snapshot) {
    if let Ok(mut items) = RECENT.lock() {
        if items.len() >= 12 {
            items.pop_front();
        }
        items.push_back((id.to_owned(), snapshot));
    }
}

unsafe extern "system" fn enumerate(hwnd: HWND, data: LPARAM) -> i32 {
    let list = &mut *(data as *mut Vec<WindowSnapshot>);
    let mut process = 0;
    let thread = GetWindowThreadProcessId(hwnd, &mut process);
    if thread == 0
        || process == std::process::id()
        || IsWindowVisible(hwnd) == 0
        || IsIconic(hwnd) != 0
    {
        return 1;
    }
    let mut cloaked = 0u32;
    if DwmGetWindowAttribute(
        hwnd,
        DWMWA_CLOAKED as u32,
        (&mut cloaked as *mut u32).cast(),
        size_of::<u32>() as u32,
    ) < 0
    {
        return 0;
    }
    if cloaked != 0 {
        return 1;
    }
    let mut frame = RECT::default();
    if DwmGetWindowAttribute(
        hwnd,
        DWMWA_EXTENDED_FRAME_BOUNDS as u32,
        (&mut frame as *mut RECT).cast(),
        size_of::<RECT>() as u32,
    ) < 0
    {
        return 0;
    }
    let rect = DesktopRect {
        left: frame.left,
        top: frame.top,
        right: frame.right,
        bottom: frame.bottom,
    };
    if rect.left >= rect.right || rect.top >= rect.bottom {
        return 1;
    }
    list.push(WindowSnapshot {
        handle: hwnd as isize,
        process,
        thread,
        rect,
        dpi: GetDpiForWindow(hwnd),
        shell: hwnd == GetShellWindow(),
    });
    1
}

/// Ordered front to back, sampled immediately before and after readback.
pub(super) fn windows() -> Option<Vec<WindowSnapshot>> {
    let mut list = Vec::new();
    let previous =
        unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
    if previous.is_null() {
        return None;
    }
    let ok = unsafe { EnumWindows(Some(enumerate), (&mut list as *mut _) as LPARAM) } != 0;
    unsafe {
        SetThreadDpiAwarenessContext(previous);
    }
    ok.then_some(list)
}

fn contains(outer: DesktopRect, inner: DesktopRect) -> bool {
    outer.left <= inner.left
        && outer.top <= inner.top
        && outer.right >= inner.right
        && outer.bottom >= inner.bottom
}

fn project(rect: CalloutRect, bounds: DesktopRect, enabled: &[DesktopRect]) -> Option<DesktopRect> {
    let CalloutRect {
        x,
        y,
        width,
        height,
    } = rect;
    if ![x, y, width, height].iter().all(|n| n.is_finite())
        || x < 0.
        || y < 0.
        || width <= 0.
        || height <= 0.
        || x + width > 1.
        || y + height > 1.
    {
        return None;
    }
    let w = f64::from(bounds.right) - f64::from(bounds.left);
    let h = f64::from(bounds.bottom) - f64::from(bounds.top);
    let place = DesktopRect {
        left: (f64::from(bounds.left) + w * x).floor() as i32,
        top: (f64::from(bounds.top) + h * y).floor() as i32,
        right: (f64::from(bounds.left) + w * (x + width)).ceil() as i32,
        bottom: (f64::from(bounds.top) + h * (y + height)).ceil() as i32,
    };
    let w = i64::from(place.right) - i64::from(place.left);
    let h = i64::from(place.bottom) - i64::from(place.top);
    ((4..=2048).contains(&w)
        && (4..=2048).contains(&h)
        && enabled
            .iter()
            .filter(|monitor| contains(**monitor, place))
            .count()
            == 1)
        .then_some(place)
}

fn target(windows: &[WindowSnapshot], rect: DesktopRect) -> Option<&WindowSnapshot> {
    // A front window intersecting even part of the requested rectangle makes placement suspect.
    windows
        .iter()
        .find(|window| window.rect.intersects(rect))
        .filter(|window| !window.shell && window.dpi > 0 && contains(window.rect, rect))
}

pub(super) fn show(id: &str, rect: CalloutRect) -> bool {
    let snapshot = RECENT.lock().ok().and_then(|items| {
        items
            .iter()
            .find(|(known, _)| id == known)
            .map(|(_, snapshot)| snapshot.clone())
    });
    let Some(snapshot) = snapshot.filter(|entry| entry.at.elapsed() <= Duration::from_secs(90))
    else {
        return false;
    };
    let Some(rect) = project(rect, snapshot.bounds, &snapshot.enabled) else {
        return false;
    };
    let Some(expected) = target(&snapshot.windows, rect).cloned() else {
        return false;
    };
    callout::show(rect, move || {
        let Some(layout) = native::current_layout() else {
            return false;
        };
        if layout.len() != snapshot.displays.len()
            || !snapshot
                .displays
                .iter()
                .all(|display| layout.contains(display))
        {
            return false;
        }
        windows().and_then(|current| target(&current, rect).cloned()) == Some(expected.clone())
    })
    .is_ok()
}

fn map_parts(
    snapshot: &Snapshot,
    parts: Vec<DiagramPart>,
) -> Option<(Vec<callout::RenderPart>, Vec<WindowSnapshot>)> {
    if parts.is_empty() || parts.len() > 8 {
        return None;
    }
    let mut mapped = Vec::new();
    let mut expected = Vec::new();
    for (index, part) in parts.into_iter().enumerate() {
        if part.key.is_empty()
            || part.key.len() > 128
            || part.key.chars().any(char::is_control)
            || mapped
                .iter()
                .any(|p: &callout::RenderPart| p.key == part.key)
            || part.label.trim() != part.label
            || part.label.is_empty()
            || part.label.encode_utf16().count() > 80
            || part.label.chars().any(char::is_control)
            || !part.confidence.is_finite()
            || !(0.85..=1.0).contains(&part.confidence)
        {
            return None;
        }
        let rect = project(part.rect, snapshot.bounds, &snapshot.enabled)?;
        let window = target(&snapshot.windows, rect)?.clone();
        let monitor = *snapshot
            .enabled
            .iter()
            .find(|monitor| contains(**monitor, rect))?;
        // Bound physical badge dimensions and use checked arithmetic on negative-origin desktops.
        let height = ((28u64 * u64::from(window.dpi) + 95) / 96).clamp(28, 168) as i32;
        let width = ((part.label.encode_utf16().count() as i64 * 8 + 40) * i64::from(height) / 28)
            .clamp(i64::from(height) * 2, i64::from(height) * 12) as i32;
        if i64::from(monitor.right) - i64::from(monitor.left) < i64::from(width) {
            return None;
        }
        let left = i64::from(rect.left).clamp(
            i64::from(monitor.left),
            i64::from(monitor.right) - i64::from(width),
        );
        let left = left as i32;
        let above = rect.top.checked_sub(height).map(|top| DesktopRect {
            left,
            top,
            right: left + width,
            bottom: rect.top,
        });
        let below = rect.bottom.checked_add(height).map(|bottom| DesktopRect {
            left,
            top: rect.bottom,
            right: left + width,
            bottom,
        });
        let badge = [above, below].into_iter().flatten().find(|badge| {
            contains(monitor, *badge)
                && target(&snapshot.windows, *badge) == Some(&window)
                && !badge.intersects(rect)
                && mapped.iter().all(|p| {
                    !badge.intersects(p.target)
                        && !badge.intersects(p.badge)
                        && !rect.intersects(p.target)
                        && !rect.intersects(p.badge)
                })
        })?;
        mapped.push(callout::RenderPart {
            key: part.key,
            ordinal: index + 1,
            label: part.label,
            target: rect,
            badge,
        });
        expected.push(window);
    }
    Some((mapped, expected))
}

pub(super) fn show_diagram(
    id: &str,
    generation: u32,
    parts: Vec<DiagramPart>,
    on_closed: impl Fn(String) + Send + 'static,
    on_dismissed: impl Fn() + Send + 'static,
) -> bool {
    let snapshot = RECENT.lock().ok().and_then(|items| {
        items
            .iter()
            .find(|(known, _)| id == known)
            .map(|(_, snapshot)| snapshot.clone())
    });
    let Some(snapshot) = snapshot.filter(|entry| entry.at.elapsed() <= Duration::from_secs(90))
    else {
        return false;
    };
    let Some((mapped, expected)) = map_parts(&snapshot, parts) else {
        return false;
    };
    let geometry: Vec<_> = mapped.iter().map(|p| (p.target, p.badge)).collect();
    callout::show_set(
        generation,
        mapped,
        move || {
            let Some(layout) = native::current_layout() else {
                return false;
            };
            if layout.len() != snapshot.displays.len()
                || !snapshot
                    .displays
                    .iter()
                    .all(|display| layout.contains(display))
            {
                return false;
            }
            let Some(current) = windows() else {
                return false;
            };
            geometry
                .iter()
                .zip(&expected)
                .all(|((rect, badge), window)| {
                    target(&current, *rect) == Some(window)
                        && target(&current, *badge) == Some(window)
                })
        },
        on_closed,
        on_dismissed,
    )
    .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn bounds(left: i32, top: i32, right: i32, bottom: i32) -> DesktopRect {
        DesktopRect {
            left,
            top,
            right,
            bottom,
        }
    }
    #[test]
    fn maps_physical_pixels_on_negative_origin_and_rejects_monitor_gaps_and_seams() {
        let desktop = bounds(-1600, -200, 2400, 1800);
        let monitors = [bounds(-1600, -200, 0, 1000), bounds(0, 0, 2400, 1800)];
        let place = project(
            CalloutRect {
                x: 0.125,
                y: 0.125,
                width: 0.0625,
                height: 0.0625,
            },
            desktop,
            &monitors,
        );
        assert_eq!(place, Some(bounds(-1100, 50, -850, 175)));
        assert!(project(
            CalloutRect {
                x: 0.375,
                y: 0.125,
                width: 0.0625,
                height: 0.0625
            },
            desktop,
            &monitors
        )
        .is_none());
        assert!(project(
            CalloutRect {
                x: 0.125,
                y: 0.75,
                width: 0.0625,
                height: 0.0625
            },
            desktop,
            &monitors
        )
        .is_none());
        assert!(project(
            CalloutRect {
                x: f64::NAN,
                y: 0.,
                width: 0.0625,
                height: 0.0625
            },
            desktop,
            &monitors
        )
        .is_none());
    }
    #[test]
    fn diagram_maps_negative_origin_and_rejects_collisions_and_bad_input() {
        let desktop = bounds(-1000, -500, 0, 500);
        let window = WindowSnapshot {
            handle: 1,
            process: 2,
            thread: 3,
            rect: desktop,
            dpi: 144,
            shell: false,
        };
        let snapshot = Snapshot::new(desktop, vec![desktop], vec![], vec![window]);
        let part = |key: &str, x: f64| DiagramPart {
            key: key.into(),
            label: "Control".into(),
            confidence: 0.95,
            rect: CalloutRect {
                x,
                y: 0.4,
                width: 0.1,
                height: 0.1,
            },
        };
        let (mapped, _) = map_parts(&snapshot, vec![part("a", 0.2), part("b", 0.6)]).unwrap();
        assert_eq!(mapped[0].target, bounds(-800, -100, -700, 0));
        assert_eq!(mapped[0].ordinal, 1);
        assert_eq!(mapped[1].ordinal, 2);
        assert_eq!(mapped[0].badge.bottom, mapped[0].target.top);
        assert_eq!(mapped[0].badge.bottom - mapped[0].badge.top, 42);
        assert!(map_parts(&snapshot, vec![part("a", 0.2), part("a", 0.6)]).is_none());
        assert!(map_parts(&snapshot, vec![part("a", 0.2), part("b", 0.2)]).is_none());
        assert!(map_parts(&snapshot, vec![]).is_none());
        assert!(map_parts(
            &snapshot,
            (0..9).map(|n| part(&n.to_string(), 0.2)).collect()
        )
        .is_none());
        let mut bad = part("a", 0.2);
        bad.rect.width = 2.0;
        assert!(map_parts(&snapshot, vec![bad]).is_none());
        let mut bad = part("a", 0.2);
        bad.confidence = f64::NAN;
        assert!(map_parts(&snapshot, vec![bad]).is_none());
        let mut bad = part("a", 0.2);
        bad.label = "bad\nlabel".into();
        assert!(map_parts(&snapshot, vec![bad]).is_none());
    }

    #[test]
    fn only_selects_window_that_fully_contains_the_rect_without_front_overlap() {
        let expected = WindowSnapshot {
            handle: 1,
            process: 2,
            thread: 3,
            rect: bounds(0, 0, 100, 100),
            dpi: 144,
            shell: false,
        };
        let obscured = WindowSnapshot {
            handle: 2,
            rect: bounds(0, 0, 15, 15),
            ..expected.clone()
        };
        let rect = bounds(10, 10, 60, 60);
        assert_eq!(target(&[expected.clone()], rect).map(|w| w.handle), Some(1));
        assert!(target(&[obscured, expected], rect).is_none());
    }
}
