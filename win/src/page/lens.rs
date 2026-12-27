//! すべるつまみ（タブ・チップ）の、項目の位置と選んでいるものを調べる係。
use super::Page;
use crate::glass::Lens;
use crate::layout::NONE;
use crate::tree::{F_ON, F_TAB_OR_RADIO, Kind, Tree};

impl Page {
    /// レンズ（タブ・チップ）の項目位置と選択を、レイアウト更新時だけ同期しておく
    pub(super) fn refresh_lenses(&mut self) {
        self.lens_ids.clear();
        for &(i, kind) in &self.lens_cells {
            let id = self.l.cells[i].node;
            let (opts, sel, row) = self.options(id, i);
            let framed = (kind == Kind::Bar).then_some(([self.l.cells[i].r[2], self.l.cells[i].r[3]], 2.0));
            let first = !self.lenses.contains_key(&id);
            let l = self.lenses.entry(id).or_insert_with(|| Lens::new([42.0 / 255.0; 3]));
            (l.opts, l.row, l.frame) = (opts, row, framed);
            l.veil = self.plates.get(&id).is_some_and(|p| p.clear());
            // 透けた楕円（glass::chosen）を、後ろに何も無い溝に重ねたときの色
            if l.veil { l.color = [46.0 / 255.0; 3]; }
            if first { l.sel = sel; } else { l.select(sel); }
            l.settle();
            self.lens_ids.push(id);
        }
    }
    /// 項目（タブ・チップ）の要素
    pub fn choices(&self, id: u32) -> Vec<u32> {
        fn walk(t: &Tree, id: u32, out: &mut Vec<u32>) {
            let Some(n) = t.get(id) else { return };
            for &k in &n.kids {
                let Some(c) = t.get(k) else { continue };
                if c.has_flag(F_TAB_OR_RADIO) { out.push(k); } else { walk(t, k, out); }
            }
        }
        let mut out = Vec::new();
        walk(&self.tree, id, &mut out);
        out
    }
    /// 項目の真ん中 x と幅・選ばれている番号・高さの真ん中と高さ（どれも箱の左上から）
    fn options(&self, id: u32, at: usize) -> (Vec<[f32; 2]>, usize, [f32; 2]) {
        let (mut opts, mut sel, mut row) = (Vec::new(), 0, [0.0; 2]);
        for (n, k) in self.choices(id).into_iter().enumerate() {
            let Some(i) = self.cell(k) else { continue };
            let (mut x, mut y) = (0.0, 0.0);
            let mut j = i;
            while j != at && j != NONE { x += self.l.cells[j].r[0]; y += self.l.cells[j].r[1]; j = self.l.cells[j].base; }
            let r = self.l.cells[i].r;
            opts.push([x + r[2] * 0.5, r[2]]);
            row = [y + r[3] * 0.5, r[3]];
            if self.tree.get(k).is_some_and(|n| n.has_flag(F_ON)) { sel = n; }
        }
        (opts, sel, row)
    }
}
