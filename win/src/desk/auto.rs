//! Windows と一緒に始める。
use super::{Place, read, wide, write};
use windows_sys::Win32::System::Registry::*;

const RUN: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
/// 窓を出さずに、右下のアイコンだけで始める
pub const STOWED: &str = "--tray";
fn command() -> Option<String> { Some(format!("\"{}\" {STOWED}", std::env::current_exe().ok()?.to_str()?)) }
pub(super) fn autostart(p: &Place) -> Option<String> { read(RUN, &p.name) }
pub(super) fn set_autostart(p: &Place, on: bool) {
    if on { if let Some(c) = command() { write(RUN, &p.name, &c); } } else {
        // SAFETY: 文字は最後に 0 が付いている
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, wide(RUN).as_ptr(), wide(&p.name).as_ptr()); }
    }
}
/// アプリの置き場所を変えたあとも、次から正しい方が始まるようにする
pub fn keep_autostart(p: &Place) { if autostart(p).is_some_and(|c| Some(c) != command()) { set_autostart(p, true); } }
