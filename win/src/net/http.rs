//! 1回の通信。
//! 通信は Windows に付いている仕組み（WinHTTP）を使う。証明書の確かめは Windows の既定のまま（勝手に緩めない）。
use super::site::Url;
use super::{Ask, Http};
use std::ptr::{null, null_mut};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};
use windows_sys::Win32::Networking::WinHttp::*;

struct Handle(*mut core::ffi::c_void);
impl Drop for Handle {
    // SAFETY: 自分で開いたものを、1回だけ閉じる
    fn drop(&mut self) { if !self.0.is_null() { unsafe { WinHttpCloseHandle(self.0); } } }
}
// SAFETY: WinHTTP の「まとまり（session）」は、いくつものスレッドから同時に使ってよい決まりになっている
unsafe impl Send for Handle {}
unsafe impl Sync for Handle {}

fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }

/// つなぎっぱなしの線を使い回せるように、まとまりは1つだけ作る
fn session() -> Option<&'static Handle> {
    static S: OnceLock<Option<Handle>> = OnceLock::new();
    S.get_or_init(|| unsafe {
        // SAFETY: 渡す文字はどれも最後に 0 が付いている
        let h = WinHttpOpen(wide("shukatsu-win").as_ptr(), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, null(), null(), 0);
        if h.is_null() { return None; }
        WinHttpSetTimeouts(h, 10_000, 10_000, 30_000, 30_000);
        let set = |o: u32, v: u32| WinHttpSetOption(h, o, (&raw const v).cast(), 4);
        set(WINHTTP_OPTION_ENABLE_HTTP_PROTOCOL, WINHTTP_PROTOCOL_FLAG_HTTP2);
        set(WINHTTP_OPTION_DECOMPRESSION, WINHTTP_DECOMPRESSION_FLAG_GZIP | WINHTTP_DECOMPRESSION_FLAG_DEFLATE);
        Some(Handle(h))
    }).as_ref()
}

/// 1回だけ送る。行き先が変わる返事（301 など）は、その行き先を一緒に返す
fn once(u: &Url, a: &Ask, most: usize, stop: &AtomicBool) -> Option<(Http, Option<String>)> {
    let s = session()?;
    // SAFETY: 文字はどれも最後に 0 が付き、呼び終わるまで生きている。開いたものは Handle が閉じる
    unsafe {
        let c = Handle(WinHttpConnect(s.0, wide(&u.host).as_ptr(), u.port, 0));
        if c.0.is_null() { return None; }
        let r = Handle(WinHttpOpenRequest(c.0, wide(&a.method).as_ptr(), wide(&u.path).as_ptr(), null(), null(), null(), if u.secure { WINHTTP_FLAG_SECURE } else { 0 }));
        if r.0.is_null() { return None; }
        // 行き先の変更は自分で確かめてから進む。Cookie と Windows のログインは使わない
        let off = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
        if WinHttpSetOption(r.0, WINHTTP_OPTION_DISABLE_FEATURE, (&raw const off).cast(), 4) == 0 { return None; }
        let head: String = a.headers.iter().filter(|(k, v)| !(k.clone() + v).contains(['\r', '\n'])).map(|(k, v)| format!("{k}: {v}\r\n")).collect();
        let head: Vec<u16> = head.encode_utf16().collect();
        if stop.load(Ordering::Relaxed) { return None; }
        let n = a.body.len() as u32;
        if WinHttpSendRequest(r.0, if head.is_empty() { null() } else { head.as_ptr() }, head.len() as u32, if n == 0 { null() } else { a.body.as_ptr().cast() }, n, n, 0) == 0 { return None; }
        if WinHttpReceiveResponse(r.0, null_mut()) == 0 { return None; }
        let (mut status, mut len) = (0u32, 4u32);
        if WinHttpQueryHeaders(r.0, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, null(), (&raw mut status).cast(), &mut len, null_mut()) == 0 { return None; }
        let mut to = None;
        if (300..400).contains(&status) {
            let mut b = vec![0u16; 4096];
            let mut len = (b.len() * 2) as u32;
            if WinHttpQueryHeaders(r.0, WINHTTP_QUERY_LOCATION, null(), b.as_mut_ptr().cast(), &mut len, null_mut()) != 0 { b.truncate(len as usize / 2); to = String::from_utf16(&b).ok(); }
        }
        let (mut body, mut buf) = (Vec::new(), vec![0u8; 64 << 10]);
        loop {
            let mut got = 0;
            if stop.load(Ordering::Relaxed) || WinHttpReadData(r.0, buf.as_mut_ptr().cast(), buf.len() as u32, &mut got) == 0 { return None; }
            if got == 0 { break; }
            body.extend_from_slice(&buf[..got as usize]);
            if body.len() > most { return None; }
        }
        Some((Http { status: status as u16, body }, to))
    }
}
/// 行き先が変わるたびに、送ってよい相手かを確かめ直す。鍵（Authorization）は、別の相手には持って行かない
pub(super) fn send(mut a: Ask, most: usize, stop: &AtomicBool, ok: impl Fn(&Url) -> bool) -> Option<Http> {
    let mut u = Url::parse(&a.url)?;
    for _ in 0..6 {
        if !ok(&u) { return None; }
        let (r, to) = once(&u, &a, most, stop)?;
        let Some(to) = to else { return Some(r) };
        let next = u.join(&to)?;
        if next.origin() != u.origin() { a.headers.retain(|(k, _)| !k.eq_ignore_ascii_case("authorization")); }
        if r.status == 303 || (r.status < 303 && a.method == "POST") { a.method = "GET".into(); a.body.clear(); a.headers.retain(|(k, _)| !k.eq_ignore_ascii_case("content-type")); }
        u = next;
    }
    None
}
