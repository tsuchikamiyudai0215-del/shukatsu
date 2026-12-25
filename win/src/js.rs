//! 画面のコード（v2/js）を動かすエンジン。
//! ファイルは v2 のものをそのまま読む。書き写すと、計算や操作の決まりが2か所になってしまうため。
//! 差し替えるのは、ガラスのように Rust が自分で描くものだけ（win/js/ui）。
use crate::store::Store;
use rquickjs::loader::{ImportAttributes, Loader, Resolver};
use rquickjs::module::Declared;
use rquickjs::prelude::Opt;
use rquickjs::{CatchResultExt, Context, Ctx, Function, Module, Object, Runtime};
use std::cell::RefCell;
use std::rc::Rc;
use std::time::Instant;

macro_rules! files { ($($n:literal)*) => { &[$(($n, include_str!(concat!("../../v2/", $n)))),*] } }
const FILES: &[(&str, &str)] = files!(
    "js/main.js" "js/api.js" "js/e2ee.js" "js/format.js" "js/html.js" "js/logo.js" "js/prefs.js" "js/qr.js" "js/state.js" "js/storage.js" "js/store.js"
    "js/local/backend.js" "js/local/db.js" "js/local/transfer.js" "js/sync/engine.js" "js/sync/merge.js"
    "js/ui/dialog.js" "js/ui/editing.js" "js/ui/fieldfx.js" "js/ui/notice.js" "js/ui/popover.js" "js/ui/reel.js" "js/ui/reorder.js" "js/ui/select.js" "js/ui/sheet.js"
    "js/views/add.js" "js/views/data.js" "js/views/detail.js" "js/views/fields.js" "js/views/ig.js" "js/views/list.js" "js/views/passport.js" "js/views/search.js" "js/views/setup.js"
);
const OURS: &[(&str, &str)] = &[
    ("js/ui/glass.js", include_str!("../js/ui/glass.js")),
    ("js/ui/liquid.js", include_str!("../js/ui/liquid.js")),
    ("js/ui/glow.js", include_str!("../js/ui/glow.js")),
    ("js/demo.js", include_str!("../js/demo.js")),
];
const DOMAIN: &str = include_str!("../../v2/shared/domain.js");
const INDEX: &str = include_str!("../../v2/index.html");

struct Files;
impl Resolver for Files {
    fn resolve<'js>(&mut self, _: &Ctx<'js>, base: &str, name: &str, _: Option<ImportAttributes<'js>>) -> rquickjs::Result<String> {
        if !name.starts_with('.') { return Ok(name.into()); }
        let mut at: Vec<&str> = base.split('/').collect();
        at.pop();
        for p in name.split('/') { match p { "." => {} ".." => { at.pop(); } p => at.push(p) } }
        Ok(at.join("/"))
    }
}
impl Loader for Files {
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
}

/// 窓の側でやってもらうこと
#[derive(Debug, PartialEq)]
pub enum Ask { Open(String), Copy(String), Reload }

pub struct Js {
    cx: Context,
    pub asks: Rc<RefCell<Vec<Ask>>>,
    /// 画面のコードで起きた失敗。試験ではこれが空かを見る
    pub errors: Rc<RefCell<Vec<String>>>,
}

#[derive(Clone, Copy, Default, Debug)]
pub struct Mouse { pub x: f32, pub y: f32, pub dx: f32, pub dy: f32, pub button: i32, pub buttons: u32, pub ctrl: bool, pub shift: bool, pub alt: bool, pub n: u32 }

impl Js {
    pub fn new(host: Rc<RefCell<dyn Host>>, store: Rc<RefCell<Store>>) -> Self {
        let rt = Runtime::new().expect("JS を動かせません");
        rt.set_loader(Files, Files);
        // 60社ぶんの HTML を組むときに、深い入れ子でも足りるだけ取る
        rt.set_max_stack_size(4 << 20);
        rt.set_gc_threshold(16 << 20);
        let cx = Context::full(&rt).expect("JS を動かせません");
        let me = Self { cx, asks: Default::default(), errors: Default::default() };
        let began = Instant::now();
        me.cx.with(|c| -> rquickjs::Result<()> {
            let n = Object::new(c.clone())?;
            macro_rules! f { ($name:literal, $body:expr) => { n.set($name, Function::new(c.clone(), $body)?)?; } }
            let h = host.clone(); f!("commit", move |s: String| h.borrow_mut().commit(&s));
            let h = host.clone(); f!("box", move |id: u32| h.borrow_mut().rect(id).to_vec());
            let h = host.clone(); f!("scroll", move |id: u32, x: f64, y: f64, smooth: bool| h.borrow_mut().scroll(id, x, y, smooth));
            let h = host.clone(); f!("reveal", move |id: u32, smooth: bool| h.borrow_mut().reveal(id, smooth));
            let h = host.clone(); f!("hit", move |x: f64, y: f64| h.borrow_mut().hit(x, y));
            let h = host.clone(); f!("size", move || h.borrow().size().to_vec());
            let h = host.clone(); f!("select", move |id: u32, a: usize, b: usize| h.borrow_mut().select(id, a, b));
            f!("now", move || began.elapsed().as_secs_f64() * 1000.0);
            f!("random", |n: usize| { let mut b = vec![0u8; n]; getrandom::fill(&mut b).expect("乱数を作れません"); b });
            let s = store.clone(); f!("get", move |k: String| s.borrow().get(&k).cloned());
            let s = store.clone(); f!("set", move |k: String, v: String| s.borrow_mut().set(k, v));
            let s = store.clone(); f!("del", move |k: String| s.borrow_mut().del(&k));
            let s = store.clone(); f!("keys", move || s.borrow().keys());
            let a = me.asks.clone(); f!("open", move |u: String| a.borrow_mut().push(Ask::Open(u)));
            let a = me.asks.clone(); f!("copy", move |t: String| a.borrow_mut().push(Ask::Copy(t)));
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
    }

    fn fail(&self, at: &str, e: String) {
        if cfg!(debug_assertions) { eprintln!("[{at}] {e}"); }
        self.errors.borrow_mut().push(format!("{at}: {e}"));
    }
    pub fn eval(&self, src: &str, name: &str) {
        self.cx.with(|c| if let Err(e) = c.eval::<(), _>(src).catch(&c) { self.fail(name, e.to_string()); });
        self.jobs();
    }
    /// 値を文字で受け取る（画像の書き出しと試験で使う）
    pub fn ask(&self, src: &str) -> String {
        let out = self.cx.with(|c| c.eval::<rquickjs::Coerced<String>, _>(src).catch(&c).map(|s| s.0).unwrap_or_else(|e| format!("失敗：{e}")));
        self.jobs();
        out
    }
    pub fn module(&self, src: &str) {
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
    pub fn flush(&self) { self.page::<()>("flush", |_, f| f.call(())); }
    /// 止められたら true
    pub fn pointer(&self, kind: &str, id: u32, m: Mouse) -> bool { self.page("pointer", |_, f| { let o = Self::mouse(f.ctx(), m)?; f.call((kind, id, o)) }) }
    pub fn captured(&self) -> bool { self.page("captured", |_, f| f.call(())) }
    pub fn click(&self, id: u32, m: Mouse) { self.page::<()>("click", |_, f| { let o = Self::mouse(f.ctx(), m)?; f.call((id, o)) }) }
    pub fn wheel(&self, id: u32, dx: f32, dy: f32, m: Mouse) -> bool { self.page("wheel", |_, f| { let o = Self::mouse(f.ctx(), m)?; f.call((id, dx, dy, o)) }) }
    pub fn key(&self, down: bool, key: &str, m: Mouse, repeat: bool, ime: bool) -> bool {
        self.page("key", |_, f| { let o = Self::mouse(f.ctx(), m)?; o.set("key", key)?; o.set("rep", repeat)?; o.set("ime", ime)?; f.call((if down { "keydown" } else { "keyup" }, o)) })
    }
    pub fn input(&self, id: u32, v: &str, from: usize, to: usize) { self.page::<()>("input", |_, f| f.call((id, v, from, to))) }
    pub fn scrolled(&self, id: u32) { self.page::<()>("scroll", |_, f| f.call((id,))) }
    pub fn ended(&self, id: u32, kind: &str, name: &str) { self.page::<()>("ended", |_, f| f.call((id, kind, name))) }
    pub fn resized(&self) { self.page::<()>("resize", |_, f| f.call(())) }
    pub fn visible(&self, on: bool) { self.page::<()>("visible", |_, f| f.call((on,))) }
    pub fn close(&self) { self.page::<()>("close", |_, f| f.call(())) }
    /// 次のコマを待っていた処理を動かす
    pub fn frame(&self, ms: f64) -> bool { self.page("frame", |_, f| f.call((ms, Opt(None::<bool>)))) }
    /// 時間が来た処理を動かし、次に起きるまでのミリ秒を返す（無ければマイナス）
    pub fn tick(&self) -> f64 { self.page("tick", |_, f| f.call(())) }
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
    }
    fn wait(js: &Js, ms: u64) {
        let t = Instant::now();
        while t.elapsed().as_millis() < ms as u128 { js.frame(0.0); js.tick(); std::thread::sleep(std::time::Duration::from_millis(5)); }
    }

    #[test]
    fn 今のアプリのコードがそのまま動き端末に残る() {
        let store = Rc::new(RefCell::new(Store::memory()));
        store.borrow_mut().set("sk2_welcomed".into(), "1".into());
        let js = Js::new(Rc::new(RefCell::new(Blind)), store.clone());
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
