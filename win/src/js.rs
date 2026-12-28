//! 画面のコード（v2/js）を動かすエンジン。
//!   js/bundle.rs  動かすファイルの一覧と読み込み
//!   js/port.rs    画面のコードに渡す窓口（__native）
//!   js/events.rs  マウス・キー・返事・時間を、画面のコードへ知らせる
mod bundle;
mod events;
mod port;

use crate::files::Files;
use crate::net::{Net, Site};
use crate::store::Store;
use bundle::{Bundle, DOMAIN, INDEX};
use rquickjs::{CatchResultExt, Context, Function, Module, Object, Runtime};
use std::cell::{Cell, RefCell};
use std::rc::Rc;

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
        let me = Self { cx, host, asks: Default::default(), errors: Default::default(), move_watch: Default::default(), dirty: Cell::new(true) };
        me.cx.with(|c| port::open(&c, &me, store, net, site, files)).expect("JS の窓口を作れません");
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
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;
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
    fn 入力欄の消すボタンは欄から外さずに文字を消す() {
        let store = Rc::new(RefCell::new(Store::memory()));
        store.borrow_mut().set("sk2_welcomed".into(), "1".into());
        let (js, _) = blind(store.clone());
        js.start(Some(0));
        wait(&js, 700);
        js.eval("document.querySelector('.tabbar [data-act=\"search\"]').click()", "検索を開く");
        wait(&js, 300);
        js.eval("const q = document.getElementById('q'); q.focus(); q.value = 'サンプル'; q.dispatchEvent(new Event('input', { bubbles: true }))", "打つ");
        let id = |of: &str| js.ask(&format!("document.querySelector('{of}')._id")).parse::<u32>().unwrap();
        let state = || js.ask("[document.getElementById('q').value, document.activeElement.id].join('|')");
        let clear = id("#q + .fclear.on");
        assert!(js.pointer("pointerdown", clear, Mouse::default()));
        assert_eq!(state(), "サンプル|q");
        js.pointer("pointerup", clear, Mouse::default());
        js.click(clear, Mouse::default());
        assert_eq!(state(), "|q");
        // ほかの所を押したときは、いつもどおり欄から外れる
        js.pointer("pointerdown", id("#qres"), Mouse::default());
        assert_eq!(state(), "|");
        assert_eq!(*js.errors.borrow(), Vec::<String>::new());
        js.close();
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
