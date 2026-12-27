//! すべるつまみ（タブ・チップ）。
//! MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen。全文は同じフォルダの LICENSE にある。
//! Liquid Glass UI の書き写し。数字は元のまま。変えると手ざわりが変わるので、勘で直さない。
use super::light::Light;
use super::spring::{DRAG, PRESS, SLIDE, Spring};
use super::{Pointer, lerp, smooth};
use crate::gfx::Glass;

/// 選んでいない項目を、これより長く押したら（秒）、つまみを待たずに押した所へガラスを出す。
/// ふつうのクリックは 0.1 秒前後なので、短くすると、押し方しだいで滑ったり飛んだりして見える
const HOLD: f32 = 0.35;
/// 引いたと見なす動き（px）。選んでいない項目では、クリック中の手ぶれでガラスが出ないように大きめにする
const PULL: f32 = 4.0;
const PULL_OTHER: f32 = 10.0;
/// 行き先までの残りがこの割合（項目の幅に対する）を切ったら、平らな板の色に戻し始める。着いてから戻すと、止まったあとに色が変わって見える
const ARRIVE: f32 = 0.25;
/// 透けた楕円へ移す前に待つ秒数と、移すのにかける秒数。押した光が引く前に透かすと、楕円の中が青く変わって見える
const MELT_WAIT: f32 = 0.35;
const MELT: f32 = 0.6;

/// 選んだ項目の上にある平らな板が、動くあいだだけ透明なガラスになってすべる（元の GlassTabs）。
/// 位置は、項目を並べた箱の左上からの px
pub struct Lens {
    /// 項目の真ん中 x と幅
    pub opts: Vec<[f32; 2]>,
    pub sel: usize,
    /// 項目の真ん中 y と高さ
    pub row: [f32; 2],
    /// 箱の大きさと、ふくらんでも箱の内側に残すすき間（箱に縁が無ければ None）
    pub frame: Option<([f32; 2], f32)>,
    pub track: [f32; 3],
    /// 止まっているときの板の色。透けた楕円のときは、溝に重ねて見える色を入れる
    pub color: [f32; 3],
    /// 止まっているときの板が透けているか。そのときは、着いたつまみを薄くしながら下の楕円へ移す
    pub veil: bool,
    melt: Option<f32>,
    active: bool,
    pressed: bool,
    moved: bool,
    drag: Option<f32>,
    down_x: f32,
    /// 選んでいない項目を長押しして、そこに芽を出したガラス
    apart: bool,
    leaving: bool,
    hold: Option<f32>,
    fade: f32,
    x: Spring,
    w: Spring,
    press: Spring,
    bud: Spring,
    light: Light,
}
impl Lens {
    pub fn new(track: [f32; 3]) -> Self {
        Self { opts: Vec::new(), sel: 0, row: [0.0; 2], frame: None, track, color: [64.0 / 255.0; 3], veil: false, melt: None, active: false, pressed: false, moved: false, drag: None, down_x: 0.0, apart: false, leaving: false,
            hold: None, fade: 1.0, x: Spring::default(), w: Spring::default(), press: Spring::default(), bud: Spring::at(1.0), light: Light::default() }
    }
    fn target(&self) -> [f32; 2] { self.opts.get(self.sel).copied().unwrap_or_default() }
    fn nearest(&self, x: f32) -> usize {
        (0..self.opts.len()).min_by(|&a, &b| (self.opts[a][0] - x).abs().total_cmp(&(self.opts[b][0] - x).abs())).unwrap_or(0)
    }
    fn dragged(&self, x: f32) -> [f32; 2] {
        let (first, last) = (self.opts.first().map_or(0.0, |o| o[0]), self.opts.last().map_or(0.0, |o| o[0]));
        [x.clamp(first, last), self.opts.get(self.nearest(x)).map_or(0.0, |o| o[1])]
    }
    fn place(&mut self, [x, w]: [f32; 2]) { self.x = Spring::at(x); self.w = Spring::at(w); }
    fn start(&mut self) {
        self.melt = None;
        if self.active { return; }
        self.place(self.target());
        self.active = true;
    }
    fn stop(&mut self) {
        self.active = false;
        self.melt = None;
        self.apart = false;
        self.leaving = false;
        self.press = Spring::default();
        self.bud = Spring::at(1.0);
        self.fade = 1.0;
        self.place(self.target());
    }
    /// 選び直す。すべっていく（並びが変わっただけなら、下の settle で合わせる）
    pub fn select(&mut self, i: usize) {
        if i == self.sel { return; }
        if self.apart { self.apart = false; self.leaving = false; } else { self.start(); }
        self.sel = i;
    }
    pub fn settle(&mut self) { if !self.active { self.place(self.target()); } }

    /// 項目 i を x で押した
    pub fn down(&mut self, i: usize, x: f32, y: f32) {
        if self.leaving { self.stop(); }
        self.pressed = true;
        self.moved = false;
        self.down_x = x;
        if !self.active && i != self.sel { self.hold = Some(HOLD); } else {
            self.start();
            (self.light.x, self.light.y, self.light.held) = (x - self.x.x, y - self.row[0], true);
        }
    }
    pub fn drag_to(&mut self, x: f32) {
        let slop = if self.hold.is_some() { PULL_OTHER } else { PULL };
        if !self.pressed || (!self.moved && (x - self.down_x).abs() < slop) { return; }
        self.moved = true;
        self.drag = Some(x);
        if self.hold.take().is_some() { self.appear(); }
    }
    /// 離した。引いていたなら、いちばん近い項目を返す
    pub fn up(&mut self) -> Option<usize> {
        if !self.pressed { return None; }
        self.pressed = false;
        self.light.held = false;
        self.hold = None;
        let pick = (self.moved && self.drag.is_some()).then(|| self.nearest(self.drag.unwrap()));
        if pick == Some(self.sel) { self.apart = false; }
        self.drag = None;
        pick
    }
    /// 離したあと、何も選ばれなかった。芽を出したガラスは引っこむ
    pub fn cancel(&mut self) { if self.apart && !self.pressed { self.leaving = true; } }

    fn appear(&mut self) {
        if !self.pressed || self.active { return; }
        let x = self.drag.unwrap_or(self.down_x);
        self.place(self.dragged(x));
        self.bud = Spring::default();
        self.press = Spring::at(1.0);
        self.apart = true;
        self.active = true;
        self.drag = Some(x);
        // 押し続けているあいだは、出てきたつまみ自体も灯す
        (self.light.x, self.light.y, self.light.held) = (x - self.x.x, 0.0, true);
    }

    pub fn step(&mut self, dt: f32) -> bool {
        let mut waiting = false;
        if let Some(t) = self.hold {
            waiting = true;
            if t <= dt { self.hold = None; self.appear(); } else { self.hold = Some(t - dt); }
        }
        if !self.active { return waiting; }
        if let Some(t) = &mut self.melt {
            *t += dt;
            if *t >= MELT_WAIT + MELT { self.stop(); }
            return true;
        }
        let target = self.target();
        let (goal, spring) = match self.drag {
            Some(x) => (self.dragged(x), DRAG),
            None if self.apart => ([self.x.x, self.w.x], SLIDE),
            None => (target, SLIDE),
        };
        let mut busy = self.x.step(goal[0], spring, dt);
        busy |= self.w.step(goal[1], spring, dt);
        let travelling = self.drag.is_none() && (self.x.x - goal[0]).abs() > target[1] * ARRIVE;
        busy |= self.press.step(if self.pressed || travelling || self.apart { 1.0 } else { 0.0 }, PRESS, dt);
        busy |= self.bud.step(if self.leaving { 0.0 } else { 1.0 }, PRESS, dt);
        busy |= self.light.step(dt);
        let to = if self.apart && !self.leaving { 0.0 } else { 1.0 };
        self.fade += (to - self.fade).clamp(-dt / 0.14, dt / 0.14);
        busy |= self.fade != to;
        if self.leaving && self.bud.x < 0.02 { self.stop(); return false; }
        if !busy && !self.pressed && !self.apart {
            if self.veil { self.melt = Some(0.0); return true; }
            self.stop();
        }
        busy || waiting
    }

    /// 平らな板の、真ん中 x・幅・濃さ。ガラスが代わりに出ているあいだは描かない
    pub fn flat(&self) -> Option<(f32, f32, f32)> {
        let [x, w] = self.target();
        if !self.active || self.melt.is_some() { Some((x, w, 1.0)) } else { (self.apart && self.fade > 0.0).then_some((x, w, self.fade)) }
    }
    /// 上に重ねる、くっきりした文字の濃さ（1 なら平らな板と同じ）。つまみがすりガラスになるほど濃くする。
    /// 着く前に出すと、曲がって見える下の文字と二重になるので、項目の真ん中に近づいてから出す
    pub fn frost(&self) -> f32 {
        let [x, w] = self.target();
        (1.0 - self.press.x.clamp(0.0, 1.0)) * (1.0 - smooth(0.04, 0.25, (self.x.x - x).abs() / w.max(1.0)))
    }
    pub fn moving(&self) -> bool { self.active }
    /// 着いたつまみを楕円へ移している途中か
    pub fn melting(&self) -> bool { self.melt.is_some() }
    /// つまみの濃さ。楕円の真上で薄くしていくので、1コマで入れ替えたときの色の段差が出ない
    pub fn solid(&self) -> f32 { 1.0 - smooth(MELT_WAIT, MELT_WAIT + MELT, self.melt.unwrap_or(0.0)) }

    /// 箱の左上 ox, oy と、板のふくらみ（真ん中 pivot を中心に zoom 倍）から、つまみのガラスを組み立てる
    pub fn glass(&self, (ox, oy): (f32, f32), pivot: (f32, f32), zoom: f32, s: f32, ptr: Pointer) -> Option<Glass> {
        if !self.active { return None; }
        let size = self.bud.x.clamp(0.0, 1.15);
        if size < 0.02 { return None; }
        const OPTICS: f32 = 80.0 * 1.35 / 120.0;
        let p = self.press.x.clamp(-0.12, 1.15);
        let pc = self.press.x.clamp(0.0, 1.0);
        let [cy, tall] = self.row;
        let mut unit = tall / 80.0 * size;
        let mut hx = self.w.x * 0.5 * (1.0 + 0.12 * p) * size;
        let raw = tall * 0.5 * (1.0 + 0.35 * p) * size;
        let mut hy = raw;
        let mut cx = self.x.x;
        // 箱の縁より外へふくらませない。縮めた分だけ、光と曲がりも小さくする
        if let Some(([w, h], inset)) = self.frame {
            hy = hy.min(h * 0.5 - inset - (cy - h * 0.5).abs()).max(1.0);
            hx = hx.min(w * 0.5 - inset).max(hy);
            cx = cx.clamp(inset + hx, w - inset - hx);
            unit *= (hy / raw).min(1.0);
        }
        let squeeze = (hy / raw).min(1.0);
        unit *= zoom;
        let u = |px: f32| px * zoom / unit;
        let frost = 1.0 - pc;
        let clear = (pc / 0.4).clamp(0.0, 1.0) * pc;
        let reach = (tall * 0.55).clamp(24.0, 96.0);
        let mx = (pivot.0 + (ox + cx - pivot.0) * zoom) * s;
        let my = (pivot.1 + (oy + cy - pivot.1) * zoom) * s;
        let l = self.light.value(hx.max(hy));
        Some(Glass {
            at: [mx, my, unit * s, 1.0 / unit],
            size: [u(hx), u(hy), u(hx.min(hy) - 0.5), 0.0],
            bend: [lerp(6.0, 37.0, pc) * OPTICS * lerp(0.06, 1.0, pc) * squeeze, 0.12 * pc, 0.12 * pc, 1.6],
            blur: [lerp(0.35, 4.0, frost), lerp(2.2, 4.0, frost), 0.0, 1.0],
            tint: [self.color[0], self.color[1], self.color[2], frost],
            surface: [self.track[0], self.track[1], self.track[2], 1.0],
            depth: [lerp(80.0 * 0.42, 62.0 * OPTICS, pc), 0.35, 1.0, 1.0],
            rim: [0.55 * pc, 1.0, 0.02, 0.1 * pc],
            top: [0.3 * pc, 0.02 * pc, 0.08 * pc, 0.0],
            shadow: [0.12 * lerp(0.55, 1.0, pc) * pc, 34.0 * OPTICS * lerp(0.6, 1.0, pc), 22.0 * OPTICS * lerp(0.5, 1.0, pc), 0.0],
            line: [0.0; 4],
            aim: ptr.aim(mx, my, frost),
            mirror: [clear, 0.7 * clear, 0.58 * u(hx.min(hy).min(reach)), u(reach)],
            extra: [u(reach), 0.0, 0.0, 0.0],
            glow: [0.0, 0.0, 1.0, 0.0],
            press: [u(l[0]), u(l[1]), u(l[2]), l[3]],
            ..Default::default()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn lens() -> Lens {
        let mut l = Lens::new([0.0; 3]);
        l.opts = vec![[50.0, 88.0], [140.0, 88.0]];
        l.row = [25.0, 37.0];
        l.settle();
        l
    }
    fn run(l: &mut Lens, t: f32) { for _ in 0..(t * 120.0) as u32 { l.step(1.0 / 120.0); } }

    #[test]
    fn ふつうに押して離せばいつも元の所からすべる() {
        for held in [0.05, 0.13, 0.25] {
            let mut l = lens();
            l.down(1, 140.0, 25.0);
            l.drag_to(146.0);
            run(&mut l, held);
            assert!(l.up().is_none());
            l.select(1);
            run(&mut l, 0.02);
            assert!(l.x.x < 70.0, "{held} 秒押すと飛んだ：{}", l.x.x);
        }
    }
    #[test]
    fn 長く押すと押した所に出る() {
        let mut l = lens();
        l.down(1, 140.0, 25.0);
        run(&mut l, 0.5);
        assert!(l.apart && l.x.x == 140.0);
    }
    #[test]
    fn 選び直すとすべって着いて平らな板に戻る() {
        let mut l = lens();
        l.select(1);
        run(&mut l, 0.1);
        assert!(l.moving() && l.x.x > 50.0 && l.x.x < 140.0 && l.frost() < 1.0);
        run(&mut l, 4.0);
        assert!(!l.moving());
        assert_eq!(l.flat(), Some((140.0, 88.0, 1.0)));
    }
    #[test]
    fn 着いたあとは色が変わらない() {
        let mut l = lens();
        l.select(1);
        let at = |l: &Lens| l.glass((0.0, 0.0), (0.0, 0.0), 1.0, 1.0, Pointer { x: 0.0, y: 0.0, mix: 0.0 });
        while (l.x.x - 140.0).abs() > 2.0 { l.step(1.0 / 120.0); }
        run(&mut l, 0.12);
        while let Some(g) = at(&l) {
            assert!(g.tint[3] > 0.9 && g.glow[3] == 0.0, "止まったあとに色が動いた：{}", g.tint[3]);
            l.step(1.0 / 120.0);
        }
    }
    #[test]
    fn 透けた楕円へは1コマで入れ替えずに移す() {
        let mut l = lens();
        l.veil = true;
        l.select(1);
        let mut last = l.solid();
        for _ in 0..600 {
            l.step(1.0 / 120.0);
            if !l.moving() { break; }
            assert!(last - l.solid() < 0.05);
            assert!(!l.melting() || l.flat() == Some((140.0, 88.0, 1.0)));
            last = l.solid();
        }
        assert!(!l.moving() && last < 0.05);
        // 移している途中で選び直したら、つまみに戻ってすべる
        l.select(0);
        while !l.melting() { l.step(1.0 / 120.0); }
        run(&mut l, 0.5);
        l.select(1);
        assert!(l.moving() && !l.melting() && l.solid() == 1.0);
    }
    #[test]
    fn 引いて離すと近い方を返す() {
        let mut l = lens();
        l.down(0, 50.0, 25.0);
        l.drag_to(120.0);
        run(&mut l, 0.5);
        assert_eq!(l.up(), Some(1));
    }
    #[test]
    fn 長押しで出た芽は選ばれなければ引っこむ() {
        let mut l = lens();
        l.down(1, 140.0, 25.0);
        run(&mut l, 0.5);
        assert!(l.apart && l.light.glow.x > 0.9, "押しているあいだは、つまみ自体も灯る");
        l.up();
        l.cancel();
        run(&mut l, 3.0);
        assert!(!l.moving() && l.sel == 0);
    }
}
