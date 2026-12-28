//! すべるつまみ（タブ・チップ）の動き。見え方は lens/look.rs
//! MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen。全文は同じフォルダの LICENSE にある。
//! Liquid Glass UI の書き写し。数字は元のまま。変えると手ざわりが変わるので、勘で直さない。
use super::light::Light;
use super::spring::{DRAG, PRESS, SLIDE, Spring};
mod look;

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
/// 動き始めに、透けた楕円からガラスへ移すのにかける秒数。1コマで入れ替えると、板の色が急に変わって見える
const RISE: f32 = 0.14;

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
    /// 動き始めてからの秒数と、動き始めたときのつまみの濃さ（楕円へ移している途中で選び直すと、途中の濃さから続ける）
    rise: f32,
    seen: f32,
    /// すべり始めた項目。離れるまでは、その文字もくっきり重ねておく
    from: usize,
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
        Self { opts: Vec::new(), sel: 0, row: [0.0; 2], frame: None, track, color: [64.0 / 255.0; 3], veil: false, melt: None, rise: RISE, seen: 1.0, from: 0, active: false, pressed: false, moved: false, drag: None, down_x: 0.0, apart: false, leaving: false,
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
        if !self.active || self.melt.is_some() {
            // 透けていない板はつまみと同じ色なので、初めから濃く出す。だんだん濃くすると、選ばれていない色に戻った下の文字が透けて、
            // 白い文字が1コマで灰色に見える
            let seen = if self.active { self.solid() } else if self.veil { 0.0 } else { 1.0 };
            (self.seen, self.rise, self.from) = (seen, if seen < 1.0 { 0.0 } else { RISE }, self.sel);
        }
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
        // 押した所から育つので、下に敷く板は無い
        self.rise = RISE;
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
        self.rise = (self.rise + dt).min(RISE);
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
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::Pointer;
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
        run(&mut l, 0.6);
        let before = l.solid();
        l.select(1);
        assert!(l.moving() && !l.melting() && before < 0.9 && (l.solid() - before).abs() < 0.01, "途中の濃さから続ける");
        run(&mut l, 0.2);
        assert!(l.solid() == 1.0);
    }
    #[test]
    fn 動き始めも平らな板から1コマで入れ替えない() {
        let mut l = lens();
        l.veil = true;
        l.select(1);
        // 1コマ目は、元の所に平らな板と、くっきりした元の文字が残っている
        l.step(1.0 / 120.0);
        let (x, _, a) = l.flat().unwrap();
        assert!((x - 50.0).abs() < 2.0 && a == 1.0 && l.solid() < 0.1);
        assert!(l.passing(0) > 0.8 && l.passing(1) == 0.0);
        let mut last = (l.solid(), l.passing(0));
        for _ in 0..30 {
            l.step(1.0 / 120.0);
            let now = (l.solid(), l.passing(0));
            assert!(now.0 >= last.0 && now.0 - last.0 < 0.15 && last.1 - now.1 < 0.35, "{last:?} → {now:?}");
            // 敷いた板は、つまみの真下を付いていく
            assert!(!l.rising() || l.flat().is_some_and(|f| f.0 == l.x.x));
            last = now;
        }
        assert!(l.flat().is_none() && l.solid() == 1.0 && l.passing(0) == 0.0);
    }
    #[test]
    fn 透けていない板のつまみは初めから濃く出す() {
        let mut l = lens();
        l.select(1);
        l.step(1.0 / 120.0);
        assert!(!l.rising() && l.flat().is_none() && l.solid() == 1.0);
        // 文字は、ぼけているあいだだけくっきり重ね、透明になるにつれて引く
        let mut last = l.passing(0);
        assert!(last > 0.8);
        for _ in 0..20 {
            l.step(1.0 / 120.0);
            assert!(last - l.passing(0) < 0.2);
            last = l.passing(0);
        }
        assert!(last < 0.3);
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
