//! マウスの動きを、画面と画面のコードの両方へ渡す係。
use super::Core;

impl Core {
    pub fn keys(&mut self, ctrl: bool, shift: bool, alt: bool) { (self.mouse.ctrl, self.mouse.shift, self.mouse.alt) = (ctrl, shift, alt); }
    pub fn moved(&mut self, x: f32, y: f32) {
        (self.mouse.dx, self.mouse.dy) = (x - self.mouse.x, y - self.mouse.y);
        (self.mouse.x, self.mouse.y) = (x, y);
        let id = self.page.borrow_mut().hover(Some((x, y)));
        if self.down.is_some() { self.page.borrow_mut().drag(); }
        // 押していない普段の移動で JS に pointermove 等の待ち受けが無ければ、JS 往復を省く
        if self.down.is_some() || self.js.watching_move() {
            self.js.pointer("pointermove", id, self.mouse);
            self.js.flush();
        }
        if self.sweeping {
            let mut p = self.page.borrow_mut();
            let at = p.field_at(x);
            p.field.set(at, true);
            p.blink = 0.0;
            p.follow_caret();
        }
    }
    pub fn left(&mut self) {
        if self.mouse.buttons == 0 { self.page.borrow_mut().hover(None); }
    }
    pub fn press(&mut self, n: u32) {
        self.settle();
        (self.mouse.buttons, self.mouse.n) = (1, n);
        let (x, y) = (self.mouse.x, self.mouse.y);
        let id = self.page.borrow_mut().hover(Some((x, y)));
        self.down = Some(id);
        self.page.borrow_mut().tree.keyboard = false;
        self.page.borrow_mut().down(id);
        self.js.pointer("pointerdown", id, self.mouse);
        self.js.flush();
        let mut p = self.page.borrow_mut();
        p.ready();
        if p.editing() && p.field_of == id {
            let at = p.field_at(x);
            let keep = self.mouse.shift;
            p.field.set(at, keep);
            if n == 2 || n > 2 { p.field.all(); }
            p.blink = 0.0;
            self.sweeping = n == 1;
        }
    }
    pub fn release(&mut self) {
        self.mouse.buttons = 0;
        self.sweeping = false;
        let id = self.page.borrow_mut().hover(Some((self.mouse.x, self.mouse.y)));
        let pick = self.page.borrow_mut().up();
        self.js.pointer("pointerup", id, self.mouse);
        self.js.flush();
        let from = self.down.take();
        // つまみを引いて選んだときはその項目。ふつうは、押した所と離した所の両方を含む要素
        let to = pick.or_else(|| {
            let p = self.page.borrow();
            let up = p.tree.chain(id);
            from.and_then(|f| p.tree.chain(f).into_iter().find(|n| up.contains(n)))
        });
        if let Some(t) = to { self.js.click(t, self.mouse); self.js.flush(); }
        let mut p = self.page.borrow_mut();
        // 選ばれた印が付くのを待ってから、つまみの行き先を決める
        p.ready();
        p.settle_later = true;
    }
    pub fn wheel(&mut self, dx: f32, dy: f32, smooth: bool) {
        let id = self.page.borrow_mut().hover(Some((self.mouse.x, self.mouse.y)));
        if self.js.wheel(id, dx, dy, self.mouse) { self.js.flush(); return; }
        self.js.flush();
        self.page.borrow_mut().wheel(id, [dx, dy], smooth);
    }
}
