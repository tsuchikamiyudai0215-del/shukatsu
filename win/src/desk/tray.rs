//! 画面の右下のアイコンと、そのメニュー。
use super::auto::{autostart, set_autostart};
use super::toast::blocked;
use super::{AGAIN, CLASS, Event, ICON, LEAVE, Shared, wide};
use std::ptr::{null, null_mut};
use std::sync::atomic::Ordering;
use std::sync::{Arc, mpsc};
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Shell::*;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

/// Enter キーでアイコンを選んだときの知らせ（NINF_KEY を足したもの）
const NIN_KEYSELECT: u32 = NIN_SELECT | 1;
const OPEN: usize = 1;
const TELL: usize = 2;
const AUTO: usize = 3;
const QUIT: usize = 4;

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
        let Ok(i) = image::load_from_memory(include_bytes!("../../../v2/icons/icon-192.png")) else { return null_mut() };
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
pub(super) fn run(shared: Arc<Shared>, tx: mpsc::Sender<isize>) {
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
