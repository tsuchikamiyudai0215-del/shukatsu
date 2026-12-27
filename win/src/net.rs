//! 外との通信と、時間のかかる計算。画面を止めないように裏の係（スレッド）で行い、終わったら画面のコードへ返す。
//! 通信は Windows に付いている仕組み（WinHTTP）を使う。証明書の確かめは Windows の既定のまま（勝手に緩めない）。
use std::collections::HashMap;
use std::path::PathBuf;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, mpsc};
use windows_sys::Win32::Networking::WinHttp::*;

/// 裏の係からの返事
pub enum Reply {
    /// 計算の結果
    Bytes(u32, Option<Vec<u8>>),
    /// 通信の結果。つながらなかったときは None
    Http(u32, Option<Http>),
    /// 画像の URL と、読めた画像
    Picture(String, Option<image::RgbaImage>),
    /// 選んだファイル。やめたときは None
    Picked(u32, Option<crate::files::Picked>),
    /// ファイルへの保存が終わった
    Saved(crate::files::Saved),
    /// ネットにつながった（true）・切れた（false）
    Online(bool),
}
pub struct Http { pub status: u16, pub body: Vec<u8> }

/// 返事が来たときに、休んでいる窓を起こす
pub type Wake = Arc<Mutex<Option<Box<dyn Fn() + Send>>>>;

#[derive(Clone)]
pub struct Post { tx: mpsc::Sender<Reply>, wake: Wake }
impl Post {
    fn send(&self, r: Reply) {
        // 画面のコードを読み直したあとは受け取る相手がいない。そのまま捨てる
        if self.tx.send(r).is_err() { return; }
        if let Ok(w) = self.wake.lock() && let Some(f) = &*w { f(); }
    }
}

/// ページの置き場所。サーバーは「どのページから来たか（Origin）」で断るので、今のアプリと同じ所を名乗る。
/// 試すときだけ、手元（localhost）のページのふりをする
pub struct Site { pub url: String, pub dev: bool }
pub const PAGE: &str = "https://tsuchikamiyudai0215-del.github.io/shukatsu/v2/";
impl Site {
    pub fn real() -> Self { Self { url: PAGE.into(), dev: false } }
    /// 手元の URL でなければ None。本番のふりをした試しをさせないため
    pub fn dev(url: &str) -> Option<Self> { is_local(&Url::parse(url)?).then(|| Self { url: url.into(), dev: true }) }
    #[cfg(test)]
    pub fn origin(&self) -> String { Url::parse(&self.url).map(|u| u.origin()).unwrap_or_default() }
}

#[derive(Clone, Debug, PartialEq)]
struct Url { secure: bool, host: String, port: u16, path: String }
impl Url {
    /// http と https だけを読む。利用者の名前つき（user@host）や変な字の入ったものは読まない
    fn parse(s: &str) -> Option<Self> {
        let (secure, rest) = if let Some(r) = s.strip_prefix("https://") { (true, r) } else { (false, s.strip_prefix("http://")?) };
        if s.chars().any(|c| c.is_control() || c == ' ' || c == '\\') { return None; }
        let rest = rest.split('#').next()?;
        let cut = rest.find(['/', '?']).unwrap_or(rest.len());
        let (at, path) = rest.split_at(cut);
        if at.contains(['@', '[', '%']) { return None; }
        let (host, port) = match at.split_once(':') { Some((h, p)) => (h, p.parse().ok()?), None => (at, if secure { 443 } else { 80 }) };
        if host.is_empty() || !host.is_ascii() { return None; }
        let path = if path.starts_with('/') { path.into() } else { format!("/{path}") };
        Some(Self { secure, host: host.to_ascii_lowercase(), port, path: escape(&path) })
    }
    fn origin(&self) -> String {
        let usual = if self.secure { 443 } else { 80 };
        format!("http{}://{}{}", if self.secure { "s" } else { "" }, self.host, if self.port == usual { String::new() } else { format!(":{}", self.port) })
    }
    fn join(&self, to: &str) -> Option<Self> {
        if to.starts_with("http://") || to.starts_with("https://") { return Self::parse(to); }
        if let Some(r) = to.strip_prefix("//") { return Self::parse(&format!("http{}://{r}", if self.secure { "s" } else { "" })); }
        to.starts_with('/').then(|| Self { path: escape(to), ..self.clone() })
    }
}
/// 日本語などが混ざった行き先を、送れる形に直す
fn escape(s: &str) -> String { s.bytes().map(|b| if (0x21..0x7f).contains(&b) && b != b'"' && b != b'<' && b != b'>' { (b as char).to_string() } else { format!("%{b:02X}") }).collect() }
fn is_local(u: &Url) -> bool { u.host == "localhost" || u.host == "127.0.0.1" }

/// 送ってよい相手か。今のアプリの CSP（index.html の connect-src）と同じ相手だけを通す。
/// 試しのときは逆に手元だけを通す。試しのつもりで本番の同期先や外のサービスへ送ることが、しくみの上で起きないように
fn allowed(u: &Url, dev: bool, csp: &str) -> bool {
    if dev { return is_local(u); }
    u.secure && csp.split_whitespace().any(|o| o == u.origin())
}
/// index.html に書いてある connect-src
fn connect_src() -> &'static str {
    let html = include_str!("../../v2/index.html");
    html.split("content=\"default-src").nth(1).and_then(|s| s.split("connect-src").nth(1)).and_then(|s| s.split(';').next()).unwrap_or("")
}

pub struct Ask { pub url: String, pub method: String, pub headers: Vec<(String, String)>, pub body: Vec<u8> }

/// 1回に受け取る量の上限
const MOST: usize = 32 << 20;
const PICTURE_MOST: usize = 8 << 20;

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
fn send(mut a: Ask, most: usize, stop: &AtomicBool, ok: impl Fn(&Url) -> bool) -> Option<Http> {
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

/// 裏の係のまとめ役
pub struct Net {
    post: Post,
    rx: mpsc::Receiver<Reply>,
    dev: bool,
    stops: Mutex<HashMap<u32, Arc<AtomicBool>>>,
    /// まだ返事が来ていない通信の数
    busy: Arc<AtomicUsize>,
    /// 画像を読む列。何十社ぶんが一度に来ても、同時につなぐのは少しだけにする
    pictures: mpsc::Sender<String>,
}
impl Net {
    /// cache は、読んだ画像を取っておくフォルダ。無ければ取っておかない
    pub fn new(wake: Wake, dev: bool, cache: Option<PathBuf>) -> Self {
        let (tx, rx) = mpsc::channel();
        let post = Post { tx, wake };
        let (pictures, line) = mpsc::channel::<String>();
        let line = Arc::new(Mutex::new(line));
        for _ in 0..4 {
            let (line, post, cache) = (line.clone(), post.clone(), cache.clone());
            std::thread::spawn(move || loop {
                let Ok(url) = line.lock().map_err(|_| ()).and_then(|l| l.recv().map_err(|_| ())) else { return };
                // 「無い」という返事にも代わりの絵が付いていれば、ブラウザと同じくそれを出す
                let got = crate::picture::read(&url, cache.as_deref(), |url| {
                    let a = Ask { url: url.into(), method: "GET".into(), headers: vec![("Accept".into(), "image/*".into())], body: Vec::new() };
                    send(a, PICTURE_MOST, &AtomicBool::new(false), |u| if dev { is_local(u) } else { u.secure }).map(|r| r.body)
                });
                post.send(Reply::Picture(url, got));
            });
        }
        let me = Self { post, rx, dev, stops: Default::default(), busy: Default::default(), pictures };
        watch(me.post.clone());
        me
    }
    pub fn take(&self) -> Option<Reply> {
        let r = self.rx.try_recv().ok()?;
        if let Reply::Http(id, _) = &r { self.busy.fetch_sub(1, Ordering::Relaxed); self.stops.lock().unwrap().remove(id); }
        Some(r)
    }
    pub fn busy(&self) -> bool { self.busy.load(Ordering::Relaxed) > 0 }
    pub fn fetch(&self, id: u32, a: Ask) {
        let stop = Arc::new(AtomicBool::new(false));
        self.stops.lock().unwrap().insert(id, stop.clone());
        self.busy.fetch_add(1, Ordering::Relaxed);
        let (post, dev) = (self.post.clone(), self.dev);
        std::thread::spawn(move || post.send(Reply::Http(id, send(a, MOST, &stop, |u| allowed(u, dev, connect_src())))));
    }
    /// 返事を待つのをやめる
    pub fn stop(&self, id: u32) { if let Some(s) = self.stops.lock().unwrap().get(&id) { s.store(true, Ordering::Relaxed); } }
    pub fn work(&self, id: u32, f: impl FnOnce() -> Option<Vec<u8>> + Send + 'static) {
        let post = self.post.clone();
        std::thread::spawn(move || post.send(Reply::Bytes(id, f())));
    }
    /// 答えを待つあいだ画面を止めない仕事（ファイルを選ぶ窓など）
    pub fn later(&self, f: impl FnOnce() -> Reply + Send + 'static) {
        let post = self.post.clone();
        std::thread::spawn(move || post.send(f()));
    }
    pub fn picture(&self, url: String) { let _ = self.pictures.send(url); }
}

/// ネットにつながった・切れたの知らせを受ける。Windows への申し込みは1回だけで、知らせる相手だけを入れ替える
fn watch(post: Post) {
    use windows_sys::Win32::NetworkManagement::IpHelper::NotifyNetworkConnectivityHintChange;
    use windows_sys::Win32::Networking::WinSock::*;
    static TO: Mutex<Option<Post>> = Mutex::new(None);
    static ONCE: OnceLock<()> = OnceLock::new();
    unsafe extern "system" fn told(_: *const core::ffi::c_void, h: NL_NETWORK_CONNECTIVITY_HINT) {
        let on = h.ConnectivityLevel != NetworkConnectivityLevelHintNone && h.ConnectivityLevel != NetworkConnectivityLevelHintLocalAccess;
        if let Ok(t) = TO.lock() && let Some(p) = &*t { p.send(Reply::Online(on)); }
    }
    if let Ok(mut t) = TO.lock() { *t = Some(post); }
    ONCE.get_or_init(|| {
        let mut h = null_mut();
        // SAFETY: told は終わるまでずっとある関数で、渡す目印も無い
        unsafe { NotifyNetworkConnectivityHintChange(Some(told), null(), false, &mut h); }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn 送ってよい相手は今のアプリと同じ() {
        let ok = |u: &str| Url::parse(u).is_some_and(|u| allowed(&u, false, connect_src()));
        assert!(ok("https://shukatsu-sync.yuinaty.workers.dev/v1/sync"));
        assert!(ok("https://www.wikidata.org/w/api.php?x=1"));
        for u in ["http://shukatsu-sync.yuinaty.workers.dev/v1/sync", "https://example.com/", "https://shukatsu-sync.yuinaty.workers.dev.example.com/", "https://shukatsu-sync.yuinaty.workers.dev:444/",
            "https://a@shukatsu-sync.yuinaty.workers.dev/", "http://localhost:8790/", "file:///c:/", "https://", "https://www.wikidata.org\\@example.com/"] { assert!(!ok(u), "{u}"); }
    }
    #[test]
    fn 試しのときは手元にしか送れない() {
        let ok = |u: &str| Url::parse(u).is_some_and(|u| allowed(&u, true, connect_src()));
        assert!(ok("http://localhost:8790/v1/sync") && ok("http://127.0.0.1:8790/"));
        assert!(!ok("https://shukatsu-sync.yuinaty.workers.dev/v1/sync") && !ok("https://www.wikidata.org/"));
        assert!(Site::dev(PAGE).is_none() && Site::dev("http://localhost.example.com/").is_none());
        assert_eq!(Site::dev("http://localhost:8788/v2/").unwrap().origin(), "http://localhost:8788");
        assert_eq!(Site::real().origin(), "https://tsuchikamiyudai0215-del.github.io");
    }
    #[test]
    fn 行き先の変更を読む() {
        let u = Url::parse("https://a.example/x/y?q=1#z").unwrap();
        assert_eq!((u.path.as_str(), u.port), ("/x/y?q=1", 443));
        assert_eq!(u.join("/b").unwrap().origin(), "https://a.example");
        assert_eq!(u.join("//c.example/ロゴ.png").unwrap().path, "/%E3%83%AD%E3%82%B4.png");
        assert_eq!(u.join("http://d.example").unwrap().origin(), "http://d.example");
        assert_eq!(u.join("javascript:1"), None);
    }
}
