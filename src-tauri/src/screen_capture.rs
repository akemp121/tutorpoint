use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureMonitor {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRegion {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

pub struct CapturedScreen {
    pub png: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub region: Option<CaptureRegion>,
    pub flash_warning: Option<String>,
    #[cfg(windows)]
    provenance: Option<provenance::Snapshot>,
}

#[cfg(windows)]
mod callout;
#[cfg(windows)]
mod provenance;
#[cfg(windows)]
mod selector;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct DesktopRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl DesktopRect {
    fn normalized(self) -> Self {
        Self {
            left: self.left.min(self.right),
            top: self.top.min(self.bottom),
            right: self.left.max(self.right),
            bottom: self.top.max(self.bottom),
        }
    }
    fn intersects(self, other: Self) -> bool {
        self.left < other.right
            && self.right > other.left
            && self.top < other.bottom
            && self.bottom > other.top
    }
    fn region(self, bounds: Self) -> Result<CaptureRegion, String> {
        let r = self.normalized();
        let width = i64::from(r.right) - i64::from(r.left);
        let height = i64::from(r.bottom) - i64::from(r.top);
        if width < 4
            || height < 4
            || r.left < bounds.left
            || r.top < bounds.top
            || r.right > bounds.right
            || r.bottom > bounds.bottom
        {
            return Err("Capture region must be at least 4 pixels and inside the desktop".into());
        }
        Ok(CaptureRegion {
            x: (i64::from(r.left) - i64::from(bounds.left)) as u32,
            y: (i64::from(r.top) - i64::from(bounds.top)) as u32,
            width: width as u32,
            height: height as u32,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct DisplayGeometry {
    id: String,
    rect: DesktopRect,
}

fn enabled_geometry(
    displays: &[DisplayGeometry],
    disabled: &[String],
) -> Result<(DesktopRect, Vec<DesktopRect>), String> {
    // Ambiguous monitor identities or malformed bounds make topology comparisons unsafe.
    for (index, display) in displays.iter().enumerate() {
        if display.id.is_empty()
            || displays[..index].iter().any(|other| other.id == display.id)
            || display.rect.right <= display.rect.left
            || display.rect.bottom <= display.rect.top
        {
            return Err("Invalid or ambiguous display geometry".into());
        }
    }
    let enabled: Vec<_> = displays
        .iter()
        .filter(|m| !disabled.contains(&m.id))
        .map(|m| m.rect)
        .collect();
    let first = *enabled
        .first()
        .ok_or("No enabled monitors available for capture")?;
    let bounds = enabled.iter().skip(1).fold(first, |a, r| DesktopRect {
        left: a.left.min(r.left),
        top: a.top.min(r.top),
        right: a.right.max(r.right),
        bottom: a.bottom.max(r.bottom),
    });
    // GDI and overlay coordinates use signed dimensions, even on desktops with
    // negative origins. Reject extents that cannot be represented without overflow.
    if bounds.right.checked_sub(bounds.left).is_none()
        || bounds.bottom.checked_sub(bounds.top).is_none()
    {
        return Err("Desktop geometry exceeds supported dimensions".into());
    }
    Ok((bounds, enabled))
}

fn selection_region(
    selection: DesktopRect,
    bounds: DesktopRect,
    enabled: &[DesktopRect],
    displays: &[DisplayGeometry],
    disabled: &[String],
) -> Result<Option<CaptureRegion>, String> {
    let r = selection.normalized();
    if i64::from(r.right) - i64::from(r.left) < 4 || i64::from(r.bottom) - i64::from(r.top) < 4 {
        return Ok(None);
    }
    let region = r.region(bounds)?;
    if displays
        .iter()
        .any(|m| disabled.contains(&m.id) && r.intersects(m.rect))
    {
        return Err("Capture intersects a disabled monitor".into());
    }
    if !enabled.iter().any(|m| r.intersects(*m)) {
        return Err("Capture must intersect an enabled monitor".into());
    }
    Ok(Some(region))
}

fn copy_monitor_pixels(
    pixels: &mut [u8],
    width: usize,
    bounds: DesktopRect,
    r: DesktopRect,
    source: &[u8],
) {
    let w = (i64::from(r.right) - i64::from(r.left)) as usize;
    let h = (i64::from(r.bottom) - i64::from(r.top)) as usize;
    let x = (i64::from(r.left) - i64::from(bounds.left)) as usize;
    let y = (i64::from(r.top) - i64::from(bounds.top)) as usize;
    for row in 0..h {
        let dst = ((y + row) * width + x) * 4;
        let src = row * w * 4;
        for (out, input) in pixels[dst..dst + w * 4]
            .chunks_exact_mut(4)
            .zip(source[src..src + w * 4].chunks_exact(4))
        {
            out.copy_from_slice(&[input[2], input[1], input[0], 255]);
        }
    }
}

// Always restore suppressed windows, including when pixel acquisition fails.
fn with_restoration<T>(
    acquire: impl FnOnce() -> Result<T, String>,
    restore: impl FnOnce() -> Result<(), String>,
) -> Result<T, String> {
    let result = acquire();
    restore().map_err(|e| format!("Unable to restore application windows: {e}"))?;
    result
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::{
        mem::{size_of, zeroed},
        ptr::{null, null_mut},
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc,
        },
    };
    use tauri::Manager;
    use windows_sys::Win32::{
        Foundation::{LPARAM, RECT},
        Graphics::{
            Dwm::{
                DwmFlush, DwmGetWindowAttribute, DwmSetWindowAttribute, DWMWA_CLOAK, DWMWA_CLOAKED,
            },
            Gdi::*,
        },
        UI::{
            HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2},
            WindowsAndMessaging::{
                GetForegroundWindow, IsIconic, IsWindow, IsWindowVisible, SetForegroundWindow,
                ShowWindow, SW_HIDE, SW_SHOWNOACTIVATE,
            },
        },
    };

    static CAPTURING: AtomicBool = AtomicBool::new(false);
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            CAPTURING.store(false, Ordering::Release);
        }
    }
    struct Monitor {
        info: CaptureMonitor,
        rect: DesktopRect,
    }
    fn wide(s: &[u16]) -> String {
        String::from_utf16_lossy(&s[..s.iter().position(|c| *c == 0).unwrap_or(s.len())])
    }
    unsafe extern "system" fn enumerate(h: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> i32 {
        let monitors = &mut *(data as *mut Vec<Monitor>);
        let mut info: MONITORINFOEXW = zeroed();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(h, &mut info.monitorInfo) == 0 {
            return 0;
        }
        let mut device: DISPLAY_DEVICEW = zeroed();
        device.cb = size_of::<DISPLAY_DEVICEW>() as u32;
        let found = EnumDisplayDevicesW(info.szDevice.as_ptr(), 0, &mut device, 1) != 0;
        let fallback = wide(&info.szDevice);
        let id = if found {
            wide(&device.DeviceID)
        } else {
            String::new()
        };
        let name = if found {
            wide(&device.DeviceString)
        } else {
            String::new()
        };
        let r = info.monitorInfo.rcMonitor;
        let display = fallback
            .strip_prefix(r"\\.\DISPLAY")
            .map_or_else(|| fallback.clone(), |number| format!("Display {number}"));
        let label = if name.is_empty() {
            display
        } else {
            format!("{display} — {name}")
        };
        monitors.push(Monitor {
            info: CaptureMonitor {
                id: if id.is_empty() { fallback.clone() } else { id },
                name: label,
            },
            rect: DesktopRect {
                left: r.left,
                top: r.top,
                right: r.right,
                bottom: r.bottom,
            },
        });
        1
    }
    fn monitors() -> Result<Vec<Monitor>, String> {
        let mut list = Vec::new();
        if unsafe {
            EnumDisplayMonitors(
                null_mut(),
                null(),
                Some(enumerate),
                &mut list as *mut _ as LPARAM,
            )
        } == 0
            || list.is_empty()
        {
            return Err("Unable to enumerate displays".into());
        }
        Ok(list)
    }
    pub fn list() -> Result<Vec<CaptureMonitor>, String> {
        Ok(monitors()?.into_iter().map(|m| m.info).collect())
    }

    struct ForegroundGuard(windows_sys::Win32::Foundation::HWND);
    impl ForegroundGuard {
        fn restore(&self) {
            unsafe {
                if !self.0.is_null() && IsWindow(self.0) != 0 {
                    SetForegroundWindow(self.0);
                }
            }
        }
    }
    impl Drop for ForegroundGuard {
        fn drop(&mut self) {
            self.restore();
        }
    }

    struct DpiGuard(windows_sys::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT);
    impl DpiGuard {
        fn new() -> Result<Self, String> {
            let previous =
                unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
            if previous.is_null() {
                Err("Unable to set capture DPI awareness".into())
            } else {
                Ok(Self(previous))
            }
        }
    }
    impl Drop for DpiGuard {
        fn drop(&mut self) {
            unsafe {
                SetThreadDpiAwarenessContext(self.0);
            }
        }
    }

    // Signal only after all enabled monitors have been read; cue failure is nonfatal.
    fn readback_then_signal<T>(
        readback: impl FnOnce() -> Result<T, String>,
        signal: impl FnOnce() -> Result<(), String>,
    ) -> Result<(T, Option<String>), String> {
        let pixels = readback()?;
        Ok((pixels, signal().err()))
    }

    type Pixels = (Vec<u8>, u32, u32);

    fn capture(
        bounds: DesktopRect,
        enabled: &[DesktopRect],
        signal: impl FnOnce() -> Result<(), String>,
    ) -> Result<(Pixels, Option<String>), String> {
        let mut signal = Some(signal);
        let mut signal_error = None;
        let width = bounds
            .right
            .checked_sub(bounds.left)
            .filter(|n| *n > 0)
            .ok_or("Invalid capture bounds")? as u32;
        let height = bounds
            .bottom
            .checked_sub(bounds.top)
            .filter(|n| *n > 0)
            .ok_or("Invalid capture bounds")? as u32;
        let len = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or("Capture is too large")?;
        let mut pixels = vec![0u8; len];
        for pixel in pixels.chunks_exact_mut(4) {
            pixel[3] = 255;
        }
        unsafe {
            let dc = GetDC(null_mut());
            if dc.is_null() {
                return Err("Unable to obtain screen DC".into());
            }
            let mem = CreateCompatibleDC(dc);
            if mem.is_null() {
                ReleaseDC(null_mut(), dc);
                return Err("Unable to create capture DC".into());
            }
            let result: Result<(), String> = (|| {
                for (index, &r) in enabled.iter().enumerate() {
                    let w = r
                        .right
                        .checked_sub(r.left)
                        .filter(|n| *n > 0)
                        .ok_or("Invalid monitor bounds")?;
                    let h = r
                        .bottom
                        .checked_sub(r.top)
                        .filter(|n| *n > 0)
                        .ok_or("Invalid monitor bounds")?;
                    let size = (w as usize)
                        .checked_mul(h as usize)
                        .and_then(|n| n.checked_mul(4))
                        .ok_or("Capture is too large")?;
                    let mut monitor_pixels = vec![0u8; size];
                    let bitmap = CreateCompatibleBitmap(dc, w, h);
                    if bitmap.is_null() {
                        return Err("Unable to create capture bitmap".into());
                    }
                    let old = SelectObject(mem, bitmap);
                    let copied = BitBlt(mem, 0, 0, w, h, dc, r.left, r.top, SRCCOPY | CAPTUREBLT);
                    SelectObject(mem, old);
                    let mut bmi: BITMAPINFO = zeroed();
                    bmi.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
                    bmi.bmiHeader.biWidth = w;
                    bmi.bmiHeader.biHeight = -h;
                    bmi.bmiHeader.biPlanes = 1;
                    bmi.bmiHeader.biBitCount = 32;
                    bmi.bmiHeader.biCompression = BI_RGB;
                    let lines = if copied != 0 {
                        GetDIBits(
                            mem,
                            bitmap,
                            0,
                            h as u32,
                            monitor_pixels.as_mut_ptr().cast(),
                            &mut bmi,
                            DIB_RGB_COLORS,
                        )
                    } else {
                        0
                    };
                    DeleteObject(bitmap);
                    let (_, error) = readback_then_signal(
                        || {
                            if lines == h {
                                Ok(())
                            } else {
                                Err("Unable to capture screen pixels".into())
                            }
                        },
                        || {
                            // All desktop reads are now immutable. Do not delay the cue
                            // for assembly of the final monitor's output pixels.
                            if index + 1 == enabled.len() {
                                if let Some(signal) = signal.take() {
                                    return signal();
                                }
                            }
                            Ok(())
                        },
                    )?;
                    if error.is_some() {
                        signal_error = error;
                    }
                    copy_monitor_pixels(&mut pixels, width as usize, bounds, r, &monitor_pixels);
                }
                Ok(())
            })();
            DeleteDC(mem);
            ReleaseDC(null_mut(), dc);
            result?;
        }
        Ok(((pixels, width, height), signal_error))
    }
    fn encode(
        pixels: Vec<u8>,
        width: u32,
        height: u32,
        region: Option<CaptureRegion>,
    ) -> Result<CapturedScreen, String> {
        let mut png = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
            writer
                .write_image_data(&pixels)
                .map_err(|e| e.to_string())?;
        }
        Ok(CapturedScreen {
            png,
            width,
            height,
            region,
            flash_warning: None,
            provenance: None,
        })
    }
    fn on_main<T: Send + 'static>(
        app: &tauri::AppHandle,
        f: impl FnOnce() -> T + Send + 'static,
    ) -> Result<T, String> {
        let (tx, rx) = mpsc::sync_channel(1);
        app.run_on_main_thread(move || {
            let _ = tx.send(f());
        })
        .map_err(|e| e.to_string())?;
        rx.recv().map_err(|e| e.to_string())
    }
    struct SuppressedWindow {
        handle: isize,
        cloaked: bool,
    }

    // Called on the window-owning thread. Restore only the visibility change we made.
    fn restore_windows(windows: &[SuppressedWindow]) -> Result<(), String> {
        let mut failed = false;
        for window in windows.iter().rev() {
            let hwnd = window.handle as windows_sys::Win32::Foundation::HWND;
            unsafe {
                if IsWindow(hwnd) == 0 {
                    continue;
                }
                if window.cloaked {
                    let value = 0i32;
                    if DwmSetWindowAttribute(
                        hwnd,
                        DWMWA_CLOAK as u32,
                        (&value as *const i32).cast(),
                        size_of::<i32>() as u32,
                    ) < 0
                    {
                        failed = true;
                    }
                } else {
                    ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                    if IsWindowVisible(hwnd) == 0 {
                        failed = true;
                    }
                }
            }
        }
        if failed {
            Err("Unable to restore application window state".into())
        } else {
            Ok(())
        }
    }
    fn run(
        app: tauri::AppHandle,
        disabled: Vec<String>,
        automatic: bool,
    ) -> Result<Option<CapturedScreen>, String> {
        CAPTURING
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .map_err(|_| "A capture is already in progress")?;
        let _guard = Guard;
        callout::dismiss();
        let _dpi = DpiGuard::new()?;
        let foreground = ForegroundGuard(unsafe { GetForegroundWindow() });
        let result = (|| {
            let displays: Vec<_> = monitors()?
                .iter()
                .map(|m| DisplayGeometry {
                    id: m.info.id.clone(),
                    rect: m.rect,
                })
                .collect();
            let (desktop, enabled) = enabled_geometry(&displays, &disabled)?;
            let region = if automatic {
                None
            } else {
                let Some(selection) = selector::select(desktop)? else {
                    return Ok(None);
                };
                foreground.restore();
                let Some(region) =
                    selection_region(selection, desktop, &enabled, &displays, &disabled)?
                else {
                    return Ok(None);
                };
                Some(region)
            };
            let topology_unchanged = || -> Result<bool, String> {
                let current = monitors()?;
                Ok(displays.len() == current.len()
                    && displays.iter().all(|display| {
                        current.iter().any(|monitor| {
                            display.id == monitor.info.id && display.rect == monitor.rect
                        })
                    }))
            };
            // Don't retain pixels obtained with stale display permissions or coordinates.
            if !topology_unchanged()? {
                return Ok(None);
            }
            let mut flash_warning = None;
            let mut flash = if automatic {
                match selector::Flash::prepare(&enabled) {
                    Ok(flash) => Some(flash),
                    Err(error) => {
                        flash_warning = Some(format!("Capture flash unavailable: {error}"));
                        None
                    }
                }
            } else {
                None
            };
            // Suppress only during readback, leaving the picker and window identity intact.
            let app2 = app.clone();
            let hidden = on_main(&app, move || -> Result<Vec<SuppressedWindow>, String> {
                let mut hidden = Vec::new();
                let result = (|| -> Result<(), String> {
                    for window in app2.webview_windows().into_values() {
                        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0
                            as windows_sys::Win32::Foundation::HWND;
                        unsafe {
                            if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                                continue;
                            }
                            let mut already_cloaked = 0i32;
                            if DwmGetWindowAttribute(
                                hwnd,
                                DWMWA_CLOAKED as u32,
                                (&mut already_cloaked as *mut i32).cast(),
                                size_of::<i32>() as u32,
                            ) < 0
                            {
                                return Err("Unable to query application window cloak state".into());
                            }
                            if already_cloaked != 0 {
                                continue;
                            }
                            let cloak = 1i32;
                            let cloaked = DwmSetWindowAttribute(
                                hwnd,
                                DWMWA_CLOAK as u32,
                                (&cloak as *const i32).cast(),
                                size_of::<i32>() as u32,
                            ) >= 0;
                            hidden.push(SuppressedWindow {
                                handle: hwnd as isize,
                                cloaked,
                            });
                            if !cloaked {
                                ShowWindow(hwnd, SW_HIDE);
                                if IsWindowVisible(hwnd) != 0 {
                                    return Err("Unable to hide application window".into());
                                }
                            }
                        }
                    }
                    Ok(())
                })();
                if let Err(error) = result {
                    restore_windows(&hidden)?;
                    return Err(error);
                }
                Ok(hidden)
            })??;
            let ((pixels, width, height), windows) = with_restoration(
                || {
                    if unsafe { DwmFlush() } < 0 {
                        return Err("Could not synchronize windows before capture".into());
                    }
                    // DwmFlush alone can precede the desktop frame reflecting suppression.
                    std::thread::sleep(std::time::Duration::from_millis(100));
                    if unsafe { DwmFlush() } < 0 {
                        return Err("Could not synchronize hidden desktop before capture".into());
                    }
                    let before = provenance::windows();
                    let started = std::time::Instant::now();
                    let mut readback_done = None;
                    let mut signal_done = None;
                    let (pixels, signal_error) = capture(desktop, &enabled, || {
                        readback_done = Some(started.elapsed());
                        let result = match flash.as_ref() {
                            Some(overlay) => overlay.show(),
                            None => Ok(()),
                        };
                        signal_done = Some(started.elapsed());
                        result
                    })?;
                    if let Some(error) = signal_error {
                        flash_warning = Some(format!("Capture flash unavailable: {error}"));
                        flash = None;
                    }
                    if automatic {
                        let readback_done = readback_done.unwrap_or_default();
                        let timestamp = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .unwrap_or_default();
                        eprintln!("Automatic capture timing: observed_unix_ms={}, readback={}ms, flash synchronization={}ms after readback (not physical scanout)", timestamp.as_millis(), readback_done.as_millis(), signal_done.unwrap_or(readback_done).saturating_sub(readback_done).as_millis());
                    }
                    let windows =
                        before.filter(|windows| provenance::windows().as_ref() == Some(windows));
                    Ok((pixels, windows))
                },
                || on_main(&app, move || restore_windows(&hidden))?,
            )?;
            if let Some(overlay) = flash {
                if let Err(error) = overlay.finish() {
                    flash_warning = Some(format!("Capture flash cleanup failed: {error}"));
                }
            }
            if let Some(ref warning) = flash_warning {
                eprintln!("{warning}");
            }
            drop(foreground);
            let mut image = encode(pixels, width, height, region)?;
            image.flash_warning = flash_warning;
            image.provenance = windows.map(|windows| {
                provenance::Snapshot::new(desktop, enabled.clone(), displays.clone(), windows)
            });
            if !topology_unchanged()? {
                return Ok(None);
            }
            Ok(Some(image))
        })();
        result
    }
    #[cfg(test)]
    mod sequencing_tests {
        use super::readback_then_signal;
        use std::cell::RefCell;

        #[test]
        fn signal_follows_complete_readback_and_failure_is_nonfatal() {
            let events = RefCell::new(Vec::new());
            let result = readback_then_signal(
                || {
                    events.borrow_mut().extend(["monitor 1", "monitor 2"]);
                    Ok(42)
                },
                || {
                    events.borrow_mut().push("flash");
                    Err("show failed".into())
                },
            )
            .unwrap();
            assert_eq!(result, (42, Some("show failed".into())));
            assert_eq!(*events.borrow(), ["monitor 1", "monitor 2", "flash"]);
        }

        #[test]
        fn failed_readback_never_shows_flash() {
            let result = readback_then_signal::<()>(
                || Err("readback failed".into()),
                || panic!("flash must not be shown"),
            );
            assert_eq!(result, Err("readback failed".into()));
        }
    }
    pub(super) fn current_layout() -> Option<Vec<DisplayGeometry>> {
        let _dpi = DpiGuard::new().ok()?;
        Some(
            monitors()
                .ok()?
                .into_iter()
                .map(|monitor| DisplayGeometry {
                    id: monitor.info.id,
                    rect: monitor.rect,
                })
                .collect(),
        )
    }
    pub async fn select(
        app: tauri::AppHandle,
        disabled: Vec<String>,
        automatic: bool,
    ) -> Result<Option<CapturedScreen>, String> {
        tauri::async_runtime::spawn_blocking(move || run(app, disabled, automatic))
            .await
            .map_err(|e| e.to_string())?
    }
}

#[tauri::command]
pub fn list_capture_monitors() -> Result<Vec<CaptureMonitor>, String> {
    #[cfg(windows)]
    {
        native::list()
    }
    #[cfg(not(windows))]
    {
        Err("Screen capture is only supported on Windows".into())
    }
}

pub async fn select_region(
    app: tauri::AppHandle,
    disabled_monitor_ids: Vec<String>,
) -> Result<Option<CapturedScreen>, String> {
    #[cfg(windows)]
    {
        native::select(app, disabled_monitor_ids, false).await
    }
    #[cfg(not(windows))]
    {
        let _ = (app, disabled_monitor_ids);
        Err("Screen capture is only supported on Windows".into())
    }
}

#[allow(dead_code)]
pub async fn automatic_capture(
    app: tauri::AppHandle,
    disabled_monitor_ids: Vec<String>,
) -> Result<Option<CapturedScreen>, String> {
    #[cfg(windows)]
    {
        native::select(app, disabled_monitor_ids, true).await
    }
    #[cfg(not(windows))]
    {
        let _ = (app, disabled_monitor_ids);
        Err("Screen capture is only supported on Windows".into())
    }
}

pub fn remember_capture(id: &str, image: CapturedScreen) {
    #[cfg(windows)]
    if let Some(snapshot) = image.provenance {
        provenance::remember(id, snapshot);
    }
    #[cfg(not(windows))]
    let _ = (id, image);
}

#[derive(Deserialize)]
pub struct CalloutRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[tauri::command]
pub async fn show_visual_callout(capture_id: String, rect: CalloutRect) -> bool {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || provenance::show(&capture_id, rect))
            .await
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        let _ = (capture_id, rect.x, rect.y, rect.width, rect.height);
        false
    }
}

#[derive(Deserialize)]
pub struct DiagramPart {
    key: String,
    label: String,
    confidence: f64,
    rect: CalloutRect,
}

#[tauri::command]
pub async fn show_visual_diagram(
    app: tauri::AppHandle,
    generation: u32,
    capture_id: String,
    parts: Vec<DiagramPart>,
) -> bool {
    #[cfg(windows)]
    {
        use tauri::Emitter;
        #[derive(Clone, Serialize)]
        struct Closed {
            generation: u32,
            key: String,
        }
        #[derive(Clone, Serialize)]
        struct Dismissed {
            generation: u32,
        }
        tauri::async_runtime::spawn_blocking(move || {
            let closed_app = app.clone();
            provenance::show_diagram(
                &capture_id,
                generation,
                parts,
                move |key| {
                    let _ = closed_app.emit("visual-callout-closed", Closed { generation, key });
                },
                move || {
                    let _ = app.emit("visual-diagram-dismissed", Dismissed { generation });
                },
            )
        })
        .await
        .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, generation, capture_id, parts);
        false
    }
}

#[tauri::command]
pub fn close_visual_callout_item(generation: u32, key: String) {
    #[cfg(windows)]
    {
        callout::close_item(generation, &key);
    }
    #[cfg(not(windows))]
    let _ = (generation, key);
}

#[tauri::command]
pub fn dismiss_visual_callout() {
    #[cfg(windows)]
    callout::dismiss();
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> DesktopRect {
        DesktopRect {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn restoration_runs_after_success_and_failure() {
        use std::cell::Cell;
        for fail in [false, true] {
            let restored = Cell::new(false);
            let result = with_restoration(
                || {
                    if fail {
                        Err("readback failed".into())
                    } else {
                        Ok(42)
                    }
                },
                || {
                    restored.set(true);
                    Ok(())
                },
            );
            assert!(restored.get());
            assert_eq!(result.is_err(), fail);
        }
        assert!(with_restoration(|| Ok(()), || Err("restore failed".into())).is_err());
    }

    #[test]
    fn configuration_and_manual_selection_respect_enabled_displays() {
        let displays = vec![
            DisplayGeometry {
                id: "left".into(),
                rect: rect(-10, 0, 0, 10),
            },
            DisplayGeometry {
                id: "middle".into(),
                rect: rect(0, 0, 10, 10),
            },
            DisplayGeometry {
                id: "right".into(),
                rect: rect(10, 0, 20, 10),
            },
        ];
        let disabled = vec!["middle".into()];
        let (bounds, enabled) = enabled_geometry(&displays, &disabled).unwrap();
        assert_eq!(bounds, rect(-10, 0, 20, 10));
        assert_eq!(enabled, vec![displays[0].rect, displays[2].rect]);
        assert!(
            selection_region(rect(-5, 0, 15, 5), bounds, &enabled, &displays, &disabled).is_err()
        );
        assert!(
            selection_region(rect(-10, 0, -7, 5), bounds, &enabled, &displays, &disabled)
                .unwrap()
                .is_none()
        );
        let region = selection_region(rect(-10, 0, -5, 5), bounds, &enabled, &displays, &disabled)
            .unwrap()
            .unwrap();
        assert_eq!(
            (region.x, region.y, region.width, region.height),
            (0, 0, 5, 5)
        );
        assert!(
            enabled_geometry(&displays, &["left".into(), "middle".into(), "right".into()]).is_err()
        );
        let gaps = vec![displays[0].clone(), displays[2].clone()];
        let (bounds, enabled) = enabled_geometry(&gaps, &[]).unwrap();
        assert!(selection_region(rect(1, 0, 9, 5), bounds, &enabled, &gaps, &[]).is_err());
    }

    #[test]
    fn display_geometry_rejects_ambiguous_invalid_and_overflowing_topology() {
        let display = |id: &str, rect| DisplayGeometry {
            id: id.into(),
            rect,
        };
        assert!(enabled_geometry(&[display("", rect(0, 0, 10, 10))], &[]).is_err());
        assert!(enabled_geometry(
            &[
                display("a", rect(0, 0, 10, 10)),
                display("a", rect(10, 0, 20, 10))
            ],
            &[]
        )
        .is_err());
        assert!(enabled_geometry(&[display("a", rect(10, 0, 0, 10))], &[]).is_err());
        assert!(enabled_geometry(
            &[
                display("a", rect(i32::MIN, 0, 0, 10)),
                display("b", rect(0, 0, i32::MAX, 10))
            ],
            &[]
        )
        .is_err());
        let (bounds, _) = enabled_geometry(
            &[
                display("a", rect(-1920, -200, 0, 880)),
                display("b", rect(0, 0, 2560, 1440)),
            ],
            &[],
        )
        .unwrap();
        assert_eq!(bounds, rect(-1920, -200, 2560, 1440));
    }

    #[test]
    fn monitor_pixel_copy_preserves_black_gaps_and_disabled_regions() {
        let bounds = rect(-1, 0, 4, 1);
        let mut pixels = vec![0, 0, 0, 255].repeat(5);
        copy_monitor_pixels(&mut pixels, 5, bounds, rect(-1, 0, 0, 1), &[1, 2, 3, 0]);
        copy_monitor_pixels(&mut pixels, 5, bounds, rect(3, 0, 4, 1), &[4, 5, 6, 0]);
        assert_eq!(
            pixels,
            vec![3, 2, 1, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 6, 5, 4, 255]
        );
    }

    #[test]
    fn geometry_normalizes_and_offsets() {
        let bounds = DesktopRect {
            left: -100,
            top: -50,
            right: 200,
            bottom: 150,
        };
        let r = DesktopRect {
            left: 20,
            top: 30,
            right: -10,
            bottom: -20,
        }
        .region(bounds)
        .unwrap();
        assert_eq!((r.x, r.y, r.width, r.height), (90, 30, 30, 50));
    }
    #[test]
    fn geometry_rejects_small_and_outside_and_detects_overlap() {
        let b = DesktopRect {
            left: 0,
            top: 0,
            right: 100,
            bottom: 100,
        };
        assert!(DesktopRect {
            left: 0,
            top: 0,
            right: 3,
            bottom: 4
        }
        .region(b)
        .is_err());
        assert!(DesktopRect {
            left: -1,
            top: 0,
            right: 4,
            bottom: 4
        }
        .region(b)
        .is_err());
        assert!(!b.intersects(DesktopRect {
            left: 100,
            top: 0,
            right: 110,
            bottom: 10
        }));
        assert!(b.intersects(DesktopRect {
            left: 99,
            top: 0,
            right: 110,
            bottom: 10
        }));
    }
}
