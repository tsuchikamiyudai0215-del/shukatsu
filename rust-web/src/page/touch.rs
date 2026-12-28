//! 指で送る係。勢いとはね返りは iPhone の本物のスクロールに任せ、その位置をそのまま写す。
use super::Page;
use crate::css::Flow;

impl Page {
    /// 端を越えて引いた分（マイナスや行きすぎ）も切らない。切ると、はね返りが見えなくなる
    pub fn follow(&mut self, y: f32) {
        self.ready();
        let Some(c) = self.l.cells.first() else { return };
        let r = self.rolls.entry(c.node).or_default();
        if r.now[1] == y { return; }
        (r.now[1], r.to[1]) = (y, y);
        self.rolled.push(0);
        self.need_resolve = true;
    }
    pub fn whole(&mut self) -> [f32; 3] {
        self.ready();
        let Some(c) = self.l.cells.first() else { return [0.0; 3] };
        let locked = c.style.over[1] == Flow::Hide || self.l.cells.get(1).is_some_and(|b| b.style.over[1] == Flow::Hide);
        [c.r[3], self.roll(c.node)[1], locked as u8 as f32]
    }
}
