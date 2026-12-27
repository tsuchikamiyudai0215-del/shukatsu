//! 外との通信と、時間のかかる計算。画面を止めないように裏の係（スレッド）で行い、終わったら画面のコードへ返す。
//!   net/site.rs   どのページのふりをして、どこへ送ってよいか
//!   net/http.rs   1回の通信（WinHTTP）
//!   net/watch.rs  つながった・切れたの知らせ
mod http;
mod site;
mod watch;

pub use site::Site;

use http::send;
use site::{allowed, connect_src, is_local};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use watch::watch;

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

pub struct Ask { pub url: String, pub method: String, pub headers: Vec<(String, String)>, pub body: Vec<u8> }

/// 1回に受け取る量の上限
const MOST: usize = 32 << 20;
const PICTURE_MOST: usize = 8 << 20;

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
