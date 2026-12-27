//! 画面のコードに渡す窓口（__native）。画面のコードが頼んでくることは、すべてここを通る。
use super::{Ask, Js, Note};
use crate::files::Files;
use crate::net::{self, Net, Reply, Site};
use crate::store::Store;
use rquickjs::{Ctx, Function, Object, TypedArray};
use std::cell::RefCell;
use std::rc::Rc;
use std::time::Instant;

pub(super) type Bytes<'js> = TypedArray<'js, u8>;
/// 画面のコードから来たバイト列を写し取る
fn raw(b: &Bytes) -> Vec<u8> {
    // SAFETY: 写し終わるまで JS は動かないので、元の場所が書き換わったり消えたりしない
    unsafe { b.as_bytes() }.unwrap_or_default().to_vec()
}
pub(super) fn give<'js>(c: Ctx<'js>, v: Option<Vec<u8>>) -> rquickjs::Result<Option<Bytes<'js>>> { v.map(|v| TypedArray::new(c, v)).transpose() }
fn digest<'js>(c: Ctx<'js>, b: Bytes<'js>) -> rquickjs::Result<Option<Bytes<'js>>> { give(c, Some(crate::crypt::sha256(&raw(&b)).to_vec())) }
fn hkdf<'js>(c: Ctx<'js>, key: Bytes<'js>, salt: Bytes<'js>, info: Bytes<'js>, len: usize) -> rquickjs::Result<Option<Bytes<'js>>> { give(c, crate::crypt::hkdf(&raw(&key), &raw(&salt), &raw(&info), len)) }
fn seal<'js>(c: Ctx<'js>, key: Bytes<'js>, iv: Bytes<'js>, aad: Bytes<'js>, data: Bytes<'js>) -> rquickjs::Result<Option<Bytes<'js>>> { give(c, crate::crypt::encrypt(&raw(&key), &raw(&iv), &raw(&aad), &raw(&data))) }
fn unseal<'js>(c: Ctx<'js>, key: Bytes<'js>, iv: Bytes<'js>, aad: Bytes<'js>, data: Bytes<'js>) -> rquickjs::Result<Option<Bytes<'js>>> { give(c, crate::crypt::decrypt(&raw(&key), &raw(&iv), &raw(&aad), &raw(&data))) }
fn encode<'js>(c: Ctx<'js>, s: String) -> rquickjs::Result<Bytes<'js>> { TypedArray::new(c, s.into_bytes()) }

macro_rules! f { ($c:ident, $n:ident, $name:literal, $body:expr) => { $n.set($name, Function::new($c.clone(), $body)?)?; } }

pub(super) fn open(c: &Ctx, js: &Js, store: Rc<RefCell<Store>>, net: Rc<Net>, site: &Site, files: &Files) -> rquickjs::Result<()> {
    let n = Object::new(c.clone())?;
    screen(c, &n, js)?;
    tools(c, &n)?;
    outside(c, &n, net, files)?;
    n.set("site", site.url.as_str())?;
    keep(c, &n, store)?;
    asks(c, &n, js)?;
    c.globals().set("__native", n)
}
/// 並べた結果や窓について聞く
fn screen<'js>(c: &Ctx<'js>, n: &Object<'js>, js: &Js) -> rquickjs::Result<()> {
    let (host, move_watch) = (&js.host, &js.move_watch);
    let h = host.clone(); f!(c, n, "commit", move |s: String| h.borrow_mut().commit(&s));
    let w = move_watch.clone(); f!(c, n, "watch", move |on: bool| w.set(on));
    let h = host.clone(); f!(c, n, "box", move |id: u32| h.borrow_mut().rect(id).to_vec());
    let h = host.clone(); f!(c, n, "scroll", move |id: u32, x: f64, y: f64, smooth: bool| h.borrow_mut().scroll(id, x, y, smooth));
    let h = host.clone(); f!(c, n, "reveal", move |id: u32, smooth: bool| h.borrow_mut().reveal(id, smooth));
    let h = host.clone(); f!(c, n, "hit", move |x: f64, y: f64| h.borrow_mut().hit(x, y));
    let h = host.clone(); f!(c, n, "size", move || h.borrow().size().to_vec());
    let h = host.clone(); f!(c, n, "select", move |id: u32, a: usize, b: usize| h.borrow_mut().select(id, a, b));
    Ok(())
}
/// その場で答えの出る計算
fn tools<'js>(c: &Ctx<'js>, n: &Object<'js>) -> rquickjs::Result<()> {
    let began = Instant::now();
    f!(c, n, "now", move || began.elapsed().as_secs_f64() * 1000.0);
    f!(c, n, "random", |n: usize| { let mut b = vec![0u8; n]; getrandom::fill(&mut b).expect("乱数を作れません"); b });
    f!(c, n, "digest", digest); f!(c, n, "hkdf", hkdf); f!(c, n, "seal", seal); f!(c, n, "unseal", unseal); f!(c, n, "encode", encode);
    f!(c, n, "decode", |b: Bytes| String::from_utf8_lossy(&raw(&b)).into_owned());
    f!(c, n, "base64", |b: Bytes| crate::picture::base64(&raw(&b)));
    f!(c, n, "thumb", |url: String, w: u32, h: u32, at: Vec<f64>| crate::picture::thumb(&url, (w, h), &at));
    f!(c, n, "paste", || arboard::Clipboard::new().and_then(|mut b| b.get_text()).ok());
    Ok(())
}
/// 時間のかかる計算と通信は、裏の係に頼む。返事は reply で届く
fn outside<'js>(c: &Ctx<'js>, n: &Object<'js>, net: Rc<Net>, files: &Files) -> rquickjs::Result<()> {
    let w = net.clone(); f!(c, n, "pbkdf2", move |id: u32, pw: Bytes, salt: Bytes, turns: u32, len: usize| { let (pw, salt) = (raw(&pw), raw(&salt)); w.work(id, move || crate::crypt::pbkdf2(&pw, &salt, turns, len)) });
    let w = net.clone(); f!(c, n, "fetch", move |id: u32, url: String, method: String, headers: Vec<Vec<String>>, body: String| {
        let headers = headers.into_iter().filter_map(|h| <[String; 2]>::try_from(h).ok()).map(|[k, v]| (k, v)).collect();
        w.fetch(id, net::Ask { url, method, headers, body: body.into_bytes() })
    });
    let w = net.clone(); f!(c, n, "stop", move |id: u32| w.stop(id));
    let w = net.clone(); f!(c, n, "picture", move |url: String| w.picture(url));
    let (w, d) = (net.clone(), files.clone()); f!(c, n, "pick", move |id: u32, json: bool| { let d = d.clone(); w.later(move || Reply::Picked(id, d.pick(json))) });
    let (w, d) = (net.clone(), files.clone()); f!(c, n, "save", move |name: String, body: String| { let d = d.clone(); w.later(move || Reply::Saved(d.save(&name, body.as_bytes()))) });
    Ok(())
}
/// 端末に残す
fn keep<'js>(c: &Ctx<'js>, n: &Object<'js>, store: Rc<RefCell<Store>>) -> rquickjs::Result<()> {
    let s = store.clone(); f!(c, n, "get", move |k: String| s.borrow().get(&k).cloned());
    let s = store.clone(); f!(c, n, "set", move |k: String, v: String| s.borrow_mut().set(k, v));
    let s = store.clone(); f!(c, n, "del", move |k: String| s.borrow_mut().del(&k));
    let s = store.clone(); f!(c, n, "keys", move || s.borrow().keys());
    Ok(())
}
/// 窓の側に頼む
fn asks<'js>(c: &Ctx<'js>, n: &Object<'js>, js: &Js) -> rquickjs::Result<()> {
    let a = js.asks.clone(); f!(c, n, "open", move |u: String| a.borrow_mut().push(Ask::Open(u)));
    let a = js.asks.clone(); f!(c, n, "copy", move |t: String| a.borrow_mut().push(Ask::Copy(t)));
    let a = js.asks.clone(); f!(c, n, "notify", move |key: String, company: String, title: String, body: String| a.borrow_mut().push(Ask::Notify(Note { key, company, title, body })));
    let a = js.asks.clone(); f!(c, n, "reload", move || a.borrow_mut().push(Ask::Reload));
    let e = js.errors.clone();
    f!(c, n, "log", move |kind: String, msg: String| {
        if cfg!(debug_assertions) { eprintln!("[{kind}] {msg}"); }
        if kind == "error" { e.borrow_mut().push(msg); }
    });
    Ok(())
}
