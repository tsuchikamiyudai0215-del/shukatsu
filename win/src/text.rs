//! 文字。組み立てた文字は覚えておき、同じものは使い回す（毎回組み立てると、スクロール中に間に合わなくなるため）。
use glyphon::cosmic_text::fontdb;
use glyphon::{Attrs, Buffer, Color, Family, FontSystem, Metrics, Shaping, Weight, Wrap};
use std::collections::HashMap;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum Face { Ui, Mono }

/// 太さは 400・600・700 だけを使う。Yu Gothic UI に無い太さを頼むと、字ごとに別の書体へ落ちる。
/// track は字の間（文字の大きさに対する割合。CSS の letter-spacing の em と同じ）
#[derive(Clone, Copy)]
pub struct Style { pub size: f32, pub weight: u16, pub face: Face, pub track: f32 }

pub struct Label { pub buf: Buffer, pub w: f32, pub h: f32 }

/// 画面に置く文字1つ分
#[derive(Clone, Copy)]
pub struct Placed { pub id: usize, pub x: f32, pub y: f32, pub scale: f32, pub color: [u8; 4], pub clip: [f32; 4] }

pub struct Texts {
    pub fonts: FontSystem,
    ids: HashMap<(String, u32, u32, u16, Face), usize>,
    pub labels: Vec<Label>,
}

impl Texts {
    pub fn new() -> Self {
        // PC の書体を全部読むと起動が遅くなるので、使うものだけを読む
        let mut db = fontdb::Database::new();
        for f in ["YuGothR.ttc", "YuGothM.ttc", "YuGothB.ttc", "CascadiaMono.ttf", "seguiemj.ttf", "seguisym.ttf", "segoeui.ttf"] {
            let _ = db.load_font_file(format!("C:/Windows/Fonts/{f}"));
        }
        db.set_sans_serif_family("Yu Gothic UI");
        Self { fonts: FontSystem::new_with_locale_and_db("ja-JP".into(), db), ids: HashMap::new(), labels: Vec::new() }
    }

    pub fn get(&mut self, text: &str, st: Style) -> usize {
        let key = (text.to_owned(), st.size.to_bits(), st.track.to_bits(), st.weight, st.face);
        if let Some(&id) = self.ids.get(&key) { return id; }
        let h = (st.size * 1.35).round();
        let mut buf = Buffer::new(&mut self.fonts, Metrics::new(st.size, h));
        buf.set_wrap(Wrap::None);
        let mut ui = Attrs::new().family(Family::Name("Yu Gothic UI")).weight(Weight(st.weight));
        if st.track != 0.0 { ui = ui.letter_spacing(st.track); }
        match st.face {
            Face::Ui => buf.set_text(text, &ui, Shaping::Advanced, None),
            // 等幅の書体に無い字（漢字・かな）は、書体選びに任せず Yu Gothic UI と決めて渡す。今のアプリと同じ組み合わせ
            Face::Mono => {
                let mono = ui.clone().family(Family::Name("Cascadia Mono"));
                let mut spans: Vec<(&str, Attrs)> = Vec::new();
                let mut from = 0;
                for (i, c) in text.char_indices().skip(1) {
                    if c.is_ascii() != text[from..].starts_with(|c: char| c.is_ascii()) {
                        spans.push((&text[from..i], if c.is_ascii() { ui.clone() } else { mono.clone() }));
                        from = i;
                    }
                }
                spans.push((&text[from..], if text[from..].starts_with(|c: char| c.is_ascii()) { mono.clone() } else { ui.clone() }));
                buf.set_rich_text(spans, &ui, Shaping::Advanced, None);
            }
        }
        buf.shape_until_scroll(&mut self.fonts, false);
        let w = buf.layout_runs().map(|r| r.line_w).fold(0.0, f32::max);
        self.labels.push(Label { buf, w, h });
        let id = self.labels.len() - 1;
        self.ids.insert(key, id);
        id
    }

    /// 打つたびに変わる文字が溜まり続けないように、画面の大きさが変わったときと、多くなりすぎたときに捨てる
    pub fn clear(&mut self) { self.ids.clear(); self.labels.clear(); }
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

pub fn color(c: [u8; 4]) -> Color { Color::rgba(c[0], c[1], c[2], c[3]) }
