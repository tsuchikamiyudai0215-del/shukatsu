//! 何をどこに置くかと、押したときの動き。GPU のことは知らず、1画面分（Scene）を組み立てて返すだけにする。
//! 長さは今のアプリの CSS と同じ px で持つ（v2/css/app.css を 1440×900 の窓で測った値）。画面の点へ直すのは Pen だけ。
use crate::data::{self, Company, St, companies};
use crate::field::Field;
use crate::gfx::{Layer, Scene, Shape};
use crate::glass::{self, Lens, Look, Plate, Pointer};
use crate::text::{Face, Placed, Style, Texts};

type Rgba = [f32; 4];
const fn gray(v: u8, a: f32) -> Rgba { [v as f32 / 255.0, v as f32 / 255.0, v as f32 / 255.0, a] }
const fn rgb(r: u8, g: u8, b: u8) -> Rgba { [r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0, 1.0] }
const fn white(a: f32) -> Rgba { [1.0, 1.0, 1.0, a] }
const fn fade(c: Rgba, a: f32) -> Rgba { [c[0], c[1], c[2], c[3] * a] }
const TEXT: Rgba = white(1.0);
const MUTED: Rgba = gray(163, 1.0);
const DIM: Rgba = gray(102, 1.0);
const BLUE: Rgba = rgb(10, 132, 255);
const GO: Rgba = rgb(48, 209, 88);
const WAIT: Rgba = rgb(255, 159, 10);
const HOT: Rgba = rgb(255, 69, 58);
/// 選んだ項目の下の平らな板
const PICKED: Rgba = gray(64, 1.0);
/// タブバーと区分の溝の中を、動くつまみが透かす色
const TRACK: [f32; 3] = [42.0 / 255.0; 3];
const PAGE: [f32; 3] = [5.0 / 255.0; 3];
/// 押した光が青紫になる、黒に近い紺
const NAVY: [f32; 3] = [1.0 / 255.0, 1.0 / 255.0, 4.0 / 255.0];

const SEG: [&str; 2] = ["インターン", "本選考"];
const TABS: [&str; 2] = ["選考", "記録"];
const RESULT_H: f32 = 56.0;
const ICON_SEARCH: f32 = 10.0;
const ICON_PLUS: f32 = 11.0;
const ICON_PERSON: f32 = 12.0;
const ICON_CROSS: f32 = 13.0;
const ICON_CHEVRON: f32 = 14.0;

#[derive(Clone, Copy, PartialEq)]
enum Lane { Event, Todo, Fixed, Wait, End }
const LANES: [(Lane, &str, Rgba); 5] = [(Lane::Event, "予定", TEXT), (Lane::Todo, "対応中", BLUE), (Lane::Fixed, "参加決定", GO), (Lane::Wait, "結果待ち", WAIT), (Lane::End, "終了", DIM)];

pub enum Over { Text, Button, Nothing }
#[derive(Clone, Copy, PartialEq)]
enum Hit { Nothing, Seg(usize), Account, Tab(usize), Search, Add, Chip(usize), Row(usize), Fold, Field, Clear, Result(usize), Panel, Outside }

/// 一覧の1行。y は一覧の先頭から
struct Row { co: usize, event: bool, rect: [f32; 4] }
struct Head { lane: usize, n: usize, y: f32 }
struct Place { wide: bool, x: f32, w: f32, top: f32, seg: [f32; 4], acct: [f32; 4], bar: [f32; 4], side: [f32; 4] }

pub struct Ui {
    data: Vec<Company>,
    pub size: (f32, f32),
    pub s: f32,
    /// 押す前から決まっている並び。絞り込みや窓の大きさが変わったときだけ組み直す
    rows: Vec<Row>,
    heads: Vec<Head>,
    height: f32,
    counts: Vec<(Option<usize>, usize)>,
    filter: Option<usize>,
    unfolded: bool,
    selected: Option<usize>,
    scroll: f32,
    scroll_to: f32,
    seg: Plate,
    acct: Plate,
    bar: Plate,
    seg_lens: Lens,
    bar_lens: Lens,
    chip_lens: Lens,
    mouse: (f32, f32),
    inside: bool,
    mix: f32,
    pressed: Hit,
    press: Option<(usize, f32, f32, f32)>,
    pub focused: bool,
    pub field: Field,
    results: Vec<usize>,
    open: f32,
    blink: f32,
    shift: f32,
    selecting: bool,
}

fn hit(r: [f32; 4], p: (f32, f32)) -> bool { p.0 >= r[0] && p.1 >= r[1] && p.0 < r[0] + r[2] && p.1 < r[1] + r[3] }
fn ui(size: f32, weight: u16) -> Style { Style { size, weight, face: Face::Ui, track: 0.0 } }
fn mono(size: f32) -> Style { Style { size, weight: 400, face: Face::Mono, track: 0.0 } }

/// CSS の px で受けて、画面の点で並べる係
struct Pen<'a> { texts: &'a mut Texts, s: f32, clip: [f32; 4] }
impl Pen<'_> {
    fn label(&mut self, text: &str, st: Style) -> usize { self.texts.get(text, Style { size: st.size * self.s, ..st }) }
    fn width(&mut self, text: &str, st: Style) -> f32 { let id = self.label(text, st); self.texts.labels[id].w / self.s }
    /// 高さ h の箱の上下の真ん中に置く。ax は x を文字のどこに合わせるか（0 左・0.5 真ん中・1 右）。文字の幅を返す
    fn text(&mut self, out: &mut Vec<Placed>, text: &str, st: Style, (x, y, h): (f32, f32, f32), ax: f32, c: Rgba) -> f32 {
        let id = self.label(text, st);
        let (w, lh, s) = (self.texts.labels[id].w, self.texts.labels[id].h, self.s);
        // 字の間を空けた文字は、最後の字の後ろにもすき間が付く。右や真ん中にそろえるときは、CSS と同じくそのまま幅に入れる
        out.push(Placed { id, x: (x * s - w * ax).round(), y: (y * s + (h * s - lh) * 0.5).round(), scale: 1.0, color: c.map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8), clip: self.clip });
        w / s
    }
    fn shape(&self, r: [f32; 4], c0: Rgba, c1: Rgba, radius: f32, n: f32, rim: f32) -> Shape {
        let s = self.s;
        // 小数の位置のままだと縁の細い線がにじむので、画面の点にそろえる
        let (x, y) = ((r[0] * s).round(), (r[1] * s).round());
        Shape { rect: [x, y, ((r[0] + r[2]) * s).round() - x, ((r[1] + r[3]) * s).round() - y], clip: self.clip, c0, c1,
            shape: [radius * s, n, rim, 0.0], shadow: [0.0, 0.0, 0.0, (0.5 * s).max(1.0)], glow: [0.0; 4] }
    }
    fn fill(&self, r: [f32; 4], c: Rgba, radius: f32) -> Shape { self.shape(r, c, c, radius, 2.0, 0.0) }
    fn icon(&self, kind: f32, (cx, cy): (f32, f32), size: f32, stroke: f32, c: Rgba) -> Shape {
        let s = self.s;
        Shape { rect: [(cx - size * 0.5) * s, (cy - size * 0.5) * s, size * s, size * s], shape: [stroke, kind, 0.0, 0.0], ..self.fill([0.0; 4], c, 0.0) }
    }
    fn logo(&mut self, l: &mut Layer, name: &str, r: [f32; 4], dim: f32) {
        l.shapes.push(self.shape(r, white(0.14 * dim), white(0.14 * dim), r[2] * 0.5, 4.0, 0.25 * dim));
        let head: String = name.chars().take(1).collect();
        self.text(&mut l.texts, &head, ui(if r[2] > 45.0 { 20.0 } else { (r[2] * 0.4).round() }, 600), (r[0] + r[2] * 0.5, r[1], r[3]), 0.5, gray(237, dim));
    }
}

impl Ui {
    pub fn new(size: (f32, f32), s: f32) -> Self {
        let bar = |rest| Plate::new(Look { color: NAVY, tint: rest, blur: if rest > 0.0 { 0.0 } else { 4.0 }, line: 0.22 }, Some(0.94));
        let mut ui = Self {
            data: companies(), size, s, rows: Vec::new(), heads: Vec::new(), height: 0.0, counts: Vec::new(), filter: None, unfolded: false, selected: None,
            scroll: 0.0, scroll_to: 0.0, seg: bar(0.6), bar: bar(0.0),
            acct: Plate::new(Look { color: [58.0 / 255.0; 3], tint: 0.82, blur: 0.0, line: 0.0 }, None),
            seg_lens: Lens::new(TRACK), bar_lens: Lens::new(TRACK), chip_lens: Lens::new(PAGE),
            mouse: (-1e4, -1e4), inside: false, mix: 0.0, pressed: Hit::Nothing, press: None, focused: false, field: Field::default(), results: Vec::new(),
            open: 0.0, blink: 0.0, shift: 0.0, selecting: false,
        };
        ui.layout();
        ui
    }

    fn css(&self) -> (f32, f32) { (self.size.0 / self.s, self.size.1 / self.s) }
    fn place(&self) -> Place {
        let (vw, vh) = self.css();
        let wide = vw >= 1000.0;
        let (left, right, side, gap) = if vw >= 1600.0 { (48.0, 44.0, 400.0, 32.0) } else { (36.0, 32.0, 380.0, 28.0) };
        let w = if wide { vw - left - right - side - gap } else if vw >= 820.0 { (vw - 56.0).min(904.0) } else { (vw - 32.0).min(448.0) };
        let x = if wide { left } else { (vw - w) * 0.5 };
        let top = if wide { 28.0 } else { 20.0 };
        let sx = (x + (w - 377.0) * 0.5).round();
        let y = top - self.scroll / self.s;
        Place {
            wide, x, w, top,
            seg: [sx, y, 320.0, 47.0], acct: [sx + 330.0, y, 47.0, 47.0],
            bar: if wide { [36.0, vh - 77.0, 305.0, 51.0] } else { [(vw - 305.0) * 0.5, vh - 69.0, 305.0, 51.0] },
            side: [vw - right - side, 28.0, side, vh - 138.0],
        }
    }
    /// 検索の板。上の辺・幅は今のアプリと同じ
    fn panel(&self) -> [f32; 4] {
        let (vw, vh) = self.css();
        let w = (vw - 52.0).min(520.0);
        let list = if self.results.is_empty() { 61.0 } else { self.results.len() as f32 * RESULT_H };
        [(vw - w) * 0.5, (vh * 0.14).round(), w, 60.0 + list + 1.0]
    }
    fn is_list(&self) -> bool { self.bar_lens.sel == 0 }
    fn hero(&self) -> Option<usize> {
        self.mine(|c| c.st == St::Todo).into_iter().min_by_key(|&i| self.data[i].at())
    }
    fn mine(&self, f: impl Fn(&Company) -> bool) -> Vec<usize> { (0..self.data.len()).filter(|&i| self.data[i].term == self.seg_lens.sel && f(&self.data[i])).collect() }

    fn layout(&mut self) {
        let p = self.place();
        let two = p.w >= 700.0;
        let gap = if p.wide && self.css().0 < 1600.0 { 20.0 } else { 24.0 };
        let cw = if two { (p.w - gap) * 0.5 } else { p.w };
        let of = |lane: Lane| self.mine(|c| match lane {
            Lane::Event => c.event(),
            Lane::Todo => c.st == St::Todo,
            Lane::Fixed => c.st == St::Fixed,
            Lane::Wait => c.st == St::Wait,
            Lane::End => c.st == St::End,
        });
        let groups: Vec<Vec<usize>> = LANES.iter().map(|l| of(l.0)).collect();
        // 終了は「すべて」の数に入れない
        let total = groups[..4].iter().map(Vec::len).sum();
        self.counts = std::iter::once((None, total)).chain(groups.iter().enumerate().filter(|(_, g)| !g.is_empty()).map(|(i, g)| (Some(i), g.len()))).collect();
        if !self.counts.iter().any(|c| c.0 == self.filter) { self.filter = None; }
        self.chip_lens.sel = self.counts.iter().position(|c| c.0 == self.filter).unwrap_or(0);

        self.rows.clear();
        self.heads.clear();
        let mut y = 0.0;
        for (i, g) in groups.iter().enumerate() {
            if g.is_empty() || self.filter.is_some_and(|f| f != i) { continue; }
            self.heads.push(Head { lane: i, n: g.len(), y: y + 22.0 });
            let fold = LANES[i].0 == Lane::End;
            y += if fold { 62.0 } else { 51.0 };
            if !fold || self.unfolded || self.filter.is_some() {
                let h = if LANES[i].0 == Lane::Todo { 102.4 } else { 78.0 };
                for (n, &co) in g.iter().enumerate() {
                    let col = if two { n % 2 } else { 0 };
                    self.rows.push(Row { co, event: LANES[i].0 == Lane::Event, rect: [p.x + col as f32 * (cw + gap), y, cw, h] });
                    if col == 1 || !two || n + 1 == g.len() { y += h + 9.0; }
                }
            }
            y += 18.0;
        }
        self.height = y;
        self.scroll_to = self.scroll_to.min(self.max_scroll());
        self.scroll = self.scroll.min(self.max_scroll());
    }
    /// 一覧の先頭（最初の見出しの上）の、画面での y
    fn list_top(&self, p: &Place) -> f32 { p.top + if self.hero().is_some() { 346.0 } else { 137.0 } - self.scroll / self.s }
    fn chips_top(&self, p: &Place) -> f32 { self.list_top(p) - 54.0 }
    fn max_scroll(&self) -> f32 {
        if !self.is_list() { return 0.0; }
        let p = self.place();
        let end = p.top + if self.hero().is_some() { 346.0 } else { 137.0 } + self.height + 92.0;
        ((end - self.css().1) * self.s).max(0.0)
    }

    pub fn resize(&mut self, size: (f32, f32), s: f32) {
        self.scroll *= s / self.s;
        self.scroll_to *= s / self.s;
        self.size = size;
        self.s = s;
        self.layout();
    }

    /// 時間を進める。まだ動いているものがあれば true（続けて描く必要がある）
    pub fn step(&mut self, dt: f32, real: f32) -> bool {
        let gap = self.scroll_to - self.scroll;
        self.scroll += gap * (1.0 - (-dt * 18.0).exp());
        let mut busy = gap.abs() > 0.3;
        if !busy { self.scroll = self.scroll_to; }
        let p = self.place();
        (self.seg.rect, self.acct.rect, self.bar.rect) = (p.seg, p.acct, p.bar);
        let free = self.inside && !self.focused;
        busy |= self.seg.step(free && hit(p.seg, self.mouse), dt);
        busy |= self.acct.step(free && hit(p.acct, self.mouse), dt);
        busy |= self.bar.step(free && hit(p.bar, self.mouse), dt);
        for l in [&mut self.seg_lens, &mut self.bar_lens, &mut self.chip_lens] { busy |= l.step(dt); }
        let to = if free { 1.0 } else { 0.0 };
        self.mix += (to - self.mix) * (dt * 6.0).min(1.0);
        if (self.mix - to).abs() < 0.002 { self.mix = to; } else { busy = true; }
        let to = if self.focused { 1.0 } else { 0.0 };
        self.open += (to - self.open).clamp(-dt / 0.2, dt / 0.2);
        busy |= self.open != to;
        if let Some(p) = &mut self.press {
            p.3 += dt;
            if p.3 > 0.72 { self.press = None; }
            busy = true;
        }
        self.blink += real;
        busy
    }
    /// 何も動いていなくても、次に描き直すまでの秒数（カーソルの点滅と、締切までの秒）
    pub fn next(&self) -> Option<f32> {
        let caret = self.focused.then(|| 0.53 - self.blink % 0.53);
        let p = self.place();
        let clock = (self.is_list() && self.hero().is_some() && self.scroll / self.s < p.top + 264.0).then(|| {
            let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.subsec_millis());
            1.0 - t as f32 / 1000.0
        });
        match (caret, clock) { (Some(a), Some(b)) => Some(a.min(b)), (a, b) => a.or(b) }
    }
    pub fn wake_caret(&mut self) { self.blink = 0.0; }

    pub fn wheel(&mut self, dy: f32, smooth: bool) {
        if self.focused { return; }
        self.scroll_to = (self.scroll_to - dy).clamp(0.0, self.max_scroll());
        // タッチパッドは細かい動きがそのまま届くので、こちらで遅らせない
        if smooth { self.scroll = self.scroll_to; }
    }
    pub fn scroll_by(&mut self, d: f32) { self.wheel(-d, false); }
    pub fn scroll_end(&mut self, bottom: bool) { self.scroll_to = if bottom { self.max_scroll() } else { 0.0 }; }

    fn at(&self) -> Hit {
        let m = self.mouse;
        if self.focused {
            let r = self.panel();
            if !hit(r, m) { return Hit::Outside; }
            if !self.field.text.is_empty() && (m.0 - (r[0] + r[2] - 30.0)).hypot(m.1 - (r[1] + 30.0)) < 15.0 { return Hit::Clear; }
            if m.1 < r[1] + 60.0 { return if m.0 > r[0] + 40.0 { Hit::Field } else { Hit::Panel }; }
            let i = ((m.1 - r[1] - 60.0) / RESULT_H) as usize;
            return if i < self.results.len() { Hit::Result(i) } else { Hit::Panel };
        }
        let p = self.place();
        if hit(p.bar, m) {
            let x = m.0 - p.bar[0];
            return if x < 95.0 { Hit::Tab(0) } else if x < 187.0 { Hit::Tab(1) } else if x < 248.0 { Hit::Search } else { Hit::Add };
        }
        if hit(p.seg, m) { return Hit::Seg(usize::from(m.0 > p.seg[0] + 160.0)); }
        if hit(p.acct, m) { return Hit::Account; }
        if !self.is_list() || m.0 < p.x || m.0 > p.x + p.w { return Hit::Nothing; }
        let y = self.chips_top(&p) + 2.0;
        if m.1 >= y && m.1 < y + 34.0 {
            if let Some(i) = self.chip_lens.opts.iter().position(|o| (m.0 - p.x - o[0]).abs() < o[1] * 0.5) { return Hit::Chip(i); }
        }
        let y = m.1 - self.list_top(&p);
        if let Some(i) = self.rows.iter().position(|r| hit(r.rect, (m.0, y))) { return Hit::Row(i); }
        if self.heads.iter().any(|h| LANES[h.lane].0 == Lane::End && hit([p.x, h.y, 118.0, 30.0], (m.0, y))) { return Hit::Fold; }
        Hit::Nothing
    }
    pub fn over(&self) -> Over {
        if self.selecting { return Over::Text; }
        match self.at() { Hit::Field => Over::Text, Hit::Nothing | Hit::Panel | Hit::Outside => Over::Nothing, _ => Over::Button }
    }

    fn field_style(&self) -> Style { ui(17.0 * self.s, 400) }
    fn field_pos(&self, texts: &mut Texts) -> usize {
        let id = texts.get(&self.field.text, self.field_style());
        texts.labels[id].at_x((self.mouse.0 - self.panel()[0] - 47.0) * self.s + self.shift)
    }

    pub fn moved(&mut self, x: f32, y: f32, texts: &mut Texts) {
        self.mouse = (x / self.s, y / self.s);
        self.inside = true;
        let p = self.place();
        if self.selecting { let at = self.field_pos(texts); self.field.set(at, true); self.wake_caret(); }
        self.seg_lens.drag_to(self.mouse.0 - p.seg[0]);
        self.bar_lens.drag_to(self.mouse.0 - p.bar[0]);
        self.chip_lens.drag_to(self.mouse.0 - p.x);
    }
    pub fn left(&mut self) { self.inside = false; if self.pressed == Hit::Nothing { self.mouse = (-1e4, -1e4); } }

    pub fn down(&mut self, clicks: u32, shift: bool, texts: &mut Texts) {
        let (p, m, h) = (self.place(), self.mouse, self.at());
        self.pressed = h;
        match h {
            Hit::Tab(i) => { self.bar.down(m.0, m.1, i != self.bar_lens.sel); self.bar_lens.down(i, m.0 - p.bar[0], m.1 - p.bar[1]); }
            Hit::Search | Hit::Add => self.bar.down(m.0, m.1, true),
            Hit::Seg(i) => { self.seg.down(m.0, m.1, i != self.seg_lens.sel); self.seg_lens.down(i, m.0 - p.seg[0], m.1 - p.seg[1]); }
            Hit::Account => self.acct.down(m.0, m.1, true),
            Hit::Chip(i) => { let y = self.chips_top(&p) + 2.0; self.chip_lens.down(i, m.0 - p.x, m.1 - y); }
            Hit::Row(i) => { let y = self.list_top(&p); self.press = Some((i, m.0, m.1 - y, 0.0)); }
            Hit::Field => {
                let at = self.field_pos(texts);
                self.field.set(at, shift);
                if clicks > 1 { self.field.all(); }
                self.selecting = true;
            }
            Hit::Clear => { self.field.all(); self.field.insert(""); self.find(); }
            Hit::Outside => self.search(false),
            _ => {}
        }
        self.wake_caret();
    }
    pub fn up(&mut self) {
        let (was, now) = (std::mem::replace(&mut self.pressed, Hit::Nothing), self.at());
        self.selecting = false;
        for p in [&mut self.seg, &mut self.acct, &mut self.bar] { p.up(); }
        let (a, b, c) = (self.bar_lens.up(), self.seg_lens.up(), self.chip_lens.up());
        // 引いて動かしたときは、離した所にいちばん近い項目。そうでなければ、押した所と同じ所で離したときだけ選ぶ
        let same = was == now;
        match was {
            Hit::Tab(i) => if let Some(i) = a.or(same.then_some(i)) { self.go(i) },
            Hit::Seg(i) => if let Some(i) = b.or(same.then_some(i)) { self.term(i) },
            Hit::Chip(i) => if let Some(i) = c.or(same.then_some(i)) { self.chip(i) },
            Hit::Search if same => self.search(true),
            Hit::Row(i) if same => self.selected = Some(self.rows[i].co),
            Hit::Fold if same => { self.unfolded = !self.unfolded; self.layout(); }
            Hit::Result(i) if same => self.pick(i),
            _ => {}
        }
        for l in [&mut self.seg_lens, &mut self.bar_lens, &mut self.chip_lens] { l.cancel(); }
    }
    pub fn go(&mut self, i: usize) {
        if i == self.bar_lens.sel || i > 1 { return; }
        self.bar_lens.select(i);
        self.scroll = 0.0;
        self.scroll_to = 0.0;
    }
    fn term(&mut self, i: usize) {
        if i == self.seg_lens.sel { return; }
        self.seg_lens.select(i);
        self.scroll = 0.0;
        self.scroll_to = 0.0;
        self.layout();
        self.measure_reset();
    }
    fn chip(&mut self, i: usize) {
        self.chip_lens.select(i);
        self.filter = self.counts[i].0;
        self.press = None;
        self.layout();
    }
    /// 区分を替えるとチップの数も幅も変わる。前の並びからすべらせると変な所を通るので、作り直す
    fn measure_reset(&mut self) {
        let sel = self.chip_lens.sel;
        self.chip_lens = Lens::new(PAGE);
        self.chip_lens.sel = sel;
        self.press = None;
    }

    pub fn search(&mut self, open: bool) {
        self.focused = open;
        self.field = Field::default();
        self.selecting = false;
        self.shift = 0.0;
        self.find();
    }
    pub fn find(&mut self) {
        let q = self.field.text.trim().to_lowercase();
        self.results = (0..self.data.len()).filter(|&i| self.data[i].name.to_lowercase().contains(&q)).take(8).collect();
    }
    /// 検索の結果から開く
    pub fn pick(&mut self, i: usize) {
        let Some(&co) = self.results.get(i) else { return };
        self.search(false);
        self.go(0);
        self.term(self.data[co].term);
        self.selected = Some(co);
    }
    /// 計測と画像の書き出しで、つまみを引いた途中の形を作る（x は 0〜1）
    pub fn pose(&mut self, x: f32) {
        let r = self.place().bar;
        let y = r[1] + r[3] * 0.5;
        if self.pressed == Hit::Nothing {
            self.pressed = Hit::Tab(0);
            self.bar.down(r[0] + 50.0, y, false);
            self.bar_lens.down(self.bar_lens.sel, 50.0, 25.0);
        }
        self.inside = true;
        self.mouse = (r[0] + 50.0 + 90.0 * x, y);
        self.bar_lens.drag_to(50.0 + 90.0 * x);
    }

    pub fn build(&mut self, texts: &mut Texts, scene: &mut Scene) {
        scene.clear();
        let s = self.s;
        let p = self.place();
        (self.seg.rect, self.acct.rect, self.bar.rect) = (p.seg, p.acct, p.bar);
        let mut pen = Pen { texts, s, clip: [0.0, 0.0, self.size.0, self.size.1] };
        let ptr = Pointer { x: self.mouse.0 * s, y: self.mouse.1 * s, mix: self.mix };

        // 細かい文字がにじまないように、送った量は画面の点にそろえてある（Pen が丸める）
        if self.is_list() {
            self.build_hero(&mut pen, &mut scene.under, &p);
            self.build_chips(&mut pen, scene, &p, ptr);
            self.build_rows(&mut pen, &mut scene.under, &p);
        } else {
            let r = [p.x, p.top + 63.0, p.w, 88.0];
            scene.under.shapes.push(pen.shape(r, gray(25, 1.0), gray(25, 1.0), 24.0, 4.0, 0.12));
            pen.text(&mut scene.under.texts, "記録は4段目で作ります。", ui(13.0, 400), (r[0] + r[2] * 0.5, r[1], r[3]), 0.5, MUTED);
        }
        if p.wide { self.build_side(&mut pen, &mut scene.under, &p); }

        if p.seg[1] + p.seg[3] > -30.0 {
            scene.plates.push(self.seg.glass(s, ptr));
            scene.plates.push(self.acct.glass(s, ptr));
            let sums = [0, 1].map(|t| self.data.iter().filter(|c| c.term == t).count().to_string());
            let items: Vec<(&str, &str)> = SEG.into_iter().zip(sums.iter().map(String::as_str)).collect();
            build_track(&mut pen, scene, &self.seg, &mut self.seg_lens, &items, (5.0, 154.0, 2.0), 37.0, ptr);
            let (cx, cy) = (p.acct[0] + 23.5, p.acct[1] + 23.5);
            scene.labels.shapes.push(pen.icon(ICON_PERSON, (cx, cy), 22.0 * self.acct.zoom(), 2.1, TEXT));
        }
        scene.plates.push(self.bar.glass(s, ptr));
        build_track(&mut pen, scene, &self.bar, &mut self.bar_lens, &[(TABS[0], ""), (TABS[1], "")], (6.0, 88.0, 2.0), 37.0, ptr);
        let z = self.bar.zoom();
        let (mx, my) = (p.bar[0] + p.bar[2] * 0.5, p.bar[1] + p.bar[3] * 0.5);
        let x = |v: f32| mx + (p.bar[0] + v - mx) * z;
        scene.labels.shapes.push(pen.fill([x(190.0), my - 10.0 * z, 1.0, 20.0 * z], white(0.18), 0.0));
        scene.labels.shapes.push(pen.icon(ICON_SEARCH, (x(222.0), my), 22.0 * z, 2.2, TEXT));
        scene.labels.shapes.push(pen.icon(ICON_PLUS, (x(274.0), my), 22.0 * z, 2.2, TEXT));

        if self.open > 0.0 {
            let (vw, vh) = self.css();
            scene.scrim.shapes.push(pen.fill([0.0, 0.0, vw, vh], [0.0, 0.0, 0.0, 0.5 * self.open], 0.0));
        }
        if self.focused { self.build_search(&mut pen, scene); }
    }

    fn build_hero(&self, pen: &mut Pen, l: &mut Layer, p: &Place) {
        let Some(i) = self.hero() else { return };
        let c = &self.data[i];
        let y = p.top + 63.0 - self.scroll / self.s;
        if y + 201.0 < 0.0 { return; }
        let x = p.x + 20.0;
        // 主役のカードの後ろはいつも地だけなので、曲げても平らな色になる。ガラスの色を先に混ぜた1枚で済ませる
        l.shapes.push(Shape { shadow: [0.0, 0.0, 0.0, pen.s.max(1.0)], ..pen.shape([p.x, y, p.w, 201.0], gray(25, 1.0), gray(25, 1.0), 24.0, 4.0, 0.12) });
        pen.text(&mut l.texts, "次の締切", Style { track: 0.2, ..mono(10.0) }, (x, y + 18.0, 14.0), 0.0, MUTED);
        pen.logo(l, &c.name, [x, y + 42.0, 46.0, 46.0], 1.0);
        pen.text(&mut l.texts, &c.name, Style { track: -0.028, ..ui(24.0, 700) }, (x + 56.0, y + 51.2, 27.6), 0.0, TEXT);
        let when = format!("{} {} {}", c.stage, data::day_label(data::today() + c.days), data::time_label(c.minutes));
        pen.text(&mut l.texts, &when, Style { track: 0.06, ..mono(11.0) }, (x, y + 94.0, 15.0), 0.0, MUTED);
        let left = (c.at() - data::now()).max(0);
        // 日の欄は1日以上あるときだけ。日は頭に 0 を付けない
        let parts = [(left / 86400, "d"), (left / 3600 % 24, "h"), (left / 60 % 60, "m"), (left % 60, "s")];
        let mut cx = x;
        for (n, u) in parts.into_iter().skip(usize::from(left < 86400)) {
            let (t, st) = (if u == "d" { n.to_string() } else { format!("{n:02}") }, Style { track: -0.045, ..ui(58.0, 600) });
            pen.text(&mut l.texts, &t, st, (cx, y + 124.0, 58.0), 0.0, white(0.16));
            let w = pen.text(&mut l.texts, &t, st, (cx, y + 123.0, 58.0), 0.0, white(0.96));
            cx += w + 3.0;
            cx += pen.text(&mut l.texts, u, mono(12.0), (cx, y + 166.0, 12.0), 0.0, MUTED) + 10.0;
        }
    }

    fn build_chips(&mut self, pen: &mut Pen, scene: &mut Scene, p: &Place, ptr: Pointer) {
        let y = self.chips_top(p) + 2.0;
        let mut x = 0.0;
        let mut at = Vec::new();
        self.chip_lens.opts.clear();
        for &(lane, n) in &self.counts {
            let (t, c) = lane.map_or(("すべて", TEXT), |i| (LANES[i].1, LANES[i].2));
            let n = n.to_string();
            let tw = pen.width(t, ui(12.0, 600));
            let w = 41.0 + tw + pen.width(&n, ui(16.0, 600));
            self.chip_lens.opts.push([x + w * 0.5, w]);
            at.push((x, w, tw, t, n, c));
            x += w + 8.0;
        }
        self.chip_lens.row = [17.0, 34.0];
        self.chip_lens.settle();
        if y < -60.0 { return; }
        let lens = &self.chip_lens;
        if let Some((cx, w, a)) = lens.flat() { scene.under.shapes.push(pen.fill([p.x + cx - w * 0.5, y, w, 34.0], fade(PICKED, a), 17.0)); }
        let glass = lens.glass((p.x, y), (0.0, 0.0), 1.0, pen.s, ptr);
        for (i, (x, w, tw, t, n, c)) in at.iter().enumerate() {
            let r = [p.x + x, y, *w, 34.0];
            let on = i == lens.sel;
            if !on || lens.moving() { scene.under.shapes.push(pen.fill(r, white(0.08), 17.0)); }
            if glass.is_some() { scene.back.shapes.push(pen.fill(r, white(0.08), 17.0)); }
            let mut put = |out: &mut Vec<Placed>, c1: Rgba, c2: Rgba| {
                pen.text(out, t, ui(12.0, 600), (r[0] + 17.0, y, 34.0), 0.0, c1);
                pen.text(out, n, ui(16.0, 600), (r[0] + 24.0 + tw, y, 34.0), 0.0, c2);
            };
            put(&mut scene.labels.texts, if on && !lens.moving() { TEXT } else { MUTED }, *c);
            if let Some(g) = &glass {
                put(&mut scene.back.texts, TEXT, TEXT);
                if on { let from = scene.front.len(); put(&mut scene.front, fade(TEXT, lens.frost()), fade(*c, lens.frost())); clip_to(&mut scene.front[from..], g); }
            }
        }
        scene.lenses.extend(glass);
    }

    fn build_rows(&self, pen: &mut Pen, l: &mut Layer, p: &Place) {
        let top = self.list_top(p);
        let vh = self.css().1;
        for h in &self.heads {
            let y = top + h.y;
            if y > vh || y < -40.0 { continue; }
            let (lane, name, color) = LANES[h.lane];
            if lane == Lane::End {
                let t = format!("終了 {}件", h.n);
                let st = Style { track: 0.1, ..ui(12.5, 600) };
                let w = pen.width(&t, st) + 58.0;
                l.shapes.push(tile(pen.shape([p.x, y, w, 30.0], white(0.14), white(0.08), 15.0, 2.0, 0.09), 0.0));
                l.shapes.push(pen.fill([p.x + 12.0, y + 9.0, 3.0, 12.0], fade(MUTED, 0.8), 1.5));
                pen.text(&mut l.texts, &t, st, (p.x + 24.0, y, 30.0), 0.0, MUTED);
                l.shapes.push(pen.icon(ICON_CHEVRON, (p.x + w - 20.0, y + 15.0), 14.0, 2.4, MUTED));
                continue;
            }
            l.shapes.push(pen.fill([p.x, y + 3.5, 3.0, 12.0], fade(color, 0.8), 1.5));
            let w = pen.text(&mut l.texts, name, Style { track: 0.2, ..mono(10.0) }, (p.x + 12.0, y, 19.0), 0.0, color);
            let n = h.n.to_string();
            let nw = pen.width(&n, ui(11.0, 700)) + 18.0;
            l.shapes.push(pen.fill([p.x + w + 23.0, y, nw, 19.0], white(0.1), 9.5));
            pen.text(&mut l.texts, &n, ui(11.0, 700), (p.x + w + 23.0 + nw * 0.5, y, 19.0), 0.5, TEXT);
        }
        let over = if self.pressed == Hit::Nothing && self.inside { self.at() } else { self.pressed };
        // 見えている行だけを組み立てる。何社あっても重さは変わらない
        let from = self.rows.partition_point(|r| top + r.rect[1] + 110.0 < 0.0);
        for (i, r) in self.rows.iter().enumerate().skip(from) {
            if top + r.rect[1] > vh { break; }
            self.build_row(pen, l, r, top, (i, over == Hit::Row(i)));
        }
    }

    fn build_row(&self, pen: &mut Pen, l: &mut Layer, r: &Row, top: f32, (i, hover): (usize, bool)) {
        let c = &self.data[r.co];
        let [x, y, w, h] = [r.rect[0], r.rect[1] + top, r.rect[2], r.rect[3]];
        let hot = c.st == St::Todo && !r.event && c.days <= 2;
        let dim = if c.st == St::End { 0.5 } else { 1.0 };
        // 色の付いた行は、今のアプリの「下地の色＋上から薄くなる色」を先に混ぜた値
        let (c0, c1) = if hover { (white(0.22 * dim), white(0.14 * dim)) } else if hot { (rgb(58, 28, 28), rgb(33, 15, 16)) } else if c.st == St::Fixed { (rgb(23, 65, 40), rgb(13, 31, 22)) } else { (white(0.14 * dim), white(0.08 * dim)) };
        let mut t = tile(pen.shape([x, y, w, h], c0, c1, 28.0, 4.0, 0.09 * dim), 0.35);
        if let Some((n, gx, gy, at)) = self.press && n == i {
            let k = at / 0.72;
            let grow = 0.15 + 0.85 * (1.0 - (1.0 - k).powi(3));
            let a = if k < 0.18 { k / 0.18 } else if k < 0.55 { glass::lerp(1.0, 0.75, (k - 0.18) / 0.37) } else { 0.75 * (1.0 - (k - 0.55) / 0.45) };
            t.glow = [gx * pen.s, (gy + top) * pen.s, 210.0 * grow * pen.s, 0.22 * a];
        }
        l.shapes.push(t);
        pen.logo(l, &c.name, [x + 17.0, y + (h - 44.0) * 0.5 + 0.5, 44.0, 44.0], dim);
        let bx = x + 74.0;
        pen.text(&mut l.texts, &c.name, Style { track: -0.022, ..ui(17.5, 600) }, (bx, y + 15.0, 21.0), 0.0, white(dim));

        let st = Style { track: 0.04, ..mono(10.5) };
        let stage = if c.st == St::Fixed { "インターン" } else { c.stage };
        let sw = pen.width(stage, st) + 20.0;
        l.shapes.push(Shape { shadow: [0.0, 0.0, 0.0, pen.s.max(1.0)], ..pen.shape([bx, y + 42.0, sw, 22.0], white(0.08 * dim), white(0.08 * dim), 11.0, 2.0, 0.10 * dim) });
        pen.text(&mut l.texts, stage, st, (bx + 10.0, y + 42.0, 22.0), 0.0, white(dim));

        let day = data::day_label(data::today() + c.days);
        let past = data::day_label(data::today() - c.days % 20);
        let (when, big, unit, color) = match c.st {
            St::Todo if r.event => (format!("{day} {}", data::time_label(c.minutes)), Some(c.days), "DAYS", TEXT),
            St::Todo => (day, Some(c.days), "DAYS", if hot { HOT } else { TEXT }),
            St::Wait => (format!("{past} 提出"), Some(c.days % 20), "DAYS 経過", if c.days % 20 >= 14 { HOT } else { WAIT }),
            St::Fixed => (format!("{past} 確定"), None, "参加", GO),
            St::End => (past, None, "終了", DIM),
        };
        let right = x + w - 17.0;
        pen.text(&mut l.texts, &when, mono(11.5), (right - 71.0, y + 42.0, 22.0), 1.0, white(0.45 * dim));
        if c.st == St::Todo && !r.event {
            pen.text(&mut l.texts, &format!("締切 {}", data::time_label(c.minutes)), mono(11.5), (bx, y + 69.0, 18.4), 0.0, white(0.62));
        }
        let dy = y + (h - 47.0) * 0.5 + 0.5;
        if let Some(n) = big {
            let n = n.to_string();
            let st = Style { track: -0.04, ..ui(if c.st == St::Wait { 32.0 } else { 33.0 }, 600) };
            pen.text(&mut l.texts, &n, st, (right, dy + 1.0, 33.0), 1.0, white(0.16));
            pen.text(&mut l.texts, &n, st, (right, dy, 33.0), 1.0, color);
            pen.text(&mut l.texts, unit, Style { track: 0.12, ..mono(9.0) }, (right, dy + 37.0, 10.0), 1.0, MUTED);
        } else {
            let st = Style { track: 0.1, ..mono(10.0) };
            let tw = pen.width(unit, st) + 18.0;
            l.shapes.push(pen.shape([right - tw, y + (h - 20.0) * 0.5 + 2.0, tw, 20.0], fade(color, 0.14 * dim), fade(color, 0.14 * dim), 10.0, 2.0, 0.10 * dim));
            pen.text(&mut l.texts, unit, st, (right - tw * 0.5, y + (h - 20.0) * 0.5 + 2.0, 20.0), 0.5, fade(color, dim));
        }
    }

    fn build_side(&self, pen: &mut Pen, l: &mut Layer, p: &Place) {
        let s = pen.s;
        let [x, y, w, h] = p.side;
        // 影は、板そのものより少し小さい四角を下へずらしてぼかす
        l.shapes.push(Shape { shadow: [56.0 * s, 20.0 * s, 0.8, 1.0], ..pen.shape([x + 10.0, y + 10.0, w - 20.0, h - 20.0], [0.0; 4], [0.0; 4], 24.0, 4.0, 0.0) });
        let mut panel = pen.shape(p.side, gray(28, 1.0), gray(28, 1.0), 24.0, 4.0, 0.0);
        panel.shape[3] = -1.0;
        panel.shadow[3] = s.max(1.0);
        l.shapes.push(panel);
        let mid = x + w * 0.5;
        let Some(co) = self.selected else {
            let cy = y + h * 0.5;
            pen.text(&mut l.texts, "就活", Style { track: 0.2, ..ui(22.0, 700) }, (mid + 2.0, cy - 47.0, 42.0), 0.5, gray(58, 1.0));
            pen.text(&mut l.texts, "左の一覧から会社を選ぶと", ui(12.0, 400), (mid, cy + 4.0, 23.0), 0.5, DIM);
            pen.text(&mut l.texts, "ここに詳細が出ます。", ui(12.0, 400), (mid, cy + 27.0, 23.0), 0.5, DIM);
            return;
        };
        let c = &self.data[co];
        pen.logo(l, &c.name, [x + 21.0, y + 23.0, 46.0, 46.0], 1.0);
        pen.text(&mut l.texts, &c.name, Style { track: -0.028, ..ui(22.0, 700) }, (x + 80.0, y + 21.0, 28.0), 0.0, TEXT);
        pen.text(&mut l.texts, &format!("{} {}", SEG[c.term], c.stage), mono(11.5), (x + 80.0, y + 50.0, 18.0), 0.0, MUTED);
        pen.text(&mut l.texts, "詳細の中身は2段目で作ります。", ui(12.0, 400), (mid, y + h * 0.5 - 12.0, 24.0), 0.5, DIM);
    }

    fn build_search(&mut self, pen: &mut Pen, scene: &mut Scene) {
        let s = pen.s;
        let r = self.panel();
        let [x, y, w, h] = r;
        scene.panel = Some(glass::panel(r, self.css(), 24.0, s, 1.0 - 0.5 * self.open));
        let o = &mut scene.over;
        let fy = y + 1.0;
        o.shapes.push(pen.icon(ICON_SEARCH, (x + 28.0, y + 30.0), 18.0, 2.2, MUTED));
        o.shapes.push(pen.fill([x + 1.0, y + 59.0, w - 2.0, 1.0], white(0.06), 0.0));

        let tx = x + 47.0;
        let room = w - 47.0 - 52.0;
        let full = pen.clip;
        pen.clip = [(tx - 2.0) * s, fy * s, (tx + room + 2.0) * s, (fy + 58.0) * s];
        let shown = self.field.shown();
        if shown.is_empty() { pen.text(&mut o.texts, "会社名を入力", ui(17.0, 400), (tx, fy, 58.0), 0.0, gray(117, 1.0)); }
        let id = pen.label(&shown, ui(17.0, 400));
        let lab = &pen.texts.labels[id];
        let ly = (fy * s + (58.0 * s - lab.h) * 0.5).round();
        // 長い文字は、カーソルが見える所まで横に送る
        let cx = lab.x_at(self.field.shown_caret());
        self.shift = self.shift.clamp((cx - room * s).max(0.0), cx.max(0.0)).min((lab.w - room * s).max(0.0));
        let ox = (tx * s - self.shift).round();
        let line = |x0: f32, x1: f32, y: f32, h: f32, c: Rgba| Shape { rect: [ox + x0, y, (x1 - x0).max(1.0), h], ..pen.fill([0.0; 4], c, 0.0) };
        let (a, b) = self.field.selection();
        if let Some((pre, at)) = &self.field.preedit {
            // 変換中の文字は下線を引き、いま変換している区切りだけ線を太くする
            let base = ly + lab.h - s;
            o.shapes.push(line(lab.x_at(a), lab.x_at(a + pre.len()), base, s.round(), white(0.55)));
            if let Some((p0, p1)) = at && p1 > p0 { o.shapes.push(line(lab.x_at(a + p0), lab.x_at(a + p1), base - s, (2.0 * s).round(), BLUE)); }
        } else if a != b {
            o.shapes.push(line(lab.x_at(a), lab.x_at(b), ly - s, lab.h + 2.0 * s, fade(BLUE, 0.55)));
        }
        if a == b && self.blink % 1.06 < 0.53 { o.shapes.push(line(cx, cx + (1.5 * s).round(), ly, lab.h, TEXT)); }
        o.texts.push(Placed { id, x: ox, y: ly, scale: 1.0, color: [255; 4], clip: pen.clip });
        pen.clip = full;

        let at = self.at();
        if !self.field.text.is_empty() {
            let (cx, cy) = (x + w - 30.0, y + 30.0);
            o.shapes.push(pen.shape([cx - 13.0, cy - 13.0, 26.0, 26.0], white(0.22), white(0.22), 13.0, 2.0, 0.14));
            o.shapes.push(pen.icon(ICON_CROSS, (cx, cy), 13.0, 3.0, TEXT));
        }
        if self.results.is_empty() {
            pen.text(&mut o.texts, "見つかりません。", ui(13.0, 400), (x + w * 0.5, y + 60.0, h - 60.0), 0.5, DIM);
        }
        for (i, &co) in self.results.iter().enumerate() {
            let c = &self.data[co];
            let ry = y + 60.0 + i as f32 * RESULT_H;
            if at == Hit::Result(i) { o.shapes.push(pen.fill([x + 6.0, ry + 3.0, w - 12.0, RESULT_H - 6.0], white(0.08), 16.0)); }
            pen.logo(o, &c.name, [x + 19.0, ry + 12.0, 32.0, 32.0], 1.0);
            pen.text(&mut o.texts, &c.name, ui(14.0, 600), (x + 63.0, ry, RESULT_H), 0.0, TEXT);
            let st = match c.st { St::Todo => "対応中", St::Fixed => "参加決定", St::Wait => "結果待ち", St::End => "終了" };
            pen.text(&mut o.texts, &format!("{} {st} {}", SEG[c.term], c.stage), ui(11.0, 400), (x + w - 19.0, ry, RESULT_H), 1.0, MUTED);
        }
    }

    /// 変換の候補の窓を出す場所（カーソルのすぐ下）
    pub fn ime_area(&self, texts: &mut Texts) -> ([f32; 2], [f32; 2]) {
        let r = self.panel();
        let id = texts.get(&self.field.shown(), self.field_style());
        let x = (r[0] + 47.0) * self.s - self.shift + texts.labels[id].x_at(self.field.selection().0);
        ([x, (r[1] + 14.0) * self.s], [2.0, 32.0 * self.s])
    }
}

/// 行の材質：全周の細い輪、上の辺の線、短い影
fn tile(mut t: Shape, shadow: f32) -> Shape {
    let s = t.shadow[3] * 2.0;
    t.shape[3] = 0.11 * (t.shape[2] / 0.09);
    (t.shadow[0], t.shadow[1], t.shadow[2]) = (2.0 * s, s, shadow);
    t
}
/// つまみの上の文字は、つまみの外にはみ出させない
fn clip_to(list: &mut [Placed], g: &crate::gfx::Glass) {
    let (w, h) = (g.size[0] * g.at[2], g.size[1] * g.at[2]);
    for p in list { p.clip = [g.at[0] - w, g.at[1] - h, g.at[0] + w, g.at[1] + h]; }
}

/// 溝の中の選択肢（区分・タブ）。(はじめの x, 1つの幅, すき間)。名前の後ろに小さい数を付けられる
#[allow(clippy::too_many_arguments)]
fn build_track(pen: &mut Pen, scene: &mut Scene, plate: &Plate, lens: &mut Lens, items: &[(&str, &str)], (x0, w, gap): (f32, f32, f32), h: f32, ptr: Pointer) {
    let [px, py, pw, ph] = plate.rect;
    let z = plate.zoom();
    let mid = (px + pw * 0.5, py + ph * 0.5);
    lens.opts = (0..items.len()).map(|i| [x0 + w * 0.5 + i as f32 * (w + gap), w]).collect();
    lens.row = [ph * 0.5, h];
    lens.frame = Some(([pw, ph], 2.0));
    lens.settle();
    let at = |x: f32| mid.0 + (px + x - mid.0) * z;
    if let Some((cx, w, a)) = lens.flat() {
        scene.labels.shapes.push(pen.fill([at(cx) - w * 0.5 * z, mid.1 - h * 0.5 * z, w * z, h * z], fade(PICKED, a), h * 0.5 * z));
    }
    let glass = lens.glass((px, py), mid, z, pen.s, ptr);
    if glass.is_some() {
        // つまみは溝の色だけを透かす。板の光まで透かすと、選んだ文字が読みにくくなる
        let t = lens.track;
        scene.back.shapes.push(pen.fill([px - 60.0, py - 40.0, pw + 120.0, ph + 80.0], [t[0], t[1], t[2], 1.0], 0.0));
    }
    for (i, (t, n)) in items.iter().enumerate() {
        let cx = at(lens.opts[i][0]);
        let mut put = |out: &mut Vec<Placed>, c: Rgba| {
            let from = out.len();
            let nw = if n.is_empty() { 0.0 } else { pen.width(n, Style { weight: 600, ..mono(10.0) }) + 7.0 };
            let tw = pen.text(out, t, ui(13.0, 600), (cx - nw * 0.5, mid.1 - 20.0, 40.0), 0.5, c);
            if nw > 0.0 { pen.text(out, n, Style { weight: 600, ..mono(10.0) }, (cx + (tw - nw) * 0.5 + 7.0, mid.1 - 20.0, 40.0), 0.0, fade(c, 0.7)); }
            // 板がふくらむときは、文字も一緒に大きくする
            for p in &mut out[from..] {
                let l = &pen.texts.labels[p.id];
                let (bx, by) = (cx * pen.s, mid.1 * pen.s);
                p.x = bx + (p.x + l.w * 0.5 - bx) * z - l.w * 0.5 * z;
                p.y = by + (p.y + l.h * 0.5 - by) * z - l.h * 0.5 * z;
                p.scale = z;
                if z == 1.0 { p.x = p.x.round(); p.y = p.y.round(); }
            }
        };
        let on = i == lens.sel;
        put(&mut scene.labels.texts, if on && !lens.moving() { TEXT } else { MUTED });
        if let Some(g) = &glass {
            put(&mut scene.back.texts, TEXT);
            if on { let from = scene.front.len(); put(&mut scene.front, fade(TEXT, lens.frost())); clip_to(&mut scene.front[from..], g); }
        }
    }
    scene.lenses.extend(glass);
}
