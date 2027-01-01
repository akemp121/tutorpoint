//! Native callout drawing primitive. The caller must authenticate capture provenance
//! and supply a validator that fails as soon as its window or display state changes.
use super::DesktopRect;
use std::{
    cell::Cell,
    mem::size_of,
    ptr::{null, null_mut},
    sync::{
        atomic::{AtomicU64, Ordering},
        OnceLock,
    },
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM},
    Graphics::Gdi::*,
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK},
        HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2},
        WindowsAndMessaging::*,
    },
};

static GENERATION: AtomicU64 = AtomicU64::new(0);

/// Hide any existing callout. Its owning thread destroys the window promptly.
pub(super) fn dismiss() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
}

thread_local! {
    static GEOMETRY_DIRTY: Cell<bool> = const { Cell::new(false) };
    static DISPLAY_INVALIDATED: Cell<bool> = const { Cell::new(false) };
}
static CLASS_READY: OnceLock<bool> = OnceLock::new();

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_DISPLAYCHANGE | WM_DPICHANGED | WM_SETTINGCHANGE | WM_CLOSE => {
            DISPLAY_INVALIDATED.set(true);
            0
        }
        WM_NCHITTEST => HTTRANSPARENT as LRESULT,
        WM_MOUSEACTIVATE => MA_NOACTIVATE as LRESULT,
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

unsafe extern "system" fn geometry_changed(
    _: HWINEVENTHOOK,
    event: u32,
    hwnd: HWND,
    object: i32,
    child: i32,
    _: u32,
    _: u32,
) {
    if event == EVENT_SYSTEM_FOREGROUND
        || event == EVENT_SYSTEM_MINIMIZESTART
        || event == EVENT_SYSTEM_MINIMIZEEND
        || (object == OBJID_WINDOW
            && child == 0
            && (GetAncestor(hwnd, GA_ROOT) == hwnd || event == EVENT_OBJECT_DESTROY))
    {
        GEOMETRY_DIRTY.set(true);
    }
}

struct Hooks(Vec<HWINEVENTHOOK>);
impl Hooks {
    fn start() -> Result<Self, String> {
        let mut hooks = Self(Vec::new());
        for (first, last) in [
            (EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND),
            (EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND),
            (EVENT_OBJECT_CREATE, EVENT_OBJECT_LOCATIONCHANGE),
        ] {
            let hook = unsafe {
                SetWinEventHook(
                    first,
                    last,
                    null_mut(),
                    Some(geometry_changed),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                )
            };
            if hook.is_null() {
                return Err("Could not subscribe to callout invalidation events".into());
            }
            hooks.0.push(hook);
        }
        Ok(hooks)
    }
}
impl Drop for Hooks {
    fn drop(&mut self) {
        for hook in self.0.drain(..) {
            unsafe {
                UnhookWinEvent(hook);
            }
        }
    }
}

/// Geometry is revalidated only on window events; the overlay never follows the target.
pub(super) fn show(
    rect: DesktopRect,
    validate: impl Fn() -> bool + Send + 'static,
) -> Result<(), String> {
    let width = rect
        .right
        .checked_sub(rect.left)
        .filter(|n| *n >= 4)
        .ok_or("Invalid callout width")?;
    let height = rect
        .bottom
        .checked_sub(rect.top)
        .filter(|n| *n >= 4)
        .ok_or("Invalid callout height")?;
    if width > 8192 || height > 8192 {
        return Err("Callout is too large".into());
    }
    if !validate() {
        return Err("Callout provenance is no longer valid".into());
    }
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("callout-overlay".into())
        .spawn(move || {
            if unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) }
                .is_null()
            {
                let _ = tx.send(Err(
                    "Could not establish physical callout coordinates".into()
                ));
                return;
            }
            let _hooks = match Hooks::start() {
                Ok(hooks) => hooks,
                Err(error) => {
                    let _ = tx.send(Err(error));
                    return;
                }
            };
            let result = unsafe { create(rect, width, height) };
            match result {
                Ok(hwnd) => {
                    if !validate() || GENERATION.load(Ordering::SeqCst) != generation {
                        unsafe {
                            DestroyWindow(hwnd);
                        }
                        let _ = tx.send(Err("Callout provenance is no longer valid".into()));
                        return;
                    }
                    unsafe {
                        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                    }
                    let _ = tx.send(Ok(()));
                    'visible: while GENERATION.load(Ordering::SeqCst) == generation {
                        unsafe {
                            let mut msg = std::mem::zeroed();
                            while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                                if msg.message == WM_QUIT {
                                    break 'visible;
                                }
                                TranslateMessage(&msg);
                                DispatchMessageW(&msg);
                            }
                        }
                        if DISPLAY_INVALIDATED.get()
                            || (GEOMETRY_DIRTY.replace(false) && !validate())
                        {
                            break;
                        }
                        // This only services messages/dismissal, not screen readback or position polling.
                        std::thread::sleep(Duration::from_millis(30));
                    }
                    unsafe {
                        DestroyWindow(hwnd);
                    }
                }
                Err(e) => {
                    let _ = tx.send(Err(e));
                }
            }
        })
        .map_err(|e| e.to_string())?;
    rx.recv()
        .map_err(|_| "Callout renderer stopped unexpectedly".to_string())?
}

unsafe fn create(rect: DesktopRect, width: i32, height: i32) -> Result<HWND, String> {
    let class: Vec<u16> = "TutorPointVisualCallout\0".encode_utf16().collect();
    let instance = GetModuleHandleW(null());
    if !*CLASS_READY.get_or_init(|| {
        let window_class = WNDCLASSW {
            lpfnWndProc: Some(window_proc),
            hInstance: instance,
            lpszClassName: class.as_ptr(),
            ..Default::default()
        };
        RegisterClassW(&window_class) != 0
    }) {
        return Err("Could not register callout window".into());
    }
    let hwnd = CreateWindowExW(
        WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
        class.as_ptr(),
        null(),
        WS_POPUP,
        rect.left,
        rect.top,
        width,
        height,
        null_mut(),
        null_mut(),
        instance,
        null(),
    );
    if hwnd.is_null() {
        return Err("Could not create callout window".into());
    }
    let result = (|| {
        // Refuse to display where Windows cannot exclude the callout from capture.
        if SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) == 0 {
            return Err("Could not exclude callout from screen capture".into());
        }
        let screen = GetDC(null_mut());
        if screen.is_null() {
            return Err("Could not get screen DC".into());
        }
        let dc = CreateCompatibleDC(screen);
        if dc.is_null() {
            ReleaseDC(null_mut(), screen);
            return Err("Could not create callout DC".into());
        }
        let mut info = BITMAPINFO::default();
        info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = width;
        info.bmiHeader.biHeight = -height;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = BI_RGB;
        let mut bits = null_mut();
        let bitmap = CreateDIBSection(screen, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        if bitmap.is_null() || bits.is_null() {
            if !bitmap.is_null() {
                DeleteObject(bitmap);
            }
            DeleteDC(dc);
            ReleaseDC(null_mut(), screen);
            return Err("Could not allocate callout bitmap".into());
        }
        let old = SelectObject(dc, bitmap);
        let pixels =
            std::slice::from_raw_parts_mut(bits as *mut u32, width as usize * height as usize);
        for y in 0..height {
            for x in 0..width {
                pixels[y as usize * width as usize + x as usize] =
                    if x < 3 || y < 3 || x >= width - 3 || y >= height - 3 {
                        0xff00bfff
                    } else {
                        0
                    };
            }
        }
        let destination = POINT {
            x: rect.left,
            y: rect.top,
        };
        let size = SIZE {
            cx: width,
            cy: height,
        };
        let origin = POINT { x: 0, y: 0 };
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        let updated = UpdateLayeredWindow(
            hwnd,
            screen,
            &destination,
            &size,
            dc,
            &origin,
            0,
            &blend,
            ULW_ALPHA,
        );
        SelectObject(dc, old);
        DeleteObject(bitmap);
        DeleteDC(dc);
        ReleaseDC(null_mut(), screen);
        if updated == 0 {
            return Err("Could not paint callout".into());
        }
        Ok(())
    })();
    if let Err(e) = result {
        DestroyWindow(hwnd);
        Err(e)
    } else {
        Ok(hwnd)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_geometry_and_unverified_provenance() {
        let rect = DesktopRect {
            left: 0,
            top: 0,
            right: 3,
            bottom: 20,
        };
        assert!(show(rect, || true).is_err());
        let rect = DesktopRect {
            left: i32::MIN,
            top: 0,
            right: i32::MAX,
            bottom: 20,
        };
        assert!(show(rect, || true).is_err());
        let rect = DesktopRect {
            left: 0,
            top: 0,
            right: 8193,
            bottom: 20,
        };
        assert!(show(rect, || true).is_err());
        let rect = DesktopRect {
            left: -20,
            top: -20,
            right: 20,
            bottom: 20,
        };
        assert!(show(rect, || false).is_err());
    }
}
