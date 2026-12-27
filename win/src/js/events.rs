//! マウス・キー・返事・時間を、画面のコードへ知らせる係。
use super::port::{Bytes, give};
use super::{Js, Mouse};
use crate::files::Saved;
use crate::net::Reply;
use rquickjs::prelude::Opt;
use rquickjs::{Ctx, Object};

impl Js {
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
