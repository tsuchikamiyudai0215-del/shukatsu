//! ばね。
//! MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen。全文は同じフォルダの LICENSE にある。
//! Liquid Glass UI の書き写し。数字は元のまま。変えると手ざわりが変わるので、勘で直さない。
#[derive(Clone, Copy, Default)]
pub struct Spring { pub x: f32, pub v: f32 }
impl Spring {
    pub fn at(x: f32) -> Self { Self { x, v: 0.0 } }
    /// 式で解くばね。コマの間隔が乱れても、同じ時刻には同じ所に来る。動いているあいだ true
    pub fn step(&mut self, to: f32, (omega, zeta): (f32, f32), dt: f32) -> bool {
        if self.x == to && self.v == 0.0 { return false; }
        let d = self.x - to;
        if zeta > 0.9995 {
            let b = self.v + omega * d;
            let e = (-omega * dt).exp();
            self.x = to + (d + b * dt) * e;
            self.v = (self.v - omega * b * dt) * e;
        } else {
            let wd = omega * (1.0 - zeta * zeta).sqrt();
            let b = (self.v + zeta * omega * d) / wd;
            let e = (-zeta * omega * dt).exp();
            let (sin, cos) = (wd * dt).sin_cos();
            let x = (d * cos + b * sin) * e;
            self.x = to + x;
            self.v = e * wd * (b * cos - d * sin) - zeta * omega * x;
        }
        let scale = to.abs().max(1.0);
        let done = (self.x - to).abs() < 5e-4 * scale && self.v.abs() < 0.005 * scale;
        if done { *self = Self::at(to); }
        !done
    }
}
pub(super) const PRESS: (f32, f32) = (16.0, 0.6);
/// しずくが離れるときと、戻って溶け込むとき
pub(super) const DROP_OUT: (f32, f32) = (5.0, 0.72);
pub(super) const DROP_IN: (f32, f32) = (13.0, 0.7);
pub(super) const HOVER_X: (f32, f32) = (17.0, 0.42);
pub(super) const HOVER_Y: (f32, f32) = (12.0, 0.34);
pub(super) const SLIDE: (f32, f32) = (14.0, 0.75);
pub(super) const DRAG: (f32, f32) = (40.0, 0.999);

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ばねはコマの刻みが違っても同じ所に来る() {
        let (mut a, mut b) = (Spring::at(0.0), Spring::at(0.0));
        for _ in 0..30 { a.step(1.0, SLIDE, 0.01); }
        for _ in 0..10 { b.step(1.0, SLIDE, 0.03); }
        assert!((a.x - b.x).abs() < 1e-3);
    }
}
