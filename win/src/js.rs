//! 画面のコード（v2/js）を動かすエンジン。
//! ファイルは v2 のものをそのまま読む。書き写すと、計算や操作の決まりが2か所になってしまうため。
//! 差し替えるのは、ガラスのように Rust が自分で描くものだけ（win/js/ui）。
use crate::files::{Files, Saved};
use crate::net::{self, Net, Reply, Site};
use crate::store::Store;
use rquickjs::loader::{ImportAttributes, Loader, Resolver};
use rquickjs::module::Declared;
use rquickjs::prelude::Opt;
use rquickjs::{CatchResultExt, Context, Ctx, Function, Module, Object, Runtime, TypedArray};
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Instant;

macro_rules! files { ($($n:literal)*) => { &[$(($n, include_str!(concat!("../../v2/", $n)))),*] } }
const FILES: &[(&str, &str)] = files!(
    "js/api.js" "js/e2ee.js" "js/format.js" "js/html.js" "js/logo.js" "js/main.js" "js/prefs.js" "js/qr.js" "js/state.js" "js/storage.js" "js/store.js"
    "js/app/actions.js" "js/app/cloud.js" "js/app/connect.js" "js/app/detail-sync.js" "js/app/events.js" "js/app/gate.js" "js/app/keyboard.js" "js/app/mods.js" "js/app/panes.js" "js/app/pull.js" "js/app/refresh.js" "js/app/render.js" "js/app/resume.js" "js/app/run.js" "js/app/shell.js" "js/app/splash.js" "js/app/startup.js" "js/app/tick.js"
    "js/local/backend.js" "js/local/companies.js" "js/local/db.js" "js/local/events.js" "js/local/records.js" "js/local/transfer.js"
    "js/logo/domain.js" "js/logo/find.js" "js/logo/save.js" "js/logo/show.js" "js/logo/state.js"
    "js/sync/account.js" "js/sync/endpoint.js" "js/sync/engine.js" "js/sync/link.js" "js/sync/login.js" "js/sync/merge.js" "js/sync/net.js" "js/sync/records.js" "js/sync/run.js" "js/sync/state.js" "js/sync/wire.js"
    "js/ui/dialog.js" "js/ui/editing.js" "js/ui/fieldfx.js" "js/ui/notice.js" "js/ui/popover.js" "js/ui/reel.js" "js/ui/reorder.js" "js/ui/select.js" "js/ui/sheet.js" "js/ui/stage.js"
    "js/views/add.js" "js/views/data.js" "js/views/detail.js" "js/views/fields.js" "js/views/ig.js" "js/views/list.js" "js/views/passport.js" "js/views/search.js" "js/views/setup.js"
    "js/views/data/ask.js" "js/views/data/common.js" "js/views/data/link.js" "js/views/data/login.js" "js/views/data/paint.js" "js/views/data/parts.js" "js/views/data/place.js"
    "js/views/detail/common.js" "js/views/detail/company.js" "js/views/detail/events.js" "js/views/detail/mypage.js" "js/views/detail/paint.js" "js/views/detail/parts.js" "js/views/detail/route.js"
    "js/views/list/chips.js" "js/views/list/countdown.js" "js/views/list/filter.js" "js/views/list/lanes.js" "js/views/list/paint.js" "js/views/list/parts.js"
    "js/views/passport/paint.js" "js/views/passport/parts.js"
);
const OURS: &[(&str, &str)] = &[
    ("js/ui/glass.js", include_str!("../js/ui/glass.js")),
    ("js/ui/liquid.js", include_str!("../js/ui/liquid.js")),
    ("js/ui/glow.js", include_str!("../js/ui/glow.js")),
    ("js/demo.js", include_str!("../js/demo.js")),
    ("js/plan.js", include_str!("../js/plan.js")),
    ("js/notify.js", include_str!("../js/notify.js")),
];
const DOMAIN: &str = include_str!("../../v2/shared/domain.js");
const INDEX: &str = include_str!("../../v2/index.html");

struct Bundle;
impl Resolver for Bundle {
    fn resolve<'js>(&mut self, _: &Ctx<'js>, base: &str, name: &str, _: Option<ImportAttributes<'js>>) -> rquickjs::Result<String> {
        if !name.starts_with('.') { return Ok(name.into()); }
        let mut at: Vec<&str> = base.split('/').collect();
        at.pop();
        for p in name.split('/') { match p { "." => {} ".." => { at.pop(); } p => at.push(p) } }
        Ok(at.join("/"))
    }
}
impl Loader for Bundle {
    fn load<'js>(&mut self, cx: &Ctx<'js>, name: &str, _: Option<ImportAttributes<'js>>) -> rquickjs::Result<Module<'js, Declared>> {
        let (_, src) = OURS.iter().chain(FILES).find(|f| f.0 == name).ok_or_else(|| rquickjs::Error::new_loading(name))?;
        Module::declare(cx.clone(), name, *src)
    }
}

/// 画面のコードが、並べた結果や窓について聞いてくる相手
pub trait Host {
    /// 変わった要素を受け取る
    fn commit(&mut self, json: &str);
    /// 左, 上, 幅, 高さ, 親から見た左, 上, 幅, 高さ, 内側の幅, 高さ, 中身の幅, 高さ, 送った量 x, y
    fn rect(&mut self, id: u32) -> [f64; 14];
    /// id が 0 なら画面全体。マイナスの向きは動かさない
    fn scroll(&mut self, id: u32, x: f64, y: f64, smooth: bool);
    fn reveal(&mut self, id: u32, smooth: bool);
    fn hit(&mut self, x: f64, y: f64) -> u32;
    /// 幅, 高さ（CSS の px）, 倍率
    fn size(&self) -> [f64; 3];
    fn select(&mut self, id: u32, from: usize, to: usize);
    /// 読めた画像を受け取る
    fn picture(&mut self, url: String, i: image::RgbaImage);
}

type Bytes<'js> = TypedArray<'js, u8>;
/// 画面のコードから来たバイト列を写し取る
fn raw(b: &Bytes) -> Vec<u8> {
    // SAFETY: 写し終わるまで JS は動かないので、元の場所が書き換わったり消えたりしない
    unsafe { b.as_bytes() }.unwrap_or_default().to_vec()
}
fn give<'js>(c: Ctx<'js>, v: Option<Vec<u8>>) -> rquickjs::Result<Option<Bytes<'js>>> { v.map(|v| TypedArray::new(c, v)).transpose() }
fn digest<'js>(c: Ctx<'js>, b: Bytes<'js>) -> rquickjs::Result<Option<Bytes<'js>>> { give(c, Some(crate::crypt::sha256(&raw(&b)).to_vec())) }
fn hkdf<'js>(c: Ctx<'js>, key: Bytes<'js>, salt: Bytes<'js>, info: Bytes<'js>, len: usize) -> rquickjs::Result<Option<Bytes<'js>>> { give(c, crate::crypt::hkdf(&raw(&key), &raw(&salt), &raw(&info), len)) }
fn seal<'js>(c: Ctx<'js>, key: Bytes<'js>, iv: Bytes<'js>, aad: Bytes<'js>, data: Bytes<'js>) -> rquickjs::Result<Option<Bytes<'js>>> { give(c, crate::crypt::encrypt(&raw(&key), &raw(&iv), &raw(&aad), &raw(&data))) }
fn unseal<'js>(c: Ctx<'js>, key: Bytes<'js>, iv: Bytes<'js>, aad: Bytes<'js>, data: Bytes<'js>) -> rquickjs::Result<Option<Bytes<'js>>> { give(c, crate::crypt::decrypt(&raw(&key), &raw(&iv), &raw(&aad), &raw(&data))) }
fn encode<'js>(c: Ctx<'js>, s: String) -> rquickjs::Result<Bytes<'js>> { TypedArray::new(c, s.into_bytes()) }

/// 窓の側でやってもらうこと
#[derive(Debug, PartialEq)]
pub enum Ask { Open(String), Copy(String), Reload, Notify(Note) }
/// 締切や予定の通知。company は、押したときに開く会社の id
#[derive(Clone, Debug, PartialEq)]
pub struct Note { pub key: String, pub company: String, pub title: String, pub body: String }

pub struct Js {
    cx: Context,
    host: Rc<RefCell<dyn Host>>,
    pub asks: Rc<RefCell<Vec<Ask>>>,
    /// 画面のコードで起きた失敗。試験ではこれが空かを見る
    pub errors: Rc<RefCell<Vec<String>>>,
    /// JS 側に pointermove 等のリスナーが1件以上登録されているか
    move_watch: Rc<Cell<bool>>,
    /// 直前の tick/frame 以降に JS を実行したか（未実行かつタイマー未到達なら毎コマの JS 往復を省く）
    pub dirty: Cell<bool>,
}

#[derive(Clone, Copy, Default, Debug)]
pub struct Mouse { pub x: f32, pub y: f32, pub dx: f32, pub dy: f32, pub button: i32, pub buttons: u32, pub ctrl: bool, pub shift: bool, pub alt: bool, pub n: u32 }

impl Js {
    pub fn new(host: Rc<RefCell<dyn Host>>, store: Rc<RefCell<Store>>, net: Rc<Net>, site: &Site, files: &Files) -> Self {
        let rt = Runtime::new().expect("JS を動かせません");
        rt.set_loader(Bundle, Bundle);
        // 60社ぶんの HTML を組むときに、深い入れ子でも足りるだけ取る
        rt.set_max_stack_size(4 << 20);
        rt.set_gc_threshold(16 << 20);
        let cx = Context::full(&rt).expect("JS を動かせません");
        let move_watch = Rc::new(Cell::new(false));
        let me = Self { cx, host: host.clone(), asks: Default::default(), errors: Default::default(), move_watch: move_watch.clone(), dirty: Cell::new(true) };
        let began = Instant::now();
        me.cx.with(|c| -> rquickjs::Result<()> {
            let n = Object::new(c.clone())?;
            macro_rules! f { ($name:literal, $body:expr) => { n.set($name, Function::new(c.clone(), $body)?)?; } }
            let h = host.clone(); f!("commit", move |s: String| h.borrow_mut().commit(&s));
            let w = move_watch.clone(); f!("watch", move |on: bool| w.set(on));
            let h = host.clone(); f!("box", move |id: u32| h.borrow_mut().rect(id).to_vec());
            let h = host.clone(); f!("scroll", move |id: u32, x: f64, y: f64, smooth: bool| h.borrow_mut().scroll(id, x, y, smooth));
            let h = host.clone(); f!("reveal", move |id: u32, smooth: bool| h.borrow_mut().reveal(id, smooth));
            let h = host.clone(); f!("hit", move |x: f64, y: f64| h.borrow_mut().hit(x, y));
            let h = host.clone(); f!("size", move || h.borrow().size().to_vec());
            let h = host.clone(); f!("select", move |id: u32, a: usize, b: usize| h.borrow_mut().select(id, a, b));
            f!("now", move || began.elapsed().as_secs_f64() * 1000.0);
            f!("random", |n: usize| { let mut b = vec![0u8; n]; getrandom::fill(&mut b).expect("乱数を作れません"); b });
            // 時間のかかる計算と通信は、裏の係に頼む。返事は reply で届く
            f!("digest", digest); f!("hkdf", hkdf); f!("seal", seal); f!("unseal", unseal); f!("encode", encode);
            f!("decode", |b: Bytes| String::from_utf8_lossy(&raw(&b)).into_owned());
            let w = net.clone(); f!("pbkdf2", move |id: u32, pw: Bytes, salt: Bytes, turns: u32, len: usize| { let (pw, salt) = (raw(&pw), raw(&salt)); w.work(id, move || crate::crypt::pbkdf2(&pw, &salt, turns, len)) });
            let w = net.clone(); f!("fetch", move |id: u32, url: String, method: String, headers: Vec<Vec<String>>, body: String| {
                let headers = headers.into_iter().filter_map(|h| <[String; 2]>::try_from(h).ok()).map(|[k, v]| (k, v)).collect();
                w.fetch(id, net::Ask { url, method, headers, body: body.into_bytes() })
            });
            let w = net.clone(); f!("stop", move |id: u32| w.stop(id));
            let w = net.clone(); f!("picture", move |url: String| w.picture(url));
            let (w, d) = (net.clone(), files.clone()); f!("pick", move |id: u32, json: bool| { let d = d.clone(); w.later(move || Reply::Picked(id, d.pick(json))) });
            let (w, d) = (net.clone(), files.clone()); f!("save", move |name: String, body: String| { let d = d.clone(); w.later(move || Reply::Saved(d.save(&name, body.as_bytes()))) });
            f!("base64", |b: Bytes| crate::picture::base64(&raw(&b)));
            f!("thumb", |url: String, w: u32, h: u32, at: Vec<f64>| crate::picture::thumb(&url, (w, h), &at));
            f!("paste", || arboard::Clipboard::new().and_then(|mut b| b.get_text()).ok());
            n.set("site", site.url.as_str())?;
            let s = store.clone(); f!("get", move |k: String| s.borrow().get(&k).cloned());
            let s = store.clone(); f!("set", move |k: String, v: String| s.borrow_mut().set(k, v));
            let s = store.clone(); f!("del", move |k: String| s.borrow_mut().del(&k));
            let s = store.clone(); f!("keys", move || s.borrow().keys());
            let a = me.asks.clone(); f!("open", move |u: String| a.borrow_mut().push(Ask::Open(u)));
            let a = me.asks.clone(); f!("copy", move |t: String| a.borrow_mut().push(Ask::Copy(t)));
            let a = me.asks.clone(); f!("notify", move |key: String, company: String, title: String, body: String| a.borrow_mut().push(Ask::Notify(Note { key, company, title, body })));
            let a = me.asks.clone(); f!("reload", move || a.borrow_mut().push(Ask::Reload));
            let e = me.errors.clone();
            f!("log", move |kind: String, msg: String| {
                if cfg!(debug_assertions) { eprintln!("[{kind}] {msg}"); }
                if kind == "error" { e.borrow_mut().push(msg); }
            });
            c.globals().set("__native", n)?;
            Ok(())
        }).expect("JS の窓口を作れません");
        me.eval(include_str!("../js/dom.js"), "dom.js");
        me.eval(DOMAIN, "domain.js");
        me
    }

    /// 画面のコードを始める。demo があれば、作り物の会社を入れてから始める（数は、足す会社の数）
    pub fn start(&self, demo: Option<u32>) {
        let from = INDEX.find("<body>").map_or(0, |i| i + 6);
        // 起動中の幕は Windows 版では出さない。1枚目を描いてから窓を見せるので、いらない
        let body = &INDEX[from..INDEX.find("</body>").unwrap_or(INDEX.len())];
        let from = body.find("<div id=\"app\">").unwrap_or(0);
        self.page::<()>("load", |_, f| f.call((body[from..].split("<script").next(),)));
        let fill = demo.map_or(String::new(), |n| format!("import {{ route }} from './js/local/backend.js'; import {{ fill }} from './js/demo.js'; fill(route, {n});"));
        self.module(&format!("import './js/main.js'; {fill}"));
        self.module("import { start } from './js/main.js'; globalThis.__app = start();");
        self.module("import { start, open } from './js/notify.js'; globalThis.__show = open; start();");
    }

    fn fail(&self, at: &str, e: String) {
        if cfg!(debug_assertions) { eprintln!("[{at}] {e}"); }
        self.errors.borrow_mut().push(format!("{at}: {e}"));
    }
    pub fn eval(&self, src: &str, name: &str) {
        self.dirty.set(true);
        self.cx.with(|c| if let Err(e) = c.eval::<(), _>(src).catch(&c) { self.fail(name, e.to_string()); });
        self.jobs();
    }
    /// 値を文字で受け取る（画像の書き出しと試験で使う）
    pub fn ask(&self, src: &str) -> String {
        self.dirty.set(true);
        let out = self.cx.with(|c| c.eval::<rquickjs::Coerced<String>, _>(src).catch(&c).map(|s| s.0).unwrap_or_else(|e| format!("失敗：{e}")));
        self.jobs();
        out
    }
    pub fn module(&self, src: &str) {
        self.dirty.set(true);
        self.cx.with(|c| {
            let r = Module::evaluate(c.clone(), "start.js", src).catch(&c).map_err(|e| e.to_string());
            match r { Err(e) => self.fail("module", e), Ok(p) => if let Err(e) = p.finish::<()>().catch(&c) { self.fail("module", e.to_string()); } }
        });
        self.jobs();
    }
    /// 約束（Promise）の続きを片付ける
    fn jobs(&self) { self.cx.with(|c| while c.drain_jobs().is_err() {}); }

    fn page<T: Default>(&self, name: &str, call: impl for<'js> FnOnce((), Function<'js>) -> rquickjs::Result<T>) -> T {
        let out = self.cx.with(|c| {
            let r = c.globals().get::<_, Object>("__page").and_then(|p| p.get::<_, Function>(name)).and_then(|f| call((), f)).catch(&c).map_err(|e| e.to_string());
            r.unwrap_or_else(|e| { self.fail(name, e); T::default() })
        });
        self.jobs();
        out
    }
    fn mouse<'js>(c: &Ctx<'js>, m: Mouse) -> rquickjs::Result<Object<'js>> {
        let o = Object::new(c.clone())?;
        o.set("x", m.x)?; o.set("y", m.y)?; o.set("dx", m.dx)?; o.set("dy", m.dy)?; o.set("b", m.button)?; o.set("bs", m.buttons)?;
        o.set("ctrl", m.ctrl)?; o.set("shift", m.shift)?; o.set("alt", m.alt)?; o.set("n", m.n)?;
        Ok(o)
    }
    /// 裏の係からの返事を、待っている処理に渡す
    pub fn reply(&self, r: Reply) {
        self.dirty.set(true);
        match r {
            Reply::Bytes(id, v) => self.page::<()>("reply", |_, f| { let b = give(f.ctx().clone(), v)?; f.call((id, b)) }),
            Reply::Http(id, r) => { let (status, body) = r.map_or((0, String::new()), |r| (r.status, String::from_utf8_lossy(&r.body).into_owned())); self.page::<()>("answer", |_, f| f.call((id, status, body))) }
            Reply::Picture(url, i) => {
                let (w, h) = i.as_ref().map_or((0, 0), |i| i.dimensions());
                if let Some(i) = i { self.host.borrow_mut().picture(url.clone(), i); }
                self.page::<()>("picture", |_, f| f.call((url, w, h)));
            }
            Reply::Picked(id, p) => self.page::<()>("picked", |_, f| {
                let Some(p) = p else { return f.call((id,)) };
                let body = Bytes::new(f.ctx().clone(), p.body)?;
                f.call((id, p.name, p.size as f64, body))
            }),
            // 「書き出しました」は、本当に書き終わってから出す
            Reply::Saved(s) => self.module(&format!("import {{ toast }} from './js/ui/notice.js'; __page.saved(toast, {});", match s { Saved::Done => 1, Saved::Quit => 0, Saved::Failed => -1 })),
            Reply::Online(on) => self.page::<()>("online", |_, f| f.call((on,))),
        }
    }
    pub fn flush(&self) { self.page::<()>("flush", |_, f| f.call(())); }
    pub fn watching_move(&self) -> bool { self.move_watch.get() }
    /// 止められたら true
    pub fn pointer(&self, kind: &str, id: u32, m: Mouse) -> bool { self.dirty.set(true); self.page("pointer", |_, f| { let o = Self::mouse(f.ctx(), m)?; f.call((kind, id, o)) }) }
    pub fn click(&self, id: u32, m: Mouse) { self.dirty.set(true); self.page::<()>("click", |_, f| { let o = Self::mouse(f.ctx(), m)?; f.call((id, o)) }) }
    pub fn wheel(&self, id: u32, dx: f32, dy: f32, m: Mouse) -> bool { self.dirty.set(true); self.page("wheel", |_, f| { let o = Self::mouse(f.ctx(), m)?; f.call((id, dx, dy, o)) }) }
    pub fn key(&self, down: bool, key: &str, m: Mouse, repeat: bool, ime: bool) -> bool {
        self.dirty.set(true);
        self.page("key", |_, f| { let o = Self::mouse(f.ctx(), m)?; o.set("key", key)?; o.set("rep", repeat)?; o.set("ime", ime)?; f.call((if down { "keydown" } else { "keyup" }, o)) })
    }
    pub fn input(&self, id: u32, v: &str, from: usize, to: usize) { self.dirty.set(true); self.page::<()>("input", |_, f| f.call((id, v, from, to))) }
    pub fn scrolled(&self, id: u32) { self.dirty.set(true); self.page::<()>("scroll", |_, f| f.call((id,))) }
    pub fn ended(&self, id: u32, kind: &str, name: &str) { self.dirty.set(true); self.page::<()>("ended", |_, f| f.call((id, kind, name))) }
    pub fn resized(&self) { self.dirty.set(true); self.page::<()>("resize", |_, f| f.call(())) }
    pub fn visible(&self, on: bool) { self.dirty.set(true); self.page::<()>("visible", |_, f| f.call((on,))) }
    pub fn close(&self) { self.dirty.set(true); self.page::<()>("close", |_, f| f.call(())) }
    /// 次のコマを待っていた処理を動かす
    pub fn frame(&self, ms: f64) -> bool { self.page("frame", |_, f| f.call((ms, Opt(None::<bool>)))) }
    /// 時間が来た処理を動かし、次に起きるまでのミリ秒を返す（無ければマイナス）
    pub fn tick(&self) -> f64 { self.page("tick", |_, f| f.call(())) }
    /// frame の中で増えたタイマーも含め、次に起きるまでのミリ秒を返す（無ければマイナス）
    pub fn next_timer(&self) -> f64 { self.page("next", |_, f| f.call(())) }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// 並べることをしない相手。計算と保存だけを試す
    struct Blind;
    impl Host for Blind {
        fn commit(&mut self, _: &str) {}
        fn rect(&mut self, _: u32) -> [f64; 14] { [0.0, 0.0, 100.0, 40.0, 0.0, 0.0, 100.0, 40.0, 100.0, 40.0, 100.0, 40.0, 0.0, 0.0] }
        fn scroll(&mut self, _: u32, _: f64, _: f64, _: bool) {}
        fn reveal(&mut self, _: u32, _: bool) {}
        fn hit(&mut self, _: f64, _: f64) -> u32 { 0 }
        fn size(&self) -> [f64; 3] { [1440.0, 900.0, 2.0] }
        fn select(&mut self, _: u32, _: usize, _: usize) {}
        fn picture(&mut self, _: String, _: image::RgbaImage) {}
    }
    fn wait(js: &Js, ms: u64) {
        let t = Instant::now();
        while t.elapsed().as_millis() < ms as u128 { js.frame(0.0); js.tick(); std::thread::sleep(std::time::Duration::from_millis(5)); }
    }

    fn blind(store: Rc<RefCell<Store>>) -> (Js, Rc<Net>) {
        let net = Rc::new(Net::new(Default::default(), true, None));
        (Js::new(Rc::new(RefCell::new(Blind)), store, net.clone(), &Site::dev("http://localhost:8788/v2/").unwrap(), &Files::trial()), net)
    }
    /// 約束の答えが globalThis.out に入るまで待つ
    fn answer(js: &Js, net: &Net, src: &str) -> String {
        js.eval("globalThis.out = undefined", "待つ");
        js.module(&format!("import * as e from './js/e2ee.js'; const v = globalThis.v; (async () => {{ {src} }})().then((r) => {{ globalThis.out = String(r); }}, (r) => {{ globalThis.out = '失敗：' + r.message; }});"));
        let t = Instant::now();
        while js.ask("out") == "undefined" {
            assert!(t.elapsed().as_secs() < 60, "返事が来ない");
            while let Some(r) = net.take() { js.reply(r); }
            js.tick();
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        js.ask("out")
    }

    /// e2ee.json は、今のアプリと同じ e2ee.js を本物の Web Crypto（Node）で動かして作った、作り物のデータ
    #[test]
    fn 今のアプリで暗号化したものを開ける() {
        let (js, net) = blind(Rc::new(RefCell::new(Store::memory())));
        js.eval(concat!("globalThis.v = ", include_str!("e2ee.json")), "見本");
        assert_eq!(answer(&js, &net, "return (await e.deriveKeys(v.key)).token === v.token"), "true");
        // ID とパスワードの全角・半角をそろえる所と、60万回の計算まで同じになる
        assert_eq!(answer(&js, &net, "const l = await e.deriveLogin(v.id, v.pw); return [l.name === v.name, l.auth === v.auth, await e.unwrapSyncKey(l, v.box) === v.key].join()"), "true,true,true");
        assert_eq!(answer(&js, &net, "const { encKey } = await e.deriveKeys(v.key); return JSON.stringify([await e.open(encKey, v.wire), await e.open(encKey, v.goneWire)]) === JSON.stringify([v.rec, v.gone])"), "true");
        // 自分で閉じて自分で開く。時刻を書き換えられたら開けない
        assert_eq!(answer(&js, &net, "const { encKey } = await e.deriveKeys(v.key); const w = await e.seal(encKey, v.rec); return w.ct !== v.wire.ct && JSON.stringify(await e.open(encKey, w)) === JSON.stringify(v.rec)"), "true");
        assert!(answer(&js, &net, "const { encKey } = await e.deriveKeys(v.key); await e.open(encKey, Object.assign({}, v.wire, { updated_at: v.wire.updated_at + 1 })); return '開けた'").starts_with("失敗："));
        assert!(answer(&js, &net, "const l = await e.deriveLogin(v.id, v.pw + 'x'); return e.unwrapSyncKey(l, v.box)").starts_with("失敗："));
        // 本番の同期先へは、試しの間は送れない
        assert_eq!(answer(&js, &net, "return fetch('https://shukatsu-sync.yuinaty.workers.dev/v1/health').then(() => '届いた')"), "失敗：つながりませんでした。");
        assert_eq!(*js.errors.borrow(), Vec::<String>::new());
    }

    /// 本物の Wikidata などに聞くので、ふだんは回さない。cargo test -- --ignored で回す
    #[test]
    #[ignore]
    fn 会社名の候補とロゴを本物の相手から取る() {
        let net = Rc::new(Net::new(Default::default(), false, None));
        let js = Js::new(Rc::new(RefCell::new(Blind)), Rc::new(RefCell::new(Store::memory())), net.clone(), &Site::real(), &Default::default());
        // 外部サービスが OFF の間は、どこにも聞かない
        assert_eq!(answer(&js, &net, "return (await import('./js/logo.js')).wdSuggest('トヨタ自動車').then((l) => l.length)"), "0");
        js.eval("localStorage.setItem('sk2_ext', '1')", "外部サービスを ON");
        let got = answer(&js, &net, "const l = await import('./js/logo.js'); return (await l.wdSuggest('トヨタ自動車')).map((x) => JSON.stringify(x)).join()");
        assert!(got.contains("トヨタ"), "{got}");
        let got = answer(&js, &net, "return Promise.all(['https://www.google.com/s2/favicons?domain=wikipedia.org&sz=256', 'https://icons.duckduckgo.com/ip3/wikipedia.org.ico', 'https://ja.wikipedia.org/nai.png'].map((u) => new Promise((r) => { const i = new window.Image(); i.onload = () => r(i.naturalWidth > 0); i.onerror = () => r('なし'); i.src = u; })))");
        assert_eq!(got, "true,true,なし");
    }

    #[test]
    fn 小窓は閉じる動きのあいだ残り_終わったら消える() {
        let store = Rc::new(RefCell::new(Store::memory()));
        store.borrow_mut().set("sk2_welcomed".into(), "1".into());
        let (js, _) = blind(store.clone());
        js.start(Some(0));
        wait(&js, 700);
        js.eval("import('./js/ui/dialog.js').then((m) => m.ask({ title: '消しますか？' }))", "小窓");
        wait(&js, 100);
        assert_eq!(js.ask("document.querySelectorAll('.dlgwrap').length"), "1");
        js.eval("document.querySelector('.dlg .dlg-no').click()", "閉じる");
        assert_eq!(js.ask("document.querySelectorAll('.dlgwrap.out').length"), "1");
        wait(&js, 400);
        assert_eq!(js.ask("document.querySelectorAll('.dlgwrap').length"), "0");
        assert_eq!(*js.errors.borrow(), Vec::<String>::new());
        js.close();
    }

    #[test]
    fn 今のアプリのコードがそのまま動き端末に残る() {
        let store = Rc::new(RefCell::new(Store::memory()));
        store.borrow_mut().set("sk2_welcomed".into(), "1".into());
        let (js, _) = blind(store.clone());
        let t = Instant::now();
        js.start(Some(0));
        eprintln!("始まるまで {:?}", t.elapsed());
        wait(&js, 700);
        assert_eq!(js.ask("document.querySelectorAll('.lane[data-lane=\"todo\"] .row').length"), "12");
        assert_eq!(js.ask("document.querySelector('.hero h1').textContent"), "サンプル商事");

        // 会社を開いて「完了にして結果待ちへ」
        js.eval("document.querySelector('.lane[data-lane=\"todo\"] .row').click()", "開く");
        wait(&js, 300);
        assert_eq!(js.ask("document.querySelector('#side .card').dataset.id !== ''"), "true");
        js.eval("document.querySelector('#side [data-act=\"done\"]').click()", "完了");
        wait(&js, 400);
        assert!(js.ask("document.querySelector('#side').textContent").contains("結果待ち"));
        assert_eq!(js.ask("document.querySelectorAll('.lane[data-lane=\"todo\"] .row').length"), "11");

        // 追加
        js.eval("document.querySelector('#tabbar [data-act=\"add\"]').click()", "追加を開く");
        wait(&js, 300);
        js.eval("document.getElementById('nC').value = '足した会社'; document.querySelector('[data-act=\"add-company\"]').click()", "追加");
        wait(&js, 500);
        assert!(js.ask("document.getElementById('app').textContent").contains("足した会社"));
        assert_eq!(*js.errors.borrow(), Vec::<String>::new());
        js.close();
        assert!(store.borrow().get("sk2_db").unwrap().contains("足した会社"));
    }
}
