//! 送る係（ホイール・リール・画面のコードからの移動）。
use super::Page;
use crate::css::Flow;
use crate::tree::{F_DLGWRAP, F_GMENU, F_SHEET, F_SIDE};

/// 送った量。now は今、to は向かう先、spare は輪で1項目分に足りずにためている量
#[derive(Default, Clone, Copy)]
pub(super) struct Roll { pub now: [f32; 2], pub to: [f32; 2], spare: f32 }

impl Page {
    pub(super) fn most(&self, i: usize) -> [f32; 2] {
        let c = &self.l.cells[i];
        if i == 0 { return [0.0, (c.r[3] - self.size.1).max(0.0)]; }
        let f = |a: usize| if matches!(c.style.over[a], Flow::Scroll | Flow::Hide) && c.full[a] > 0.6 { c.full[a] } else { 0.0 };
        [f(0), f(1)]
    }
    /// 送れる箱の、まだ隠れている量（左・上・右・下）
    pub fn hidden(&self, i: usize) -> [f32; 4] {
        let (m, r) = (self.most(i), self.rolls.get(&self.l.cells[i].node).map_or([0.0; 2], |r| r.now));
        [r[0], r[1], m[0] - r[0], m[1] - r[1]]
    }
    pub(super) fn limit(&mut self) {
        let ids: Vec<u32> = self.rolls.keys().copied().collect();
        for id in ids {
            let most = self.cell(id).map_or([0.0; 2], |i| self.most(i));
            let r = self.rolls.get_mut(&id).unwrap();
            for a in 0..2 {
                r.to[a] = r.to[a].clamp(0.0, most[a]);
                if r.now[a] > most[a] { r.now[a] = most[a]; }
            }
        }
    }
    pub(super) fn roll_to(&mut self, i: usize, to: [Option<f32>; 2], smooth: bool) {
        let (id, most) = (self.l.cells[i].node, self.most(i));
        let r = self.rolls.entry(id).or_default();
        let was = r.now;
        for a in 0..2 { if let Some(v) = to[a] { r.to[a] = v.clamp(0.0, most[a]); if !smooth { r.now[a] = r.to[a]; } } }
        if r.now != was { self.rolled.push(if i == 0 { 0 } else { id }); self.need_resolve = true; }
    }
    pub fn roll(&self, id: u32) -> [f32; 2] { self.rolls.get(&id).map_or([0.0; 2], |r| r.now) }
    /// ホイール。乗っている所から外へ向かって、まだ送れる箱を探す
    pub fn wheel(&mut self, id: u32, d: [f32; 2], smooth: bool) {
        self.ready();
        for n in self.tree.chain(id) {
            if self.wheel_box(n, d, smooth) { return; }
            // 詳細や追加などの板の上では、板の中だけを送る。端まで来ても、送る所の無い見出しの上でも、後ろの一覧は動かさない
            let Some(x) = self.tree.get(n) else { continue };
            let panel = (x.has_flag(F_SIDE) && x.attr("data-id").is_some_and(|v| !v.is_empty())) || x.has_flag(F_SHEET | F_GMENU | F_DLGWRAP);
            if !panel { continue; }
            let inner = self.l.cells.iter().map(|c| c.node).find(|&k| k != n && self.cell(k).is_some_and(|i| self.l.cells[i].style.over[1] == Flow::Scroll && !self.l.cells[i].style.snap && self.most(i)[1] > 0.0) && self.tree.within(k, n));
            if let Some(k) = inner { self.wheel_box(k, d, smooth); }
            return;
        }
    }
    /// 輪の1項目の高さ。項目は、輪のすぐ下ではなく、全部を包む箱の中に並んでいる
    fn item(&self, i: usize) -> f32 {
        let mut i = i;
        loop {
            let mut kids = self.l.cells[i].kids.iter().filter(|&&k| self.l.cells[k].pseudo == 0);
            match (kids.next(), kids.next()) {
                (Some(&k), None) => i = k,
                (Some(&k), Some(_)) => return self.l.cells[k].r[3].max(1.0),
                _ => return self.l.cells[i].r[3].max(1.0),
            }
        }
    }
    /// 1つの箱を送る。動かせたら true
    fn wheel_box(&mut self, n: u32, d: [f32; 2], smooth: bool) -> bool {
        let Some(i) = self.cell(n) else { return false };
        let st = self.l.cells[i].style.clone();
        let locked = i == 0 && (st.over[1] == Flow::Hide || self.l.cells.get(1).is_some_and(|b| b.style.over[1] == Flow::Hide));
        if locked || (i > 0 && !st.over.contains(&Flow::Scroll)) { return false; }
        let most = self.most(i);
        let at = self.rolls.get(&n).copied().unwrap_or_default().to;
        let mut to = [None; 2];
        for a in 0..2 {
            // 横にしか送れない箱の上では、縦のホイールで横に動かさない（一覧の上下を止めないため）
            if d[a] == 0.0 || most[a] == 0.0 { continue; }
            let v = (at[a] + d[a]).clamp(0.0, most[a]);
            if (v - at[a]).abs() > 0.01 { to[a] = Some(v); }
        }
        if st.snap && to[1].is_some() {
            // 輪は項目の上で止まる。タッチパッドは細かい量を何度も送ってくるので、1項目分たまるまで動かさない
            let step = self.item(i);
            let r = self.rolls.entry(n).or_default();
            r.spare = if r.spare * d[1] < 0.0 { d[1] } else { r.spare + d[1] };
            let k = (r.spare / step).trunc();
            if k == 0.0 { return true; }
            r.spare = 0.0;
            to[1] = Some(((at[1] / step).round() + k) * step);
        }
        if to == [None; 2] { return false; }
        self.roll_to(i, to, !smooth);
        true
    }

    /// 送っている途中の箱を、1コマ分進める。動いたら true
    pub(super) fn step_rolls(&mut self, dt: f32) -> bool {
        let k = 1.0 - (-dt * 18.0).exp();
        let root = self.tree.root;
        let mut any_rolled = false;
        for (&id, r) in &mut self.rolls {
            let mut moved = false;
            for a in 0..2 {
                let gap = r.to[a] - r.now[a];
                if gap == 0.0 { continue; }
                r.now[a] = if gap.abs() < 0.3 { r.to[a] } else { r.now[a] + gap * k };
                moved = true;
            }
            if moved { any_rolled = true; self.rolled.push(if id == root { 0 } else { id }); }
        }
        any_rolled
    }
}
