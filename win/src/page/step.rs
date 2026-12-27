//! 1コマ進める係。
use super::Page;
use crate::glass::Spring;
use crate::tree::{F_ACCT, F_ACTBTN, F_MERGING, F_TABBAR, F_TABSEG, Kind};

impl Page {
    /// 動いているものがあれば true
    pub fn step(&mut self, dt: f32, real: f32) -> bool {
        self.ready();
        let had_anims = !self.anims.is_empty();
        let mut busy = self.play(dt);
        let any_rolled = self.step_rolls(dt);
        busy |= any_rolled;
        let had_press = !self.press.is_empty();
        for p in &mut self.press { p.3 += dt; }
        self.press.retain(|p| p.3 < 0.72);
        busy |= !self.press.is_empty();
        if had_press { self.scene_dirty = true; }
        let to = if self.inside { 1.0 } else { 0.0 };
        self.mix += (to - self.mix) * (dt * 6.0).min(1.0);
        if (self.mix - to).abs() < 0.002 { self.mix = to; } else { busy = true; }
        self.blink += real;
        if self.editing() { self.scene_dirty = true; }
        if self.need_resolve || had_anims || !self.anims.is_empty() || any_rolled || self.geo.len() != self.l.cells.len() {
            self.resolve();
        }
        self.step_glass(dt) | busy
    }
    /// ガラスの板とつまみを、1コマ分進める（構築時に集めた該当セルだけを更新する）。まだ動いていれば true
    fn step_glass(&mut self, dt: f32) -> bool {
        let later = std::mem::take(&mut self.settle_later);
        let (mut busy, mut glass_changed) = (false, false);
        for &i in &self.sw_cells {
            let id = self.l.cells[i].node;
            let x = self.geo[i].r[0] - self.l.of.get(&id).map_or(0.0, |&j| self.geo[j].r[0]);
            let held = self.tree.active.contains(&id);
            let k = self.knobs.entry(id).or_insert((Spring::default(), x));
            let was_x = k.0.x;
            let on = held || (x - k.1).abs() > 0.2;
            k.1 = x;
            let b = k.0.step(if on { 1.0 } else { 0.0 }, (16.0, 0.6), dt);
            busy |= b;
            if b || k.0.x != was_x { glass_changed = true; }
        }
        for &(i, kind) in &self.plate_cells {
            let c = &self.l.cells[i];
            let (id, r, flags) = (c.node, self.geo[i].r, c.node_flags);
            let is_new = !self.plates.contains_key(&id);
            let p = self.plates.entry(id).or_insert_with(|| {
                if flags & F_TABBAR != 0 { crate::glass::tabbar() }
                else if flags & F_TABSEG != 0 { crate::glass::tabs() }
                else if flags & F_ACCT != 0 { crate::glass::acct() }
                else { crate::glass::plate_for(kind) }
            });
            if is_new {
                p.still = kind == Kind::Card;
                p.even = kind == Kind::Bar;
            }
            let was_stirred = p.stirred();
            if p.rect != r { p.rect = r; glass_changed = true; }
            let mut b = p.step(self.tree.hover.contains(&id), dt);
            // 押した瞬間にしずくを溶かす。押したまま外へずらしたら、また離す
            if flags & F_ACTBTN != 0 { b |= p.droplet(flags & F_MERGING == 0 && !(self.tree.active.contains(&id) && self.tree.hover.contains(&id)), dt); }
            busy |= b;
            if is_new || b || was_stirred || p.stirred() { glass_changed = true; }
        }
        for &id in &self.lens_ids {
            if let Some(l) = self.lenses.get_mut(&id) {
                let was_mov = l.moving();
                l.settle();
                // 選ぶ処理が終わったあと、何も選ばれなかったつまみは戻す
                if later { l.cancel(); }
                let b = l.step(dt);
                busy |= b;
                if b || was_mov || l.moving() { glass_changed = true; }
            }
        }
        if glass_changed || self.was_glass_busy { self.scene_dirty = true; }
        self.was_glass_busy = glass_changed;
        busy
    }
}
