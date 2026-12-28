//! つまみの見え方：板・文字・つまみの濃さと、シェーダーに渡すガラスの値。動きは lens.rs
//! MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen。全文は glass フォルダの LICENSE にある。
use super::super::{Pointer, lerp, smooth};
use super::{Lens, MELT, MELT_WAIT, RISE};
use crate::gfx::Glass;

impl Lens {
    /// 平らな板の、真ん中 x・幅・濃さ。ガラスが代わりに出ているあいだは描かない。
    /// 動き始めは、だんだん濃くなるつまみの真下に敷いて、一緒に動かす
    pub fn flat(&self) -> Option<(f32, f32, f32)> {
        let [x, w] = self.target();
        if self.rising() { return Some((self.x.x, self.w.x, 1.0)); }
        if !self.active || self.melt.is_some() { Some((x, w, 1.0)) } else { (self.apart && self.fade > 0.0).then_some((x, w, self.fade)) }
    }
    /// 上に重ねる、くっきりした文字の濃さ（1 なら平らな板と同じ）。つまみがすりガラスになるほど濃くする。
    /// 着く前に出すと、曲がって見える下の文字と二重になるので、項目の真ん中に近づいてから出す
    pub fn frost(&self) -> f32 { self.crisp(self.target()) }
    /// 行き先でない項目 i の文字を、つまみの中にくっきり重ねる濃さ。すりガラスのうちは文字がぼけるので、行き先の文字だけを出すと、
    /// 元の文字や途中で通る文字が消えて見える
    pub fn passing(&self, i: usize) -> f32 {
        if !self.active || self.apart || i == self.sel { return 0.0; }
        if !self.veil { return 1.0 - self.press.x.clamp(0.0, 1.0); }
        // 透けた楕円から移しているあいだは下の文字も透けるので、元の項目の真上だけにする
        self.opts.get(i).filter(|_| i == self.from).map_or(0.0, |&o| self.crisp(o))
    }
    fn crisp(&self, [x, w]: [f32; 2]) -> f32 {
        (1.0 - self.press.x.clamp(0.0, 1.0)) * (1.0 - smooth(0.04, 0.25, (self.x.x - x).abs() / w.max(1.0)))
    }
    pub fn moving(&self) -> bool { self.active }
    /// 着いたつまみを楕円へ移している途中か
    pub fn melting(&self) -> bool { self.melt.is_some() }
    /// 動き始めで、まだ下の平らな板から移している途中か
    pub fn rising(&self) -> bool { self.active && self.melt.is_none() && self.rise < RISE }
    /// つまみの濃さ。動き始めは濃くしていき、着いたら楕円の真上で薄くしていくので、1コマで入れ替えたときの色の段差が出ない
    pub fn solid(&self) -> f32 {
        let up = self.seen + (1.0 - self.seen) * smooth(0.0, RISE, self.rise);
        up * (1.0 - smooth(MELT_WAIT, MELT_WAIT + MELT, self.melt.unwrap_or(0.0)))
    }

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
