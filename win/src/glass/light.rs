//! 押した所の光。
//! MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen。全文は同じフォルダの LICENSE にある。
//! Liquid Glass UI の書き写し。数字は元のまま。変えると手ざわりが変わるので、勘で直さない。
use super::spring::Spring;
use super::{lerp, smooth};

/// 押した所から広がって消える光（元の GLOW）。色は足さず、そこにある色を明るくする
#[derive(Default)]
pub(super) struct Flash { glow: Spring, spread: Spring, x: f32, y: f32, hold: f32, level: f32, small: f32, height: f32, pub held: bool }
impl Flash {
    pub fn hit(&mut self, x: f32, y: f32, (w, h): (f32, f32)) {
        // まだ明るい光は、いまの広がりから続ける
        if self.glow.x < 0.08 { self.spread = Spring::default(); }
        (self.x, self.y, self.height) = (x, y, h);
        self.small = 1.0 - smooth(2.0, 2.4, w / h.max(1.0));
        self.level = (self.glow.x.max(0.0) + 1.0).min(3.0);
        self.hold = 0.2;
    }
    pub fn step(&mut self, dt: f32) -> bool {
        let lit = self.held || self.hold > 0.0;
        let holding = self.hold > 0.0;
        self.hold = (self.hold - dt).max(0.0);
        let (rise, fade, wide) = (lerp(60.0, 24.0, self.small), 5.5, 5.0);
        let a = self.glow.step(if lit { self.level } else { 0.0 }, (if lit { rise } else { fade }, 1.0), dt);
        let b = self.spread.step(if lit || self.glow.x > 0.004 { 1.0 } else { 0.0 }, (wide, 1.0), dt);
        holding || a || (b && self.glow.x > 0.004)
    }
    pub fn lit(&self) -> bool { self.glow.x > 0.004 }
    /// x, y, 半径（px）, 強さ
    pub fn value(&self) -> [f32; 4] {
        if !self.lit() { return [0.0, 0.0, 1.0, 0.0]; }
        let r = lerp(1.65, 0.7, self.small) + lerp(3.0, 0.7, self.small) * self.spread.x.clamp(0.0, 1.0);
        [self.x, self.y, self.height * r, self.glow.x * 3.55]
    }
}
/// 押しているあいだ、その場所に灯る白い光（元の LIGHT）
#[derive(Default)]
pub(super) struct Light { pub glow: Spring, pub x: f32, pub y: f32, pub held: bool }
impl Light {
    pub fn step(&mut self, dt: f32) -> bool {
        let to = if self.held { 1.0 } else { 0.0 };
        let turn = std::f32::consts::TAU;
        self.glow.step(to, if self.held { (turn / 0.24, 0.8) } else { (turn / 0.42, 1.0) }, dt)
    }
    pub fn value(&self, side: f32) -> [f32; 4] {
        [self.x, self.y, (1.8 * side).clamp(36.0, 180.0), self.glow.x.clamp(0.0, 1.0) * 0.16]
    }
}
