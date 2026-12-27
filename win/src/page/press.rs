//! 指す・押す係。
use super::{Op, Page};
use crate::css::Cursor;
use crate::glass::Pointer;
use crate::tree::{F_COROW, F_ROW, F_STRIPITEM};

fn hit(r: [f32; 4], p: (f32, f32)) -> bool { p.0 >= r[0] && p.1 >= r[1] && p.0 < r[0] + r[2] && p.1 < r[1] + r[3] }

impl Page {
    pub fn pointer(&self) -> Pointer { Pointer { x: self.mouse.0 * self.s, y: self.mouse.1 * self.s, mix: self.mix } }

    /// その場所でいちばん手前にある要素
    pub fn at(&self, p: (f32, f32)) -> u32 {
        for op in self.order.iter().rev() {
            let Op::Draw(i) = *op else { continue };
            let (g, c) = (&self.geo[i], &self.l.cells[i]);
            if !c.style.hits || !c.style.shown || c.r[2] <= 0.0 { continue; }
            // 透明でも、置いてあるもの（透けた入力欄など）は押せる
            if p.0 < g.clip[0] || p.1 < g.clip[1] || p.0 >= g.clip[2] || p.1 >= g.clip[3] || !hit(g.r, p) { continue; }
            return c.node;
        }
        self.tree.root
    }
    pub fn hover(&mut self, p: Option<(f32, f32)>) -> u32 {
        self.ready();
        self.inside = p.is_some();
        if let Some(p) = p { self.mouse = p; }
        let id = p.map_or(0, |p| self.at(p));
        if !self.tree.same_chain(id, &self.tree.hover) {
            let chain = self.tree.chain(id);
            self.chains(Some(chain), None);
        }
        id
    }
    pub fn cursor(&self) -> Cursor {
        let Some(&id) = self.tree.hover.first() else { return Cursor::Default };
        self.l.styles.get(&(id, 0)).map_or(Cursor::Default, |s| s.cursor)
    }
    /// 押し始め。ガラスの光と、行の光を灯す
    pub fn down(&mut self, id: u32) {
        self.scene_dirty = true;
        let chain = self.tree.chain(id);
        let (x, y) = self.mouse;
        for &n in &chain {
            let Some(r) = self.rect_of(n) else { continue };
            let Some(node) = self.tree.get(n) else { continue };
            if node.has_flag(F_ROW | F_COROW | F_STRIPITEM) { self.press.push((n, x - r[0], y - r[1], 0.0)); }
            let on = self.lenses.contains_key(&n).then(|| self.choices(n).iter().position(|c| chain.contains(c))).flatten();
            if let Some(p) = self.plates.get_mut(&n) { p.down(x, y, on.is_none_or(|i| self.lenses[&n].sel != i)); }
            if let (Some(i), Some(l)) = (on, self.lenses.get_mut(&n)) { l.down(i, x - r[0], y - r[1]); }
        }
        self.chains(None, Some(chain));
    }
    pub fn drag(&mut self) {
        self.scene_dirty = true;
        let x = self.mouse.0;
        let ids: Vec<u32> = self.lenses.keys().copied().collect();
        for id in ids { if let Some(r) = self.rect_of(id) { self.lenses.get_mut(&id).unwrap().drag_to(x - r[0]); } }
    }
    /// 離した。つまみを引いて選んだときは、その項目を返す
    pub fn up(&mut self) -> Option<u32> {
        self.scene_dirty = true;
        for p in self.plates.values_mut() { p.up(); }
        let mut pick = None;
        let ids: Vec<u32> = self.lenses.keys().copied().collect();
        for id in ids { if let Some(i) = self.lenses.get_mut(&id).unwrap().up() { pick = self.choices(id).get(i).copied(); } }
        self.chains(None, Some(Vec::new()));
        pick
    }
    /// 計測用。つまみを、端から端までの割合 x の所へ引く
    pub fn pose(&mut self, id: u32, x: f32) {
        self.scene_dirty = true;
        let Some(l) = self.lenses.get_mut(&id) else { return };
        let (Some(a), Some(b)) = (l.opts.first().map(|o| o[0]), l.opts.last().map(|o| o[0])) else { return };
        if !l.moving() { let sel = l.sel; l.down(sel, a, l.row[0]); }
        l.drag_to(a + (b - a) * x);
    }
}
