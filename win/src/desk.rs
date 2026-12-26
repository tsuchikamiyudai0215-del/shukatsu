//! 画面の右下のアイコンと、そのメニュー・通知・「Windows と一緒に始める」。
//! アイコンの知らせは窓あての手紙（メッセージ）で届くので、見えない窓を1つ、裏の係（スレッド）で持つ。
use crate::js::Note;
use crate::net::Wake;
use std::path::PathBuf;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{NotificationSetting, ToastActivatedEventArgs, ToastNotification, ToastNotificationManager};
use windows::core::{HSTRING, IInspectable, Interface};
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Registry::*;
use windows_sys::Win32::UI::Shell::*;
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

const CLASS: &str = "shukatsu-win-desk";
/// アイコンからの知らせ・もう1つ開こうとしたときの知らせ・片付け
const ICON: u32 = WM_APP + 1;
const AGAIN: u32 = WM_APP + 2;
const LEAVE: u32 = WM_APP + 3;
/// Enter キーでアイコンを選んだときの知らせ（NINF_KEY を足したもの）
const NIN_KEYSELECT: u32 = NIN_SELECT | 1;
const OPEN: usize = 1;
const TELL: usize = 2;
const AUTO: usize = 3;
const QUIT: usize = 4;

fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }

impl Desk {
    pub fn new(wake: Wake, place: Place, quiet: bool) -> Option<Self> {
        let shared = Arc::new(Shared { events: Default::default(), wake, quiet: quiet.into(), place });
        register(&shared.place);
        let (tx, rx) = mpsc::channel();
        let s = shared.clone();
        let thread = std::thread::spawn(move || run(s, tx));
        let window = rx.recv().ok().filter(|w| *w != 0)?;
        Some(Self { shared, window, thread: Some(thread), notes: Vec::new() })
    }
    pub fn take(&self) -> Vec<Event> { std::mem::take(&mut *self.shared.events.lock().unwrap()) }
    /// 通知を出す。切ってあるときは出さない
    pub fn notify(&mut self, n: &Note) {
        if self.shared.quiet.load(Ordering::Relaxed) { return; }
        match toast(&self.shared, n) {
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

// ---------- 右下のアイコン ----------
thread_local! { static ME: std::cell::RefCell<Option<Tray>> = const { std::cell::RefCell::new(None) }; }
struct Tray { shared: Arc<Shared>, icon: HICON, taskbar: u32 }

/// Windows がいま使う、印の1辺の点の数
pub fn icon_side(small: bool) -> u32 {
    // SAFETY: 数を聞くだけ
    unsafe { GetSystemMetrics(if small { SM_CXSMICON } else { SM_CXICON }) }.clamp(16, 180) as u32
}
/// アプリの印を、いまの画面の倍率に合う大きさで作る
fn icon() -> HICON {
    // SAFETY: 渡すのは手元の PNG。Windows が写し取る
    unsafe {
        let n = icon_side(true);
        let Ok(i) = image::load_from_memory(include_bytes!("../../v2/icons/icon-192.png")) else { return null_mut() };
        let mut png = Vec::new();
        if i.resize_exact(n, n, image::imageops::FilterType::Lanczos3).into_rgba8().write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).is_err() { return null_mut(); }
        CreateIconFromResourceEx(png.as_ptr(), png.len() as u32, 1, 0x30000, n as i32, n as i32, LR_DEFAULTCOLOR)
    }
}
fn data(w: HWND, icon: HICON) -> NOTIFYICONDATAW {
    let mut d = NOTIFYICONDATAW { cbSize: size_of::<NOTIFYICONDATAW>() as u32, hWnd: w, uID: 1, uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP, uCallbackMessage: ICON, hIcon: icon, ..Default::default() };
    let tip = wide("就活");
    d.szTip[..tip.len()].copy_from_slice(&tip);
    d.Anonymous.uVersion = NOTIFYICON_VERSION_4;
    d
}
fn put(w: HWND, icon: HICON) {
    let d = data(w, icon);
    // SAFETY: d は呼び終わるまで生きている
    unsafe { Shell_NotifyIconW(NIM_ADD, &d); Shell_NotifyIconW(NIM_SETVERSION, &d); }
}
fn run(shared: Arc<Shared>, tx: mpsc::Sender<isize>) {
    // SAFETY: 窓の作り方の決まりどおり。文字は最後に 0 が付き、窓の処理（on）は終わるまでずっとある
    unsafe {
        let (class, title) = (wide(CLASS), wide(&shared.place.name));
        let me = GetModuleHandleW(null());
        let c = WNDCLASSW { lpfnWndProc: Some(on), hInstance: me, lpszClassName: class.as_ptr(), ..Default::default() };
        RegisterClassW(&c);
        let w = CreateWindowExW(0, class.as_ptr(), title.as_ptr(), WS_POPUP, 0, 0, 0, 0, null_mut(), null_mut(), me, null());
        if w.is_null() { let _ = tx.send(0); return; }
        let icon = icon();
        ME.with(|m| *m.borrow_mut() = Some(Tray { shared, icon, taskbar: RegisterWindowMessageW(wide("TaskbarCreated").as_ptr()) }));
        put(w, icon);
        let _ = tx.send(w as isize);
        let mut m = MSG::default();
        while GetMessageW(&mut m, null_mut(), 0, 0) > 0 { TranslateMessage(&m); DispatchMessageW(&m); }
        if !icon.is_null() { DestroyIcon(icon); }
    }
}
unsafe extern "system" fn on(w: HWND, msg: u32, a: WPARAM, b: LPARAM) -> LRESULT {
    let Some((shared, icon, taskbar)) = ME.with(|m| m.borrow().as_ref().map(|t| (t.shared.clone(), t.icon, t.taskbar))) else { return unsafe { DefWindowProcW(w, msg, a, b) } };
    match msg {
        ICON => match (b as u32) & 0xffff {
            NIN_SELECT | NIN_KEYSELECT => shared.tell(Event::Open),
            WM_CONTEXTMENU => menu(w, &shared, (a as i16 as i32, (a >> 16) as i16 as i32)),
            _ => {}
        },
        AGAIN => shared.tell(Event::Open),
        // SAFETY: 自分の窓と、自分で置いたアイコンを片付ける
        LEAVE => unsafe { Shell_NotifyIconW(NIM_DELETE, &data(w, icon)); DestroyWindow(w); PostQuitMessage(0); },
        // エクスプローラーが起動し直すとアイコンが消えるので、置き直す
        m if m == taskbar => put(w, icon),
        // SAFETY: 届いたものをそのまま渡す
        _ => return unsafe { DefWindowProcW(w, msg, a, b) },
    }
    0
}
fn menu(w: HWND, shared: &Shared, at: (i32, i32)) {
    let quiet = shared.quiet.load(Ordering::Relaxed);
    let auto = autostart(&shared.place).is_some();
    let off = blocked(&shared.place);
    // SAFETY: 作ったメニューは最後に片付ける。文字は最後に 0 が付いている
    let pick = unsafe {
        let m = CreatePopupMenu();
        let add = |id: usize, t: &str, on: bool| AppendMenuW(m, MF_STRING | if on { MF_CHECKED } else { 0 }, id, wide(t).as_ptr());
        add(OPEN, "開く", false);
        AppendMenuW(m, MF_SEPARATOR, 0, null());
        // Windows の方で止めてあると、出しても何も見えない。黙っていると気づけないので、ここで伝える
        if off { add(TELL, "通知が Windows の設定で OFF です。設定を開く", false); } else { add(TELL, "締切と予定の通知", !quiet); }
        add(AUTO, "Windows と一緒に始める", auto);
        AppendMenuW(m, MF_SEPARATOR, 0, null());
        add(QUIT, "終了", false);
        SetMenuDefaultItem(m, OPEN as u32, 0);
        // 手前の窓にしておかないと、ほかの所を押してもメニューが閉じない
        SetForegroundWindow(w);
        let r = TrackPopupMenu(m, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON, at.0, at.1, 0, w, null());
        DestroyMenu(m);
        r as usize
    };
    match pick {
        OPEN => shared.tell(Event::Open),
        TELL if off => { let _ = std::process::Command::new("explorer").arg("ms-settings:notifications").spawn(); }
        TELL => { shared.quiet.store(!quiet, Ordering::Relaxed); shared.tell(Event::Quiet(!quiet)); }
        AUTO => set_autostart(&shared.place, !auto),
        QUIT => shared.tell(Event::Quit),
        _ => {}
    }
}

// ---------- 通知 ----------
/// 通知の差出人の名前と印を Windows に伝える。これが無いと通知が出ない
fn register(p: &Place) {
    let icon = p.dir.join("icon.png");
    let png: &[u8] = include_bytes!("../../v2/icons/icon-192.png");
    if std::fs::metadata(&icon).map_or(true, |m| m.len() != png.len() as u64) { let _ = std::fs::write(&icon, png); }
    let key = format!("Software\\Classes\\AppUserModelId\\{}", p.name);
    write(&key, "DisplayName", "就活");
    write(&key, "IconUri", &icon.to_string_lossy());
}
/// Windows の設定で通知が止めてあるか
fn blocked(p: &Place) -> bool {
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(&p.name)).and_then(|n| n.Setting()).is_ok_and(|s| s != NotificationSetting::Enabled)
}
fn escape(s: &str) -> String { s.chars().filter(|c| !c.is_control()).map(|c| match c { '&' => "&amp;".into(), '<' => "&lt;".into(), '>' => "&gt;".into(), '"' => "&quot;".into(), c => c.to_string() }).collect() }
fn letter(n: &Note) -> String {
    format!("<toast launch=\"{}\"><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual></toast>", escape(&n.company), escape(&n.title), escape(&n.body))
}
fn toast(shared: &Arc<Shared>, n: &Note) -> windows::core::Result<ToastNotification> {
    let x = XmlDocument::new()?;
    x.LoadXml(&HSTRING::from(letter(n)))?;
    let t = ToastNotification::CreateToastNotification(&x)?;
    // 同じ予定の通知は、前のものと入れ替える（名前は64字までなので、短いハッシュにする）
    let tag: String = crate::crypt::sha256(n.key.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect();
    t.SetTag(&HSTRING::from(tag))?;
    let s = shared.clone();
    t.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(move |_, a| {
        let id = a.as_ref().and_then(|a| a.cast::<ToastActivatedEventArgs>().ok()).and_then(|a| a.Arguments().ok()).map(|h| h.to_string()).unwrap_or_default();
        s.tell(Event::Show(id));
        Ok(())
    }))?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(&shared.place.name))?.Show(&t)?;
    Ok(t)
}

// ---------- Windows と一緒に始める ----------
const RUN: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
/// 窓を出さずに、右下のアイコンだけで始める
pub const STOWED: &str = "--tray";
fn command() -> Option<String> { Some(format!("\"{}\" {STOWED}", std::env::current_exe().ok()?.to_str()?)) }
pub fn autostart(p: &Place) -> Option<String> { read(RUN, &p.name) }
fn set_autostart(p: &Place, on: bool) {
    if on { if let Some(c) = command() { write(RUN, &p.name, &c); } } else {
        // SAFETY: 文字は最後に 0 が付いている
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, wide(RUN).as_ptr(), wide(&p.name).as_ptr()); }
    }
}
/// アプリの置き場所を変えたあとも、次から正しい方が始まるようにする
pub fn keep_autostart(p: &Place) { if autostart(p).is_some_and(|c| Some(c) != command()) { set_autostart(p, true); } }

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
    use super::*;
    #[test]
    fn 通知の文は_会社名に記号があっても壊れない() {
        let n = Note { key: "k".into(), company: "a\"b".into(), title: "A&B <株>\u{0}".into(), body: "明日 1/20(水) 12:00 まで".into() };
        let x = XmlDocument::new().unwrap();
        x.LoadXml(&HSTRING::from(letter(&n))).unwrap();
        assert_eq!(x.InnerText().unwrap().to_string(), "A&B <株>明日 1/20(水) 12:00 まで");
        assert_eq!(x.DocumentElement().unwrap().GetAttribute(&"launch".into()).unwrap().to_string(), "a\"b");
    }
}
