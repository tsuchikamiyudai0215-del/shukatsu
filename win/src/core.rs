//! 画面（page.rs）と画面のコード（js.rs）をつなぎ、時間を両方へ渡す係。窓のことは知らない。
//!   core/mouse.rs  マウスを渡す
//!   core/keys.rs   キーと変換中の文字を渡す
mod keys;
mod mouse;

use crate::files::Files;
use crate::js::{Ask, Js, Mouse, Note};
use crate::net::{Net, Site, Wake};
use crate::page::Page;
use crate::store::Store;
use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::{Duration, Instant};

/// 外とのつながり方
pub struct Out {
    pub site: Site,
    /// 返事が来たときに、休んでいる窓を起こす
    pub wake: Wake,
    /// 読んだ画像を取っておくフォルダ
    pub cache: Option<PathBuf>,
    pub files: Files,
}
impl Out { fn net(&self) -> Rc<Net> { Rc::new(Net::new(self.wake.clone(), self.site.dev, self.cache.clone())) } }

pub struct Core {
    pub page: Rc<RefCell<Page>>,
    pub js: Js,
    store: Rc<RefCell<Store>>,
    out: Out,
    net: Rc<Net>,
    demo: Option<u32>,
    mouse: Mouse,
    /// 押し始めた要素
    down: Option<u32>,
    /// 欄の文字をなぞって選んでいる
    sweeping: bool,
    began: Instant,
    /// 次に画面のコードを起こす時刻（無ければ None）
    next_at: Option<Instant>,
    /// 直前の frame() に残りの rAF があったか
    raf_busy: bool,
    /// 出してほしい通知。窓の側が受け取って出す
    pub notes: Vec<Note>,
    /// 変換の途中の文字を、こちらで欄に入れた。窓の側が、日本語入力の側の変換もやめさせる
    pub settled: bool,
}

impl Core {
    pub fn new(size: (f32, f32), s: f32, store: Store, demo: Option<u32>, out: Out) -> Self {
        let page = Rc::new(RefCell::new(Page::new(size, s)));
        let store = Rc::new(RefCell::new(store));
        let net = out.net();
        let js = Js::new(page.clone(), store.clone(), net.clone(), &out.site, &out.files);
        let me = Self { page, js, store, out, net, demo, mouse: Mouse::default(), down: None, sweeping: false, began: Instant::now(), next_at: None, raf_busy: false, notes: Vec::new(), settled: false };
        me.js.start(demo);
        me.js.flush();
        me
    }
    /// 画面のコードが「読み直し」を頼んだとき。保存した中身から始め直す
    fn restart(&mut self) {
        let (size, s) = { let p = self.page.borrow(); (p.size, p.s) };
        self.js.close();
        self.page = Rc::new(RefCell::new(Page::new(size, s)));
        // 前の画面が頼んだ返事が混ざらないように、裏の係ごと入れ替える
        self.net = self.out.net();
        self.js = Js::new(self.page.clone(), self.store.clone(), self.net.clone(), &self.out.site, &self.out.files);
        self.next_at = None;
        self.raf_busy = false;
        self.js.start(self.demo.map(|_| 0).filter(|_| self.store.borrow().get("sk2_db").is_none()));
        self.js.flush();
    }

    /// 1コマ進める。まだ動いているものがあれば true
    pub fn step(&mut self, dt: f32, real: f32) -> bool {
        let mut came = false;
        while let Some(r) = self.net.take() { self.js.reply(r); came = true; }
        let now = Instant::now();
        // 前回以降に JS が動いておらず、タイマーも rAF も無いコマは JS 側への往復を省く
        let need_js = came || self.js.dirty.replace(false) || self.raf_busy || self.next_at.is_some_and(|t| now >= t);
        let mut busy = came;
        if need_js {
            let _ = self.js.tick();
            self.raf_busy = self.js.frame(self.began.elapsed().as_secs_f64() * 1000.0);
            let next = if self.raf_busy { 0.0 } else { self.js.next_timer() };
            self.next_at = (next >= 0.0).then(|| now + Duration::from_secs_f64(next / 1000.0));
            busy |= self.raf_busy;
            self.js.flush();
        }
        busy |= self.page.borrow_mut().step(dt, real);
        let (rolled, ended) = { let mut p = self.page.borrow_mut(); (std::mem::take(&mut p.rolled), std::mem::take(&mut p.ended)) };
        for id in &rolled { self.js.scrolled(*id); }
        for (id, kind, name) in &ended { self.js.ended(*id, kind, name); }
        if !rolled.is_empty() || !ended.is_empty() { self.js.flush(); busy = true; }
        let asks: Vec<Ask> = self.js.asks.borrow_mut().drain(..).collect();
        for a in asks {
            match a {
                Ask::Copy(t) => { let _ = arboard::Clipboard::new().and_then(|mut b| b.set_text(t)); }
                Ask::Open(u) => open(&u),
                Ask::Notify(n) => self.notes.push(n),
                Ask::Reload => { self.restart(); busy = true; }
            }
        }
        if self.store.borrow().take_failure() { self.js.module("import { toast } from './js/ui/notice.js'; toast('保存できませんでした。', 'ng');"); busy = true; }
        busy
    }
    /// 何も動いていないとき、次に起きるまでの秒数
    /// shown は、窓が見えているか。しまってあるあいだは、入力の縦棒の点滅のために起きない
    pub fn sleep(&self, shown: bool) -> Option<f32> {
        let p = self.page.borrow();
        let blink = (shown && p.editing()).then(|| 0.53 - p.blink % 0.53);
        let next = self.next_at.map(|t| t.saturating_duration_since(Instant::now()).as_secs_f32());
        match (blink, next) { (Some(a), Some(b)) => Some(a.min(b)), (a, b) => a.or(b) }
    }
    pub fn resize(&mut self, size: (f32, f32), s: f32) {
        self.page.borrow_mut().resize(size, s);
        self.js.resized();
        self.js.flush();
    }

    /// ファイルを選ぶ窓を、この窓の上に出す
    pub fn owner(&self, window: isize) { self.out.files.owner.store(window, std::sync::atomic::Ordering::Relaxed); }
    /// 次に開くはずのファイルの窓への答え（試し用）
    pub fn answer(&self, f: PathBuf) { if let Some(s) = &self.out.files.script { s.lock().unwrap().push_back(f); } }
    /// 通知を切ってあるか
    pub fn quiet(&self) -> bool { self.store.borrow().get("win_quiet").is_some() }
    pub fn set_quiet(&self, on: bool) { let mut s = self.store.borrow_mut(); if on { s.set("win_quiet".into(), "1".into()); } else { s.del("win_quiet"); } }
    /// 通知で知らせた会社を開く
    pub fn show(&mut self, company: &str) { self.js.eval(&format!("__show({})", serde_json::Value::from(company)), "通知"); self.js.flush(); }
    pub fn visible(&mut self, on: bool) { self.js.visible(on); self.js.flush(); }
    /// 閉じる。まだ送っていない変更があれば、少しだけ待って送り切る。
    /// 待ちきれなくても変更は端末に残っていて、次に開いたときに送る
    pub fn close(&mut self) {
        self.js.close();
        self.js.visible(false);
        let t = Instant::now();
        while self.net.busy() && t.elapsed() < Duration::from_secs(3) {
            while let Some(r) = self.net.take() { self.js.reply(r); }
            self.js.tick();
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

/// 既定のブラウザやメールで開く。それ以外の種類の行き先は開かない
fn open(url: &str) {
    if !["https://", "http://", "mailto:"].iter().any(|p| url.starts_with(p)) || url.contains(['"', '\n', '\r']) { return; }
    let _ = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn();
}
