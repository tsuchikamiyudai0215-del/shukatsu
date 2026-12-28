//! 画面の右下のアイコンと、そのメニュー・通知・「Windows と一緒に始める」。
//! アイコンの知らせは窓あての手紙（メッセージ）で届くので、見えない窓を1つ、裏の係（スレッド）で持つ。
//!   desk/tray.rs   右下のアイコンとメニュー
//!   desk/toast.rs  通知
//!   desk/auto.rs   Windows と一緒に始める
mod auto;
mod toast;
mod tray;

pub use auto::{STOWED, keep_autostart};
pub use tray::icon_side;

use crate::js::Note;
use crate::net::Wake;
use std::path::PathBuf;
use std::ptr::null_mut;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use windows::UI::Notifications::ToastNotification;
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::System::Registry::*;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

/// 窓の側でしてほしいこと
#[derive(Clone, Debug, PartialEq)]
pub enum Event { Open, Show(String), Quiet(bool), Quit }

/// 試しのアイコンや設定が、本物のものと混ざらないように分ける名前
#[derive(Clone)]
pub struct Place { pub name: String, pub dir: PathBuf }

struct Shared { events: Mutex<Vec<Event>>, wake: Wake, quiet: AtomicBool, place: Place }
impl Shared {
    fn tell(&self, e: Event) {
        self.events.lock().unwrap().push(e);
        if let Ok(w) = self.wake.lock() && let Some(f) = &*w { f(); }
    }
}
pub struct Desk { shared: Arc<Shared>, window: isize, thread: Option<std::thread::JoinHandle<()>>, notes: Vec<ToastNotification> }

/// アプリの印。iPhone は角を自分で丸く切り抜くが、Windows は四角いまま出すので、先に丸く切ったものを使う（exe の中の app.ico も同じ形）
pub const MARK: &[u8] = include_bytes!("../mark.png");
const CLASS: &str = "shukatsu-win-desk";
/// アイコンからの知らせ・もう1つ開こうとしたときの知らせ・片付け
const ICON: u32 = WM_APP + 1;
const AGAIN: u32 = WM_APP + 2;
const LEAVE: u32 = WM_APP + 3;

fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }

impl Desk {
    pub fn new(wake: Wake, place: Place, quiet: bool) -> Option<Self> {
        let shared = Arc::new(Shared { events: Default::default(), wake, quiet: quiet.into(), place });
        toast::register(&shared.place);
        let (tx, rx) = mpsc::channel();
        let s = shared.clone();
        let thread = std::thread::spawn(move || tray::run(s, tx));
        let window = rx.recv().ok().filter(|w| *w != 0)?;
        Some(Self { shared, window, thread: Some(thread), notes: Vec::new() })
    }
    pub fn take(&self) -> Vec<Event> { std::mem::take(&mut *self.shared.events.lock().unwrap()) }
    /// 通知を出す。切ってあるときは出さない
    pub fn notify(&mut self, n: &Note) {
        if self.shared.quiet.load(Ordering::Relaxed) { return; }
        match toast::toast(&self.shared, n) {
            // 押されたことを受け取るために、出した通知は手元に残しておく。古いものは手放す
            Ok(t) => { self.notes.push(t); if self.notes.len() > 60 { self.notes.remove(0); } }
            Err(e) => eprintln!("通知を出せません：{e}"),
        }
    }
}
impl Drop for Desk {
    fn drop(&mut self) {
        // SAFETY: 自分で作った窓へ知らせるだけ
        unsafe { PostMessageW(self.window as _, LEAVE, 0, 0); }
        if let Some(t) = self.thread.take() { let _ = t.join(); }
    }
}
/// もう動いている方の窓を出してもらう。いなければ false
pub fn call(place: &Place) -> bool {
    // SAFETY: 文字はどれも最後に 0 が付いている
    unsafe {
        let w = FindWindowW(wide(CLASS).as_ptr(), wide(&place.name).as_ptr());
        if w.is_null() { return false; }
        // 手前に出てよいのは、いま本人が開いたこちらだけ。その権利を渡しておく
        let mut id = 0;
        GetWindowThreadProcessId(w, &mut id);
        AllowSetForegroundWindow(id);
        PostMessageW(w, AGAIN, 0, 0) != 0
    }
}

/// Windows の設定の置き場（レジストリ）に書く。同じ値なら触らない
fn write(key: &str, name: &str, v: &str) {
    if read(key, name).as_deref() == Some(v) { return; }
    let v = wide(v);
    // SAFETY: 文字は最後に 0 が付き、長さもそれを含めて渡す
    unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, wide(key).as_ptr(), wide(name).as_ptr(), REG_SZ, v.as_ptr().cast(), (v.len() * 2) as u32); }
}
fn read(key: &str, name: &str) -> Option<String> {
    let mut b = vec![0u16; 2048];
    let mut n = (b.len() * 2) as u32;
    // SAFETY: 受け取る場所の大きさを渡し、書かれた長さだけを読む
    let r = unsafe { RegGetValueW(HKEY_CURRENT_USER, wide(key).as_ptr(), wide(name).as_ptr(), RRF_RT_REG_SZ, null_mut(), b.as_mut_ptr().cast(), &mut n) };
    (r == ERROR_SUCCESS).then(|| String::from_utf16_lossy(&b[..(n as usize / 2).saturating_sub(1)]))
}

#[cfg(test)]
mod tests {
    /// 四隅が透けていないと、タスクバーで黒い四角に見える
    #[test]
    fn 印の四隅は丸く切ってある() {
        for b in [super::MARK, include_bytes!("../app.ico")] {
            let i = image::load_from_memory(b).unwrap().into_rgba8();
            let (w, h) = i.dimensions();
            let a = |x: u32, y: u32| i.get_pixel(x, y)[3];
            assert!([a(0, 0), a(w - 1, 0), a(0, h - 1), a(w - 1, h - 1)] == [0; 4] && [a(w / 2, 0), a(0, h / 2)] == [255; 2], "{w}");
        }
    }
}
