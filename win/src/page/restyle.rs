//! 乗せた・押したで変わった所だけ、見た目を引き直す係。全部を並べ直すより、ずっと軽い。
use super::Page;
use crate::css::{Display, Style, same_inherit};
use crate::layout::What;
use std::rc::Rc;

/// 大きさや並びに効く値が同じか。同じなら、並べ直さずに見た目だけ差し替える
fn same_box(a: &Style, b: &Style) -> bool {
    a.display == b.display && a.pos == b.pos && a.inset == b.inset && a.w == b.w && a.h == b.h && a.min_w == b.min_w && a.min_h == b.min_h && a.max_w == b.max_w && a.max_h == b.max_h
        && a.margin == b.margin && a.pad == b.pad && a.border == b.border && a.over == b.over && a.size == b.size && a.weight == b.weight && a.lh == b.lh && a.track == b.track && a.mono == b.mono
        && a.white == b.white && a.text_align == b.text_align && a.dots == b.dots && a.content == b.content && a.gap == b.gap && a.grow == b.grow && a.z == b.z
}

impl Page {
    /// 要素の状態（乗せた・押した）が変わった。その要素と必要な中身だけ見た目を引き直す
    fn restyle(&mut self, ids: &[u32]) {
        if ids.is_empty() || self.dirty { return; }
        let moved = self.redraw_styles(ids);
        if moved.is_empty() { return; }
        for (key, st) in self.swap_cells(moved) { self.notice_one(key, &st); }
        self.play(0.0);
        self.need_resolve = true;
        self.scene_dirty = true;
    }
    /// 見た目を引き直して、変わった要素を返す。大きさまで変わったら、全部の並べ直し（dirty）に任せて空を返す
    fn redraw_styles(&mut self, ids: &[u32]) -> Vec<u32> {
        // 親から子の順に並べて処理し、受け継ぐ値が変わらない要素は子孫の走査を省く
        let mut order: Vec<(u32, u32)> = ids.iter().copied().map(|id| {
            let mut d = 0u32;
            let mut cur = id;
            while let Some(n) = self.tree.get(cur) { d += 1; cur = n.parent; }
            (d, id)
        }).collect();
        order.sort_unstable();
        let mut visited: Vec<u32> = Vec::with_capacity(order.len() * 2);
        let mut moved: Vec<u32> = Vec::new();
        let mut stack: Vec<u32> = Vec::new();
        for (_, root_id) in order {
            if visited.contains(&root_id) { continue; }
            stack.push(root_id);
            while let Some(id) = stack.pop() {
                if visited.contains(&id) { continue; }
                visited.push(id);
                let Some(n) = self.tree.get(id) else { continue };
                if n.text.is_some() { continue; }
                let Some(up) = self.l.styles.get(&(n.parent, 0)).cloned() else { continue };
                // 箱の無い要素（隠れているもの）は、前の見た目も無い
                let Some(old) = self.l.styles.get(&(id, 0)).cloned() else { continue };
                let Some(new) = self.css.style(&self.tree, id, 0, &up) else { continue };
                let mut diff = !Rc::ptr_eq(&old, &new);
                for p in [1, 2] {
                    let (a, b) = (self.l.styles.get(&(id, p)).cloned(), self.css.style(&self.tree, id, p, &new));
                    match (a, b) {
                        (Some(a), Some(b)) => if !Rc::ptr_eq(&a, &b) { if !same_box(&a, &b) { self.dirty = true; return Vec::new(); } self.l.styles.insert((id, p), b); diff = true; },
                        (None, None) => {}
                        _ => { self.dirty = true; return Vec::new(); }
                    }
                }
                if new.display == Display::None && old.display == Display::None { continue; }
                if !same_box(&old, &new) { self.dirty = true; return Vec::new(); }
                if self.css.has_ancestor_state || !same_inherit(&old, &new) {
                    stack.extend(n.kids.iter().copied());
                } else if old.bg != new.bg {
                    for &k in &n.kids {
                        if self.tree.get(k).is_some_and(|c| self.css.may_inherit_bg(c)) { stack.push(k); }
                    }
                }
                if diff { self.l.styles.insert((id, 0), new); moved.push(id); }
            }
        }
        moved
    }
    /// 変わった要素のセルだけを直接更新し、seen の全再構築（1500件）を避ける。返すのは、動きを付け直す要素と見た目
    fn swap_cells(&mut self, moved: Vec<u32>) -> Vec<((u32, u8), Rc<Style>)> {
        let mut unmapped = false;
        let mut keys: Vec<((u32, u8), Rc<Style>)> = Vec::with_capacity(moved.len() * 2);
        let mut q: Vec<usize> = Vec::new();
        for &id in &moved {
            let Some(&ci) = self.l.of.get(&id) else { unmapped = true; continue };
            q.clear();
            q.push(ci);
            while let Some(i) = q.pop() {
                let c = &mut self.l.cells[i];
                let key = if c.pseudo == 9 { if matches!(c.what, What::Text(_)) { Some((c.node, 0)) } else { None } } else { Some((c.node, c.pseudo)) };
                if let Some(key) = key && let Some(s) = self.l.styles.get(&key) {
                    c.style = s.clone();
                    if c.pseudo != 9 { keys.push((key, s.clone())); }
                }
                for &k in &self.l.cells[i].kids { if self.l.cells[k].node == id { q.push(k); } }
            }
        }
        if unmapped {
            let set: std::collections::HashSet<u32> = moved.into_iter().collect();
            for c in &mut self.l.cells {
                if !set.contains(&c.node) { continue; }
                let key = if c.pseudo == 9 { if matches!(c.what, What::Text(_)) { (c.node, 0) } else { continue } } else { (c.node, c.pseudo) };
                if let Some(s) = self.l.styles.get(&key) {
                    c.style = s.clone();
                    if c.pseudo != 9 { keys.push((key, s.clone())); }
                }
            }
        }
        keys
    }
    pub(super) fn chains(&mut self, hover: Option<Vec<u32>>, active: Option<Vec<u32>>) {
        let mut ids = Vec::new();
        let mut swap = |old: &mut Vec<u32>, new: Vec<u32>| {
            ids.extend(old.iter().filter(|i| !new.contains(i)).chain(new.iter().filter(|i| !old.contains(i))).copied());
            *old = new;
        };
        if let Some(h) = hover { swap(&mut self.tree.hover, h); }
        if let Some(a) = active { swap(&mut self.tree.active, a); }
        self.restyle(&ids);
    }
}
