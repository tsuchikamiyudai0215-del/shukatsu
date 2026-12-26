//! 画面（page.rs）と画面のコード（js.rs）をつなぎ、マウス・キー・時間を両方へ渡す係。窓のことは知らない。
use crate::files::Files;
use crate::js::{Ask, Js, Mouse, Note};
use crate::net::{Net, Site, Wake};
use crate::page::{Page, utf16};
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
}

impl Core {
    pub fn new(size: (f32, f32), s: f32, store: Store, demo: Option<u32>, out: Out) -> Self {
        let page = Rc::new(RefCell::new(Page::new(size, s)));
        let store = Rc::new(RefCell::new(store));
        let net = out.net();
        let js = Js::new(page.clone(), store.clone(), net.clone(), &out.site, &out.files);
        let me = Self { page, js, store, out, net, demo, mouse: Mouse::default(), down: None, sweeping: false, began: Instant::now(), next_at: None, raf_busy: false, notes: Vec::new() };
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

    // ---------- マウス ----------
    pub fn keys(&mut self, ctrl: bool, shift: bool, alt: bool) { (self.mouse.ctrl, self.mouse.shift, self.mouse.alt) = (ctrl, shift, alt); }
    pub fn moved(&mut self, x: f32, y: f32) {
        (self.mouse.dx, self.mouse.dy) = (x - self.mouse.x, y - self.mouse.y);
        (self.mouse.x, self.mouse.y) = (x, y);
        let id = self.page.borrow_mut().hover(Some((x, y)));
        if self.down.is_some() { self.page.borrow_mut().drag(); }
        // 押していない普段の移動で JS に pointermove 等の待ち受けが無ければ、JS 往復を省く
        if self.down.is_some() || self.js.watching_move() {
            self.js.pointer("pointermove", id, self.mouse);
            self.js.flush();
        }
        if self.sweeping {
            let mut p = self.page.borrow_mut();
            let at = p.field_at(x);
            p.field.set(at, true);
            p.blink = 0.0;
            p.follow_caret();
        }
    }
    pub fn left(&mut self) {
        if self.mouse.buttons == 0 { self.page.borrow_mut().hover(None); }
    }
    pub fn press(&mut self, n: u32) {
        (self.mouse.buttons, self.mouse.n) = (1, n);
        let (x, y) = (self.mouse.x, self.mouse.y);
        let id = self.page.borrow_mut().hover(Some((x, y)));
        self.down = Some(id);
        self.page.borrow_mut().tree.keyboard = false;
        self.page.borrow_mut().down(id);
        self.js.pointer("pointerdown", id, self.mouse);
        self.js.flush();
        let mut p = self.page.borrow_mut();
        p.ready();
        if p.editing() && p.field_of == id {
            let at = p.field_at(x);
            let keep = self.mouse.shift;
            p.field.set(at, keep);
            if n == 2 || n > 2 { p.field.all(); }
            p.blink = 0.0;
            self.sweeping = n == 1;
        }
    }
    pub fn release(&mut self) {
        self.mouse.buttons = 0;
        self.sweeping = false;
        let id = self.page.borrow_mut().hover(Some((self.mouse.x, self.mouse.y)));
        let pick = self.page.borrow_mut().up();
        self.js.pointer("pointerup", id, self.mouse);
        self.js.flush();
        let from = self.down.take();
        // つまみを引いて選んだときはその項目。ふつうは、押した所と離した所の両方を含む要素
        let to = pick.or_else(|| {
            let p = self.page.borrow();
            let up = p.tree.chain(id);
            from.and_then(|f| p.tree.chain(f).into_iter().find(|n| up.contains(n)))
        });
        if let Some(t) = to { self.js.click(t, self.mouse); self.js.flush(); }
        let mut p = self.page.borrow_mut();
        // 選ばれた印が付くのを待ってから、つまみの行き先を決める
        p.ready();
        p.settle_later = true;
    }
    pub fn wheel(&mut self, dx: f32, dy: f32, smooth: bool) {
        let id = self.page.borrow_mut().hover(Some((self.mouse.x, self.mouse.y)));
        if self.js.wheel(id, dx, dy, self.mouse) { self.js.flush(); return; }
        self.js.flush();
        self.page.borrow_mut().wheel(id, [dx, dy], smooth);
    }

    // ---------- キー ----------
    /// 欄の文字が変わったことを画面のコードへ知らせる
    fn typed(&mut self) {
        let (id, v, a, b) = {
            let mut p = self.page.borrow_mut();
            p.blink = 0.0;
            p.follow_caret();
            let f = &p.field;
            (p.field_of, f.text.clone(), utf16(&f.text, f.selection().0), utf16(&f.text, f.selection().1))
        };
        if id != 0 { self.js.input(id, &v, a, b); self.js.flush(); }
    }
    pub fn insert(&mut self, t: &str) {
        if !self.page.borrow().editing() { return; }
        self.page.borrow_mut().field.insert(t);
        self.typed();
    }
    pub fn compose(&mut self, t: String, at: Option<(usize, usize)>) {
        let mut p = self.page.borrow_mut();
        if !p.editing() { return; }
        p.field.preedit = (!t.is_empty()).then_some((t, at));
        p.blink = 0.0;
        p.follow_caret();
    }
    /// key は画面のコードと同じ名前（"Enter"・"ArrowDown"・"a" など）
    pub fn key(&mut self, down: bool, key: &str, text: Option<&str>, repeat: bool) {
        if self.page.borrow().field.preedit.is_some() { return; }
        if down { self.page.borrow_mut().tree.keyboard = true; }
        let stopped = self.js.key(down, key, self.mouse, repeat, false);
        self.js.flush();
        if stopped || !down { return; }
        let (ctrl, shift) = (self.mouse.ctrl, self.mouse.shift);
        let mut p = self.page.borrow_mut();
        if p.editing() {
            let f = &mut p.field;
            match key {
                "ArrowLeft" => f.left(shift, ctrl),
                "ArrowRight" => f.right(shift, ctrl),
                "Home" => f.set(0, shift),
                "End" => f.set(usize::MAX, shift),
                "Backspace" => f.backspace(ctrl),
                "Delete" => f.delete(ctrl),
                "a" | "A" if ctrl => f.all(),
                "c" | "C" | "x" | "X" if ctrl => {
                    // パスワードの欄からは写せない（ブラウザと同じ）
                    let secret = p.tree.get(p.field_of).is_some_and(|n| n.attr("type") == Some("password"));
                    if secret || p.field.selected().is_empty() { return; }
                    let done = arboard::Clipboard::new().and_then(|mut b| b.set_text(p.field.selected())).is_ok();
                    if !done || key.eq_ignore_ascii_case("c") { return; }
                    p.field.insert("");
                }
                "v" | "V" if ctrl => if let Ok(t) = arboard::Clipboard::new().and_then(|mut b| b.get_text()) { p.field.insert(&t); },
                _ => match text { Some(t) if !ctrl && t.chars().all(|c| !c.is_control()) => f.insert(t), _ => return },
            }
            drop(p);
            return self.typed();
        }
        let h = p.size.1;
        let to = match key { "ArrowDown" => 95.0, "ArrowUp" => -95.0, "PageDown" => h * 0.8, "PageUp" => -h * 0.8, "Home" => -1e6, "End" => 1e6, " " if p.tree.focus == 0 => h * 0.8, _ => return };
        let at = if p.tree.focus != 0 { p.tree.focus } else { p.at((p.size.0 * 0.3, h * 0.5)) };
        p.wheel(at, [0.0, to], false);
    }
    /// 変換の候補の窓を出す場所（左上と大きさ。画面の点）
    pub fn ime_area(&self) -> Option<([f32; 2], [f32; 2])> {
        if !self.page.borrow().editing() { return None; }
        let mut p = self.page.borrow_mut();
        p.ready();
        if !p.editing() { return None; }
        let id = p.field_of;
        let r = p.rect_of(id)?;
        let (x, label) = p.field_line(id)?;
        let at = p.shown_at(p.field.selection().0);
        let s = p.s;
        Some(([x * s + p.texts.labels[label].x_at(at), (r[1] + 6.0) * s], [2.0, (r[3] - 12.0).max(16.0) * s]))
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
