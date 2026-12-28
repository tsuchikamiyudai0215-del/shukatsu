//! 動きの係。見た目が変わった要素に動きを付けて、時間に合わせて進める。
use super::Page;
use super::look::{Look, between, lerp, mix, mix_bg, mix_shadow};
use crate::css::{Motion, Style, Xf};
use crate::layout::{Fold, What};
use crate::tree::Map;
use std::rc::Rc;

/// keyframes の動き1つ
struct Play { m: Motion, t: f32, ended: bool }
/// 要素1つの動き。from は、前の見た目から今の見た目へ移る途中の、元の見た目と経った時間
pub(super) struct Anim { from: Option<(Look, f32)>, plays: Vec<Play>, pub now: Look }

impl Page {
    /// 見た目が変わった要素に、動きを付け始める
    pub(super) fn notice(&mut self) {
        let old = std::mem::take(&mut self.seen);
        let mut next: Map<(u32, u8), Rc<Style>> = Map::default();
        for c in &self.l.cells {
            if c.pseudo == 9 { continue; }
            next.insert((c.node, c.pseudo), c.style.clone());
            // 絵の中の線は箱を持たない。動かす指定のある線（つまみのチェック）だけ、ここで拾う
            if c.what == What::Svg && let Some(n) = self.tree.get(c.node) {
                for &k in &n.kids {
                    if self.tree.get(k).is_none_or(|k| k.classes.is_empty()) { continue; }
                    let bare = self.css.bare.clone();
                    if let Some(s) = self.css.style(&self.tree, k, 0, &bare) && !s.moves.is_empty() { next.insert((k, 0), s); }
                }
            }
        }
        for (key, st) in &next { self.begin(*key, st, old.get(key)); }
        self.anims.retain(|k, _| next.contains_key(k));
        self.seen = next;
        self.play(0.0);
    }
    pub(super) fn play(&mut self, dt: f32) -> bool {
        let mut busy = false;
        let (mut done, mut folds) = (Vec::new(), Vec::new());
        for (key, a) in &mut self.anims {
            let Some(st) = self.seen.get(key) else { continue };
            let to = Look::of(st);
            let mut now = to.clone();
            if let Some((from, t)) = &mut a.from {
                *t += dt;
                let left;
                (now, left) = blend(key.0, st, from, &to, (*t, dt), &mut self.ended);
                if let (Some(a), Some(b), Some(f)) = (from.fold, to.fold, now.fold) && a != b { folds.push((*key, f)); }
                if !left { a.from = None; } else { busy = true; }
            }
            for p in &mut a.plays {
                p.t += dt;
                let t = p.t - p.m.delay;
                let k = if p.m.dur > 0.0 { t / p.m.dur } else { 1.0 };
                let at = if t < 0.0 { p.m.before.then_some(0.0) } else if p.m.forever { Some(k.fract()) } else if k < 1.0 { Some(k) } else { p.m.after.then_some(1.0) };
                if k < 1.0 || p.m.forever { busy = true; } else if !p.ended { p.ended = true; self.ended.push((key.0, "animationend", p.m.name.clone())); }
                if let Some((o, x, z, g)) = at.and_then(|at| self.css.frame(st, &p.m, at)) {
                    if let Some(o) = o { now.opacity = o; }
                    if let Some(x) = x { now.xf = x; }
                    if let Some(z) = z { now.zoom = z; }
                    if let Some(g) = g { now.sheen = g; }
                }
            }
            if a.from.is_none() && a.plays.iter().all(|p| p.ended && !p.m.after) { done.push(*key); }
            a.now = now;
        }
        for k in done { self.anims.remove(&k); }
        let mut shifted = false;
        for ((id, p), f) in folds { if p == 0 && let Some(&i) = self.l.of.get(&id) { shifted |= self.l.squeeze(i, &f); } }
        if shifted { self.l.solve(&mut self.texts); self.need_resolve = true; }
        busy
    }
    /// いまの見た目。動いていなければ None（決まった見た目のまま）
    pub fn look(&self, id: u32, pseudo: u8) -> Option<&Look> { self.anims.get(&(id, pseudo)).map(|a| &a.now) }

    /// 1つの要素の見た目変化から、動きを付け始める
    pub(super) fn notice_one(&mut self, key: (u32, u8), st: &Rc<Style>) {
        let old = self.seen.insert(key, st.clone());
        self.begin(key, st, old.as_ref());
    }
    /// 前の見た目 old から st へ変わる動きを付ける
    fn begin(&mut self, key: (u32, u8), st: &Rc<Style>, old: Option<&Rc<Style>>) {
        if old.is_some_and(|o| Rc::ptr_eq(o, st)) { return; }
        let plays = |s: &Style| s.plays.iter().map(|m| m.name.clone()).collect::<Vec<_>>();
        let to = Look::of(st);
        let was = self.anims.remove(&key);
        // 前の見た目との差。動いている途中なら、いま見えている所から続ける
        let from = old.and_then(|o| {
            let now = was.as_ref().map_or_else(|| Look::of(o), |a| a.now.clone());
            (!st.moves.is_empty() && now != to).then_some((now, 0.0))
        });
        let list = if old.is_some_and(|o| plays(o) == plays(st)) { was.map_or(Vec::new(), |a| a.plays) } else { st.plays.iter().filter(|m| !m.name.is_empty()).map(|m| Play { m: m.clone(), t: 0.0, ended: false }).collect() };
        if from.is_some() || !list.is_empty() { self.anims.insert(key, Anim { now: from.as_ref().map_or(to, |f| f.0.clone()), from, plays: list }); }
    }
}
/// 前の見た目（from）から今の見た目（to）へ移る途中の見た目と、まだ途中かどうか。終わった動きの名前は ended に足す
fn blend(id: u32, st: &Style, from: &Look, to: &Look, (t, dt): (f32, f32), ended: &mut Vec<(u32, &'static str, String)>) -> (Look, bool) {
    let mut now = to.clone();
    let mut left = false;
    let mut k = |names: &[&str], differs: bool| -> f32 {
        let Some(m) = st.moves.iter().rev().find(|m| names.contains(&m.name.as_str()) || m.name == "all") else { return 1.0 };
        if !differs || m.dur <= 0.0 { return 1.0; }
        let p = (t - m.delay) / m.dur;
        if p < 1.0 { left = true; } else if p - dt / m.dur < 1.0 { ended.push((id, "transitionend", names[0].to_owned())); }
        m.ease.at(p)
    };
    now.opacity = lerp(from.opacity, to.opacity, k(&["opacity"], from.opacity != to.opacity));
    let p = k(&["transform"], from.xf != to.xf);
    if p != 1.0 {
        let (a, b) = (from.xf, to.xf);
        now.xf = Xf { x: between(a.x, b.x, p), y: between(a.y, b.y, p), sx: lerp(a.sx, b.sx, p), sy: lerp(a.sy, b.sy, p), rot: lerp(a.rot, b.rot, p) };
    }
    now.zoom = lerp(from.zoom, to.zoom, k(&["scale"], from.zoom != to.zoom));
    now.color = mix(from.color, to.color, k(&["color"], from.color != to.color));
    now.bg = mix_bg(&from.bg, &to.bg, k(&["background", "background-color"], from.bg != to.bg));
    now.edge = mix(from.edge, to.edge, k(&["border-color"], from.edge != to.edge));
    now.shadow = mix_shadow(&from.shadow, &to.shadow, k(&["box-shadow"], from.shadow != to.shadow));
    now.dash = lerp(from.dash, to.dash, k(&["stroke-dashoffset"], from.dash != to.dash));
    now.blur = lerp(from.blur, to.blur, k(&["filter"], from.blur != to.blur));
    // 消えるときは、最後のコマまで見えたままにする（出るときはすぐに見える）
    now.shown = to.shown || k(&["visibility"], from.shown != to.shown) < 1.0;
    if let (Some(a), Some(b)) = (from.width, to.width) { now.width = Some(between(a, b, k(&["width"], a != b))); }
    if let (Some(a), Some(b)) = (from.fold, to.fold) {
        let (p, m) = (k(&["padding"], a.pad != b.pad), k(&["margin"], a.margin != b.margin));
        now.fold = Some(Fold { most: between(a.most, b.most, k(&["max-width"], a.most != b.most)), pad: std::array::from_fn(|i| between(a.pad[i], b.pad[i], p)), margin: std::array::from_fn(|i| between(a.margin[i], b.margin[i], m)) });
    }
    (now, left)
}
