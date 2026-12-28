//! ふくらむ板（バー・区分・ボタン）。
//! MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen。全文は同じフォルダの LICENSE にある。
//! Liquid Glass UI の書き写し。数字は元のまま。変えると手ざわりが変わるので、勘で直さない。
use super::light::{Flash, Light};
use super::spring::{DROP_IN, DROP_OUT, HOVER_X, HOVER_Y, PRESS, Spring};
use super::{HAIR, HAIR_DEPTH, Pointer, lerp, smooth};
use crate::gfx::Glass;

/// 板のガラスの、部品ごとの違い。glow は、押した光を暗い紺の上の光として足す割合（0 なら、後ろの色をそのまま明るくする）。
/// crisp は、全体をぼかさずに透かして、縁を強く曲げるか。
/// band は、縁の内側でまわりの物を映す帯の深さ（高さの半分に対する割合）。帯はぼんやり映るので、深いと全体がすりガラスに、
/// 無いとただの板に見える
#[derive(Clone, Copy)]
pub struct Look { pub color: [f32; 3], pub tint: f32, pub blur: f32, pub line: f32, pub glow: f32, pub crisp: bool, pub band: f32 }
/// つまみの乗る溝（下のタブバー・上の区分・詳細のタブ）の色と濃さ。縁の線がほぼ無いので、地と同じ黒だと形が見えない
const TRACK: Look = Look { color: [22.0 / 255.0; 3], tint: 0.73, blur: 0.0, line: HAIR, glow: 0.99, crisp: false, band: 0.0 };
/// 溝を押しているあいだの色と濃さ。黒に近い紺に沈めて、青紫の光を引き立たせる（v2 の --press-tint・PRESS_TINT と同じ）
const PRESSED: ([f32; 3], f32) = ([1.0 / 255.0, 1.0 / 255.0, 4.0 / 255.0], 0.94);
/// 下のタブバー。ぼかさずに、後ろを一律に暗くして文字を読ませる（iPhone のバーと同じ。後ろの明るさは約27%残る）。
/// 地が灰色なので、光はほぼ紺だけから作る。灰色を混ぜると、青紫が白っぽくなる
pub fn tabbar() -> Plate { Plate::new(Look { crisp: true, ..TRACK }, true) }
/// 上の区分と同じ溝。詳細のタブに使う。ぼかさずに透かし、下をくぐる中身は暗くして文字を読ませる
pub fn tabs() -> Plate { Plate::new(TRACK, true) }
/// アカウントの丸いボタン。隣の区分の溝と同じ色と濃さで透かす。ふつうのボタンの灰色だと、並んだときにここだけ透けていない板に見える
pub fn acct() -> Plate { Plate::new(Look { glow: 0.0, ..TRACK }, false) }
/// 部品の種類ごとの板
pub fn plate_for(k: crate::tree::Kind) -> Plate {
    use crate::tree::Kind;
    match k {
        Kind::Bar => Plate::new(TRACK, true),
        Kind::Knob => Plate::new(Look { color: [0.95; 3], tint: 0.86, blur: 6.0, line: 0.0, glow: 0.0, crisp: false, band: 0.58 }, false),
        _ => Plate::new(Look { color: [58.0 / 255.0; 3], tint: 0.35, blur: 0.0, line: HAIR, glow: 0.0, crisp: false, band: 0.0 }, false),
    }
}

/// 離してから、沈めた色を保つ秒数と、そのあと元の灰色に戻すのにかける秒数。光が残っているうちに戻すと、溝が白っぽく見える
const KEEP: f32 = 0.9;
const RETURN: f32 = 0.7;

/// ふくらむ板（タブバー・区分の切り替え・丸いボタン）
pub struct Plate {
    look: Look,
    /// 押しているあいだ、暗い紺に沈めるか（つまみの乗る溝だけ）
    deep: bool,
    /// 離してからの秒数。押しているあいだはマイナス
    since: f32,
    press: Spring,
    grow_x: Spring,
    grow_y: Spring,
    scale: Spring,
    flash: Flash,
    light: Light,
    held: bool,
    /// ふくらませない板（上の帯・記録のカード）。ふくらむと隣や下の見出しに重なり、当たる範囲より大きく見えて引っかかる
    pub still: bool,
    /// つまみの乗る溝。中身と同じ割合でだけふくらませ、つまみとの隙間をどの向きも同じに保つ
    pub even: bool,
    /// 右端のしずく（進むボタン）。1 で離れ、0 で本体に溶け込んでいる
    drop: Option<Spring>,
    /// 左, 上, 幅, 高さ（CSS の px）
    pub rect: [f32; 4],
}
impl Plate {
    pub fn new(look: Look, deep: bool) -> Self {
        Self { look, deep, since: 99.0, press: Spring::default(), grow_x: Spring::default(), grow_y: Spring::default(), scale: Spring::at(1.0),
            flash: Flash::default(), light: Light::default(), held: false, still: false, even: false, drop: None, rect: [0.0, 0.0, 10.0, 10.0] }
    }
    fn from_mid(&self, x: f32, y: f32) -> (f32, f32) { (x - self.rect[0] - self.rect[2] * 0.5, y - self.rect[1] - self.rect[3] * 0.5) }
    /// 押した所から板を光らせる。light は白い光も灯すか。つまみの上を押したときは、つまみの方が灯る
    pub fn down(&mut self, x: f32, y: f32, light: bool) {
        let (x, y) = self.from_mid(x, y);
        self.held = true;
        self.flash.hit(x, y, (self.rect[2], self.rect[3]));
        self.flash.held = true;
        if light { (self.light.x, self.light.y, self.light.held) = (x, y, true); }
        self.since = -1.0;
    }
    pub fn up(&mut self) {
        if self.held { self.since = 0.0; }
        self.held = false;
        self.flash.held = false;
        self.light.held = false;
    }
    pub fn step(&mut self, hover: bool, dt: f32) -> bool {
        let most = 1.0 + 12.0 / self.rect[2].max(1.0);
        let h = if hover && !self.still { 1.0 } else { 0.0 };
        let to = if self.still { 1.0 } else if self.held { most.min(1.08) } else if hover { most.min(1.04) } else { 1.0 };
        let mut busy = self.press.step(if self.held { 1.0 } else { 0.0 }, PRESS, dt);
        busy |= self.grow_x.step(h, HOVER_X, dt);
        busy |= self.grow_y.step(h, HOVER_Y, dt);
        busy |= self.scale.step(to, PRESS, dt);
        busy |= self.flash.step(dt);
        busy |= self.light.step(dt);
        if self.deep && (0.0..KEEP + RETURN).contains(&self.since) { self.since += dt; busy = true; }
        busy
    }
    /// いまの板の色と濃さ。離したら、しばらく保ってから、ゆっくり元に戻す
    fn tint(&self) -> [f32; 4] {
        let t = ((self.since - KEEP) / RETURN).clamp(0.0, 1.0);
        let back = if t < 0.5 { 2.0 * t * t } else { 1.0 - (2.0 - 2.0 * t).powi(2) * 0.5 };
        let k = if self.deep { 1.0 - back } else { 0.0 };
        let ([r, g, b], (to, deep)) = (self.look.color, PRESSED);
        [lerp(r, to[0], k), lerp(g, to[1], k), lerp(b, to[2], k), lerp(self.look.tint, deep, k)]
    }
    /// 上に乗っている文字やつまみも、板と一緒にこの割合でふくらむ
    pub fn zoom(&self) -> f32 { self.scale.x.max(0.5) }
    /// 全体を透かして見せるバーか。選んでいる項目は、平らな板ではなく曇ったガラスにする
    pub fn clear(&self) -> bool { self.look.crisp }
    /// しずくを離すか、溶け込ませるか
    pub fn droplet(&mut self, apart: bool, dt: f32) -> bool {
        let d = self.drop.get_or_insert(Spring::at(if apart { 1.0 } else { 0.0 }));
        d.step(if apart { 1.0 } else { 0.0 }, if apart { DROP_OUT } else { DROP_IN }, dt)
    }
    /// 光っているか、ふくらんでいるあいだ true
    pub fn stirred(&self) -> bool { self.flash.lit() || self.light.glow.x > 0.004 || (self.zoom() - 1.0).abs() > 5e-4 }
    /// 1枚板のガラスに、この板の押した光を移す（1単位が 1px のとき）
    pub fn light(&self, g: &mut Glass) {
        let l = self.light.value(self.rect[3]);
        g.glow = self.flash.value();
        g.press = l;
    }
    pub fn glass(&self, s: f32, ptr: Pointer) -> Glass {
        let [x, y, w, h] = self.rect;
        let (k, grow) = if self.even { (self.zoom(), 0.0) } else { (lerp(1.0, (1.0 + 12.0 / w).min(1.08), self.press.x.clamp(-0.12, 1.15)), h * 0.08) };
        let (hx, hy) = (w * 0.5 * k + grow * self.grow_x.x, h * 0.5 * k + grow * self.grow_y.x);
        let pc = self.press.x.clamp(0.0, 1.0);
        let unit = h / 120.0 * self.zoom();
        let u = |px: f32| px / unit;
        let tint = self.tint();
        let hair = self.look.line > 0.0;
        let clear = if hair { 0.0 } else { ((1.0 - tint[3]) / 0.4).clamp(0.0, 1.0) };
        let reach = (h * 0.55).clamp(24.0, 96.0);
        let (cx, cy) = ((x + w * 0.5) * s, (y + h * 0.5) * s);
        let g = self.flash.value();
        let l = self.light.value(hx.max(hy));
        // 本体の右端が引っ込み、そこにしずくが残る。離れるまでは、間に橋がかかる
        let t = self.drop.map_or(0.0, |d| d.x.clamp(0.0, 1.06));
        let pull = h * 1.25 * t * k;
        let bridge = h * 0.34 * smooth(0.0, 0.15, t) * (1.0 - smooth(0.8, 1.0, t));
        let at = (w * 0.5 - h * 0.5) * k + grow * lerp(self.grow_x.x - self.grow_y.x, self.grow_x.x * 0.5, smooth(0.0, 0.15, t));
        let (hx, cx) = (hx - pull * 0.5, cx - pull * 0.5 * s);
        let fade = if t > 0.001 { [1.0, u(at + pull * 0.5), u(hy), u(bridge)] } else { [1.0, 0.0, 0.0, 0.0] };
        let mut out = Glass {
            at: [cx, cy, unit * s, u(1.0)],
            size: [u(hx), u(hy), u(hx.min(hy) - 0.5), 0.0],
            bend: [lerp(72.0, 60.0, pc), 0.0, 0.26, 1.6],
            blur: [0.35, 2.2, u(self.look.blur), 1.0],
            tint,
            surface: [5.0 / 255.0, 5.0 / 255.0, 5.0 / 255.0, 1.0],
            depth: [lerp(120.0 * 0.42, 62.0, pc), 0.35, 1.0, 1.0],
            rim: [if hair { 0.0 } else { 0.95 }, 1.0, 0.04, 0.1],
            top: [0.3, 0.02, 0.08, 0.0],
            shadow: [0.12 * lerp(0.55, 1.0, pc), 34.0 * lerp(0.6, 1.0, pc), 22.0 * lerp(0.5, 1.0, pc), if hair { 1.0 } else { 0.0 }],
            line: [u(HAIR_DEPTH), self.look.line, 0.0, 0.0],
            aim: ptr.aim(cx, cy, tint[3]),
            mirror: [clear, clear, (self.look.band * u(hx.min(hy).min(reach))).max(1.0), u(reach)],
            extra: [u(reach), 0.0, 0.0, self.look.glow],
            glow: [u(g[0]), u(g[1]), u(g[2]), g[3]],
            press: [u(l[0]), u(l[1]), u(l[2]), l[3]],
            fade,
            ..Default::default()
        };
        if self.look.crisp {
            (out.bend[0], out.bend[2]) = (84.0, 0.3);
            (out.blur[1], out.blur[3]) = (1.2, 0.0);
            out.surface[3] = 0.85;
            out.depth = [64.0, 0.35, 0.35, 1.1];
            out.rim[3] = 0.04;
            out.top[2] = 0.0;
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::{chosen, tinted};
    #[test]
    fn 溝は真ん中と縁の明るさをそろえ下のバーはぼかさない() {
        for mut p in [tabbar(), tabs(), plate_for(crate::tree::Kind::Bar)] {
            p.rect = [0.0, 0.0, 320.0, 47.0];
            let g = p.glass(1.0, Pointer { x: 0.0, y: 0.0, mix: 0.0 });
            assert!(g.mirror[0] == 0.0 && g.mirror[1] == 0.0 && g.rim[0] == 0.0, "縁だけが明るいと、真ん中に影が落ちて見える");
            assert!(g.shadow[3] == 1.0 && g.line[0] * g.at[2] <= 0.31, "縁の線は細い光");
            assert!(g.tint[3] > 0.6 && g.tint[0] > 0.08, "線がほぼ無いので、板の灰色で形を見せる");
        }
        assert_eq!(chosen([0.0, 0.0, 88.0, 37.0], 1.0).blur[2], 0.0);
    }
    #[test]
    fn 溝は押すと暗い紺に沈み離してしばらくしてから灰色に戻る() {
        let tint = |p: &Plate| p.glass(1.0, Pointer { x: 0.0, y: 0.0, mix: 0.0 }).tint;
        for mut p in [tabbar(), tabs(), plate_for(crate::tree::Kind::Bar)] {
            p.rect = [0.0, 0.0, 320.0, 47.0];
            let rest = tint(&p);
            let run = |p: &mut Plate, t: f32| for _ in 0..(t * 120.0).round() as u32 { p.step(false, 1.0 / 120.0); };
            p.down(100.0, 20.0, true);
            run(&mut p, 0.1);
            assert!(tint(&p)[0] < 0.01 && tint(&p)[3] == PRESSED.1);
            p.up();
            run(&mut p, KEEP - 0.05);
            assert!(tint(&p)[0] < 0.01, "光が残っているうちは戻さない");
            // 戻すときは、1コマで色を変えない
            let mut last = tint(&p);
            for _ in 0..((RETURN + 0.1) * 120.0) as u32 {
                p.step(false, 1.0 / 120.0);
                let now = tint(&p);
                assert!(now[0] >= last[0] && now[0] - last[0] < 0.003);
                last = now;
            }
            assert_eq!(tint(&p), rest);
        }
        // 溝でない板は、押しても色を変えない
        let mut b = plate_for(crate::tree::Kind::Button);
        let rest = tint(&b);
        b.down(5.0, 5.0, true);
        assert_eq!(tint(&b), rest);
    }
    #[test]
    fn アカウントのボタンは隣の溝と同じ濃さ() {
        let of = |mut p: Plate| { p.rect = [0.0, 0.0, 47.0, 47.0]; p.glass(1.0, Pointer { x: 0.0, y: 0.0, mix: 0.0 }).tint };
        assert_eq!(of(acct()), of(plate_for(crate::tree::Kind::Bar)));
    }
    #[test]
    fn 色つきのボタンだけ横の縁も光る() {
        let mut p = plate_for(crate::tree::Kind::Button);
        p.rect = [0.0, 0.0, 320.0, 47.0];
        let mut g = p.glass(1.0, Pointer { x: 0.0, y: 0.0, mix: 0.0 });
        assert!(g.rim[0] == 0.0 && g.shadow[3] == 1.0, "ふつうのボタンは上下の線だけ");
        tinted(&mut g, [0.0, 0.5, 1.0]);
        assert!(g.rim[0] > 0.5 && g.shadow[3] == 0.0);
    }
    #[test]
    fn 乗せてもつまみとの隙間はどの向きも同じ() {
        let mut p = plate_for(crate::tree::Kind::Bar);
        (p.even, p.rect) = (true, [0.0, 0.0, 320.0, 47.0]);
        for _ in 0..240 {
            p.step(true, 1.0 / 120.0);
            let g = p.glass(1.0, Pointer { x: 0.0, y: 0.0, mix: 0.0 });
            // つまみは溝の内側 5px から始まり、溝と同じ割合でふくらむ
            let (left, top) = (g.size[0] * g.at[2] - 155.0 * p.zoom(), g.size[1] * g.at[2] - 18.5 * p.zoom());
            assert!((left - top).abs() < 0.05 && left > 4.5, "{left} {top}");
        }
        assert!(p.zoom() > 1.02);
    }
}
