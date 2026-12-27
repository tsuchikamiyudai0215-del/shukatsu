//! 描く順番を決める係。
use super::Page;
use crate::css::{Pos, Style, Xf};
use crate::layout::Layout;
use crate::tree::{F_SW, Kind};

/// 描く順番。After は、その箱の中身を全部描いたあと（端の薄れや、すべるつまみを重ねる）
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Op { Draw(usize), After(usize) }

impl Page {
    /// 描く順番を決める。CSS の重なりの決まり（z-index と、位置の決まった箱は後）に合わせる
    pub(super) fn sort(&mut self) {
        fn is_context(s: &Style) -> bool { s.z.is_some() || matches!(s.pos, Pos::Fixed | Pos::Sticky) || s.opacity < 1.0 || s.isolate || s.xf != Xf::default() || s.fade.iter().any(|f| f.0 != f.1) }
        fn context(l: &Layout, i: usize) -> Vec<Op> {
            let (mut mine, mut rest) = (Vec::new(), Vec::new());
            visit(l, i, &mut mine, &mut rest);
            rest.sort_by_key(|r: &(i32, Vec<Op>)| r.0);
            let end = if mine.last() == Some(&Op::After(i)) { mine.pop() } else { None };
            let mut out = vec![mine[0]];
            for r in rest.iter().filter(|r| r.0 < 0) { out.extend(&r.1); }
            out.extend(&mine[1..]);
            for r in rest.iter().filter(|r| r.0 >= 0) { out.extend(&r.1); }
            out.extend(end);
            out
        }
        fn visit(l: &Layout, i: usize, out: &mut Vec<Op>, rest: &mut Vec<(i32, Vec<Op>)>) {
            out.push(Op::Draw(i));
            for &k in &l.cells[i].kids {
                let s = &l.cells[k].style;
                // 文字と、行のまとめ役の箱は、親の見た目を写しているだけなので重なりには関わらない
                if l.cells[k].pseudo == 9 { visit(l, k, out, rest); }
                else if is_context(s) { rest.push((s.z.unwrap_or(0), context(l, k))); }
                else if s.pos != Pos::Static { let at = rest.len(); rest.push((0, Vec::new())); let mut sub = Vec::new(); visit(l, k, &mut sub, rest); rest[at].1 = sub; }
                else { visit(l, k, out, rest); }
            }
            if l.cells[i].pseudo != 9 { out.push(Op::After(i)); }
        }
        self.order = if self.l.cells.is_empty() { Vec::new() } else { context(&self.l, 0) };
        self.walk.clear();
        let mut stack = if self.l.cells.is_empty() { Vec::new() } else { vec![0] };
        while let Some(i) = stack.pop() { self.walk.push(i); stack.extend(self.l.cells[i].kids.iter().rev()); }
        self.sw_cells.clear();
        self.plate_cells.clear();
        self.lens_cells.clear();
        for (i, c) in self.l.cells.iter().enumerate() {
            if c.pseudo == 2 && c.node_flags & F_SW != 0 {
                self.sw_cells.push(i);
                continue;
            }
            if c.pseudo != 0 { continue; }
            let Some(kind) = c.node_kind else { continue };
            if !matches!(kind, Kind::Chips | Kind::Badge | Kind::Pane | Kind::Menu) { self.plate_cells.push((i, kind)); }
            if matches!(kind, Kind::Bar | Kind::Chips) { self.lens_cells.push((i, kind)); }
        }
    }
}
