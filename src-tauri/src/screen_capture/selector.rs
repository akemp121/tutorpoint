use super::DesktopRect;
use std::{
    ffi::c_void,
    mem::size_of,
    ptr::{null, null_mut},
    sync::OnceLock,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM},
    Graphics::{Dwm::DwmFlush, Gdi::*},
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        Input::KeyboardAndMouse::{ReleaseCapture, SetCapture, VK_ESCAPE},
        WindowsAndMessaging::*,
    },
};

const CLASS: &[u16] = &[
    84, 117, 116, 111, 114, 112, 111, 105, 110, 116, 67, 97, 112, 116, 117, 114, 101, 79, 118, 101,
    114, 108, 97, 121, 0,
];

struct Selection {
    bounds: DesktopRect,
    start: Option<POINT>,
    current: Option<POINT>,
    result: Option<DesktopRect>,
    error: Option<String>,
}

fn dimensions(rect: DesktopRect) -> Result<(i32, i32), String> {
    let width = rect.right.checked_sub(rect.left).filter(|v| *v > 0);
    let height = rect.bottom.checked_sub(rect.top).filter(|v| *v > 0);
    match (width, height) {
        (Some(w), Some(h)) => Ok((w, h)),
        _ => Err("Invalid overlay bounds".into()),
    }
}

fn register_class() -> Result<(), String> {
    static REGISTERED: OnceLock<Result<(), String>> = OnceLock::new();
    REGISTERED
        .get_or_init(|| unsafe {
            let instance = GetModuleHandleW(null());
            if instance.is_null() {
                return Err("Could not get application instance".into());
            }
            let class = WNDCLASSW {
                lpfnWndProc: Some(window_proc),
                hInstance: instance,
                hCursor: LoadCursorW(null_mut(), IDC_CROSS),
                lpszClassName: CLASS.as_ptr(),
                ..Default::default()
            };
            if RegisterClassW(&class) == 0 {
                Err("Could not register capture overlay class".into())
            } else {
                Ok(())
            }
        })
        .clone()
}

unsafe fn create_overlay(
    rect: DesktopRect,
    state: *mut c_void,
    transparent: bool,
) -> Result<HWND, String> {
    let (width, height) = dimensions(rect)?;
    register_class()?;
    let hwnd = CreateWindowExW(
        WS_EX_LAYERED
            | WS_EX_TOPMOST
            | WS_EX_TOOLWINDOW
            | if transparent {
                WS_EX_TRANSPARENT | WS_EX_NOACTIVATE
            } else {
                0
            },
        CLASS.as_ptr(),
        CLASS.as_ptr(),
        WS_POPUP,
        rect.left,
        rect.top,
        width,
        height,
        null_mut(),
        null_mut(),
        GetModuleHandleW(null()),
        state,
    );
    if hwnd.is_null() {
        Err("Could not create capture overlay".into())
    } else {
        Ok(hwnd)
    }
}

// Pixels are premultiplied BGRA, as required by UpdateLayeredWindow.
unsafe fn paint(
    hwnd: HWND,
    rect: DesktopRect,
    selection: Option<(POINT, POINT)>,
    flash: bool,
) -> Result<(), String> {
    let (width, height) = dimensions(rect)?;
    let count = (width as usize)
        .checked_mul(height as usize)
        .ok_or("Overlay too large")?;
    let screen = GetDC(null_mut());
    if screen.is_null() {
        return Err("Could not acquire screen DC".into());
    }
    let dc = CreateCompatibleDC(screen);
    if dc.is_null() {
        ReleaseDC(null_mut(), screen);
        return Err("Could not create overlay DC".into());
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
        return Err("Could not allocate overlay bitmap".into());
    }
    let old = SelectObject(dc, bitmap);
    let pixels = std::slice::from_raw_parts_mut(bits as *mut u32, count);
    let selected = selection.map(|(a, b)| {
        (
            a.x.min(b.x) - rect.left,
            a.y.min(b.y) - rect.top,
            a.x.max(b.x) - rect.left,
            a.y.max(b.y) - rect.top,
        )
    });
    for y in 0..height {
        for x in 0..width {
            let pixel = if flash {
                let edge = x.min(y).min(width - 1 - x).min(height - 1 - y);
                let alpha = ((32 - edge).max(0) * 100 / 32) as u32;
                (alpha << 24) | (alpha << 16) | (alpha << 8) | alpha
            } else if let Some((l, t, r, b)) = selected {
                if x >= l && x < r && y >= t && y < b {
                    if x - l < 2 || r - x <= 2 || y - t < 2 || b - y <= 2 {
                        0xe0e0e0e0
                    } else {
                        0x30181818
                    }
                } else {
                    0x80404040
                }
            } else {
                0x80404040
            };
            pixels[y as usize * width as usize + x as usize] = pixel;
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
    let ok = UpdateLayeredWindow(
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
    if ok == 0 {
        Err("Could not update capture overlay".into())
    } else {
        Ok(())
    }
}

unsafe fn cursor(bounds: DesktopRect) -> Option<POINT> {
    let mut p = POINT { x: 0, y: 0 };
    if GetCursorPos(&mut p) == 0 {
        return None;
    }
    p.x = p.x.clamp(bounds.left, bounds.right);
    p.y = p.y.clamp(bounds.top, bounds.bottom);
    Some(p)
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if message == WM_NCCREATE {
        let create = &*(lparam as *const CREATESTRUCTW);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, create.lpCreateParams as isize);
    }
    let state = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut Selection;
    if !state.is_null() {
        let state = &mut *state;
        match message {
            WM_LBUTTONDOWN => {
                state.start = cursor(state.bounds);
                state.current = state.start;
                if state.start.is_some() {
                    SetCapture(hwnd);
                }
                return 0;
            }
            WM_MOUSEMOVE if state.start.is_some() => {
                state.current = cursor(state.bounds);
                if let Err(error) = paint(hwnd, state.bounds, state.start.zip(state.current), false)
                {
                    state.error = Some(error);
                    state.start = None;
                    DestroyWindow(hwnd);
                }
                return 0;
            }
            WM_LBUTTONUP if state.start.is_some() => {
                if let (Some(a), Some(b)) = (state.start, cursor(state.bounds)) {
                    state.result = Some(DesktopRect {
                        left: a.x.min(b.x),
                        top: a.y.min(b.y),
                        right: a.x.max(b.x),
                        bottom: a.y.max(b.y),
                    });
                }
                state.start = None;
                ReleaseCapture();
                DestroyWindow(hwnd);
                return 0;
            }
            WM_KEYDOWN if wparam == VK_ESCAPE as usize => {
                state.start = None;
                DestroyWindow(hwnd);
                return 0;
            }
            WM_CLOSE | WM_CAPTURECHANGED if message == WM_CLOSE || state.start.is_some() => {
                state.start = None;
                DestroyWindow(hwnd);
                return 0;
            }
            _ => {}
        }
    }
    DefWindowProcW(hwnd, message, wparam, lparam)
}

pub(super) fn select(bounds: DesktopRect) -> Result<Option<DesktopRect>, String> {
    unsafe {
        let mut state = Selection {
            bounds,
            start: None,
            current: None,
            result: None,
            error: None,
        };
        let hwnd = create_overlay(bounds, &mut state as *mut _ as *mut c_void, false)?;
        if let Err(error) = paint(hwnd, bounds, None, false) {
            DestroyWindow(hwnd);
            return Err(error);
        }
        ShowWindow(hwnd, SW_SHOW);
        SetForegroundWindow(hwnd);
        let mut message = MSG::default();
        while IsWindow(hwnd) != 0 {
            let status = GetMessageW(&mut message, null_mut(), 0, 0);
            if status <= 0 {
                DestroyWindow(hwnd);
                if status < 0 {
                    state.error = Some("Capture overlay message loop failed".into());
                } else {
                    PostQuitMessage(message.wParam as i32);
                }
                break;
            }
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        // Wait until the compositor has processed the overlay's removal before capture.
        if DwmFlush() < 0 {
            return Err("Could not synchronize capture overlay removal".into());
        }
        match state.error {
            Some(error) => Err(error),
            None => Ok(state.result),
        }
    }
}

pub(super) struct Flash {
    windows: Vec<HWND>,
}

impl Flash {
    // Construct and paint while hidden, before the capture boundary.
    pub(super) fn prepare(monitors: &[DesktopRect]) -> Result<Self, String> {
        let mut flash = Self {
            windows: Vec::new(),
        };
        unsafe {
            for &rect in monitors {
                let hwnd = create_overlay(rect, null_mut(), true)?;
                flash.windows.push(hwnd);
                paint(hwnd, rect, None, true)?;
            }
        }
        Ok(flash)
    }

    pub(super) fn show(&self) -> Result<(), String> {
        unsafe {
            for &hwnd in &self.windows {
                ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                if IsWindowVisible(hwnd) == 0 {
                    return Err("Could not show capture flash".into());
                }
            }
            if DwmFlush() < 0 {
                return Err("Could not synchronize capture flash".into());
            }
        }
        Ok(())
    }

    pub(super) fn finish(mut self) -> Result<(), String> {
        std::thread::sleep(Duration::from_millis(180));
        self.destroy()
    }

    fn destroy(&mut self) -> Result<(), String> {
        let mut failed = false;
        unsafe {
            for hwnd in self.windows.drain(..) {
                if DestroyWindow(hwnd) == 0 {
                    failed = true;
                }
            }
            if DwmFlush() < 0 {
                failed = true;
            }
        }
        if failed {
            Err("Could not remove capture flash".into())
        } else {
            Ok(())
        }
    }
}

impl Drop for Flash {
    fn drop(&mut self) {
        if !self.windows.is_empty() {
            if let Err(error) = self.destroy() {
                eprintln!("Capture flash cleanup failed: {error}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dimensions_support_negative_origins_and_reject_invalid_bounds() {
        assert_eq!(
            dimensions(DesktopRect {
                left: -100,
                top: -50,
                right: 200,
                bottom: 150
            })
            .unwrap(),
            (300, 200)
        );
        assert!(dimensions(DesktopRect {
            left: 1,
            top: 0,
            right: 1,
            bottom: 10
        })
        .is_err());
        assert!(dimensions(DesktopRect {
            left: i32::MIN,
            top: 0,
            right: i32::MAX,
            bottom: 10
        })
        .is_err());
    }
}
