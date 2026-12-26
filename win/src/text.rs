//! 文字。組み立てた文字は覚えておき、同じものは使い回す（毎回組み立てると、スクロール中に間に合わなくなるため）。
use glyphon::cosmic_text::fontdb;
use glyphon::cosmic_text::{Align, Ellipsize, EllipsizeHeightLimit};
use glyphon::{Attrs, Buffer, Color, Family, FontSystem, Metrics, Shaping, Weight, Wrap};
use std::collections::HashMap;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum Face { Ui, Mono }

/// 太さは 400・600・700 だけを使う。Yu Gothic UI に無い太さを頼むと、字ごとに別の書体へ落ちる。
/// track は字の間（文字の大きさに対する割合。CSS の letter-spacing の em と同じ）。line は1行の高さ。どれも画面の点の単位
#[derive(Clone, Copy)]
pub struct Font { pub size: f32, pub weight: u16, pub face: Face, pub track: f32, pub line: f32 }

/// 折り返し方。幅は画面の点の単位。Wrap の2つ目は、行のそろえ方（0 左, 1 真ん中, 2 右）
#[derive(Clone, Copy, PartialEq)]
pub enum Fit { Free, Wrap(f32, u8), Dots(f32) }

pub struct Label { pub buf: Buffer, pub w: f32, pub h: f32 }

/// 画面に置く文字1つ分。icon があれば、文字ではなくアイコン（番号と、幅・高さ）を置く
#[derive(Clone, Copy)]
pub struct Placed { pub id: usize, pub icon: Option<(u16, f32, f32)>, pub x: f32, pub y: f32, pub scale: f32, pub color: [f32; 4], pub clip: [f32; 4] }
impl Placed {
    /// TextRenderer の前コマと完全に同じ配置か（ビット単位で一致を確認する）
    pub fn same(&self, o: &Self) -> bool {
        self.id == o.id
            && self.x.to_bits() == o.x.to_bits()
            && self.y.to_bits() == o.y.to_bits()
            && self.scale.to_bits() == o.scale.to_bits()
            && self.color.map(f32::to_bits) == o.color.map(f32::to_bits)
            && self.clip.map(f32::to_bits) == o.clip.map(f32::to_bits)
            && match (self.icon, o.icon) {
                (None, None) => true,
                (Some((a, b, c)), Some((d, e, f))) => a == d && b.to_bits() == e.to_bits() && c.to_bits() == f.to_bits(),
                _ => false,
            }
    }
}

type FontFit = ([u32; 5], u16, Face);
pub struct Texts {
    pub fonts: FontSystem,
    /// 同じ文字列のキャッシュ引きで毎回 String を確保しないよう、文字列をキーにする
    ids: HashMap<String, Vec<(FontFit, usize)>>,
    pub labels: Vec<Label>,
    /// clear() のたびに進める世代番号。GPU 側の文字キャッシュ無効化に使う
    pub rev: u64,
    /// 書体ごとの、文字の大きさに対する上と下の高さ
    tall: [(f32, f32); 2],
}

impl Texts {
    pub fn new() -> Self {
        // PC の書体を全部読むと起動が遅くなるので、使うものだけを読む
        let mut db = fontdb::Database::new();
        for f in ["YuGothR.ttc", "YuGothM.ttc", "YuGothB.ttc", "CascadiaMono.ttf", "seguiemj.ttf", "seguisym.ttf", "segoeui.ttf"] {
            let _ = db.load_font_file(format!("C:/Windows/Fonts/{f}"));
        }
        db.set_sans_serif_family("Yu Gothic UI");
        let mut fonts = FontSystem::new_with_locale_and_db("ja-JP".into(), db);
        let tall = ["Yu Gothic UI", "Cascadia Mono"].map(|f| {
            let id = fonts.db().query(&fontdb::Query { families: &[fontdb::Family::Name(f)], weight: fontdb::Weight(400), ..Default::default() });
            id.and_then(|id| fonts.get_font(id, fontdb::Weight(400))).map_or((1.08, 0.25), |f| {
                let m = f.as_swash().metrics(&[]);
                (m.ascent / m.units_per_em as f32, m.descent / m.units_per_em as f32)
            })
        });
        Self { fonts, ids: HashMap::new(), labels: Vec::new(), rev: 1, tall }
    }

    /// line-height: normal のときの1行の高さ（CSS の px）。ブラウザは上と下を別々に丸めてから足す
    pub fn line(&self, size: f32, face: Face, text: &str) -> f32 {
        let one = |f: usize| ((self.tall[f].0 * size).round(), (self.tall[f].1 * size).round());
        let ui = one(0);
        if face == Face::Ui { return ui.0 + ui.1; }
        let mono = one(1);
        // 等幅の書体に無い字は Yu Gothic UI になる。混ざった行は、高い方に合わせる
        if text.is_ascii() { mono.0 + mono.1 } else if text.chars().any(|c| c.is_ascii() && c != '\n') { ui.0.max(mono.0) + ui.1.max(mono.1) } else { ui.0.max(mono.0) + ui.1.max(mono.1) }
    }

    pub fn get(&mut self, text: &str, st: Font, fit: Fit) -> usize {
        let (kind, wide) = match fit { Fit::Free => (0, 0.0), Fit::Wrap(w, a) => (1 + a as u32 * 4, w), Fit::Dots(w) => (2, w) };
        let ff: FontFit = ([st.size.to_bits(), st.track.to_bits(), st.line.to_bits(), kind, wide.to_bits()], st.weight, st.face);
        if let Some(list) = self.ids.get(text)
            && let Some(&(_, id)) = list.iter().find(|x| x.0 == ff) { return id; }
        let mut buf = Buffer::new(&mut self.fonts, Metrics::new(st.size, st.line.max(1.0)));
        match fit {
            Fit::Free => buf.set_wrap(Wrap::None),
            Fit::Wrap(w, _) => { buf.set_wrap(Wrap::WordOrGlyph); buf.set_size(Some(w), None); }
            Fit::Dots(w) => { buf.set_wrap(Wrap::None); buf.set_ellipsize(Ellipsize::End(EllipsizeHeightLimit::Lines(1))); buf.set_size(Some(w), None); }
        }
        let mut ui = Attrs::new().family(Family::Name("Yu Gothic UI")).weight(Weight(match st.weight { 0..=450 => 400, 451..=649 => 600, _ => 700 }));
        if st.track != 0.0 { ui = ui.letter_spacing(st.track); }
        match st.face {
            Face::Ui => buf.set_text(text, &ui, Shaping::Advanced, None),
            // 等幅の書体に無い字（漢字・かな）は、書体選びに任せず Yu Gothic UI と決めて渡す。今のアプリと同じ組み合わせ
            Face::Mono => {
                let mono = ui.clone().family(Family::Name("Cascadia Mono"));
                let mut spans: Vec<(&str, Attrs)> = Vec::new();
                let mut from = 0;
                for (i, c) in text.char_indices().skip(1) {
                    if thin(c) != text[from..].starts_with(thin) {
                        spans.push((&text[from..i], if thin(c) { ui.clone() } else { mono.clone() }));
                        from = i;
                    }
                }
                spans.push((&text[from..], if text[from..].starts_with(thin) { mono.clone() } else { ui.clone() }));
                buf.set_rich_text(spans, &ui, Shaping::Advanced, None);
            }
        }
        if let Fit::Wrap(_, a @ 1..) = fit { for l in &mut buf.lines { l.set_align(Some(if a == 1 { Align::Center } else { Align::Right })); } }
        buf.shape_until_scroll(&mut self.fonts, false);
        let (mut w, mut n) = (0.0f32, 0);
        for r in buf.layout_runs() { w = w.max(r.line_w); n += 1; }
        self.labels.push(Label { buf, w, h: n.max(1) as f32 * st.line });
        let id = self.labels.len() - 1;
        self.ids.entry(text.to_owned()).or_default().push((ff, id));
        id
    }

    /// 打つたびに変わる文字が溜まり続けないように、画面の大きさが変わったときと、多くなりすぎたときに捨てる
    pub fn clear(&mut self) { self.ids.clear(); self.labels.clear(); self.rev += 1; }
    pub fn len(&self) -> usize { self.labels.len() }
}

impl Label {
    /// 文字の中の位置（バイト）が、左から何点の所にあるか
    pub fn x_at(&self, at: usize) -> f32 {
        for run in self.buf.layout_runs() {
            for g in run.glyphs {
                if at < g.end {
                    let t = (at.saturating_sub(g.start)) as f32 / (g.end - g.start).max(1) as f32;
                    return g.x + g.w * t;
                }
            }
        }
        self.w
    }
    /// 左から x 点の所に、いちばん近い文字の切れ目
    pub fn at_x(&self, x: f32) -> usize {
        self.buf.hit(x, self.h * 0.5).map_or(0, |c| c.index)
    }
}

pub fn color(c: [f32; 4]) -> Color { let b = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8; Color::rgba(b(c[0]), b(c[1]), b(c[2]), b(c[3])) }
/// 等幅の書体で描く字か。パスワードの丸も等幅の書体にある
fn thin(c: char) -> bool { c.is_ascii() || c == '•' }
