//! 文字。組み立てた文字は覚えておき、同じものは使い回す（毎回組み立てると、スクロール中に間に合わなくなるため）。
use glyphon::cosmic_text::{Font as Letters, fontdb};
use glyphon::cosmic_text::{Align, Ellipsize, EllipsizeHeightLimit};
use glyphon::{Attrs, Buffer, Color, Family, FontSystem, Metrics, Shaping, Weight, Wrap};
use std::collections::HashMap;
use std::sync::Arc;

/// 英数字の書体。iPhone の SF は配れない決まりなので、形のいちばん近い Inter をアプリに入れて持ち歩く（使用許諾は font/OFL.txt）
const LATIN: &[u8] = include_bytes!("../font/Inter.ttf");

/// track は字の間（文字の大きさに対する割合。CSS の letter-spacing の em と同じ）。line は1行の高さ。どれも画面の点の単位
#[derive(Clone, Copy)]
pub struct Font { pub size: f32, pub weight: u16, pub track: f32, pub line: f32 }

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

type FontFit = ([u32; 5], u16);
pub struct Texts {
    pub fonts: FontSystem,
    /// 同じ文字列のキャッシュ引きで毎回 String を確保しないよう、文字列をキーにする
    ids: HashMap<String, Vec<(FontFit, usize)>>,
    pub labels: Vec<Label>,
    /// clear() のたびに進める世代番号。GPU 側の文字キャッシュ無効化に使う
    pub rev: u64,
    /// 文字の大きさに対する、上と下の高さ。どの書体の字も同じ
    tall: (f32, f32),
    latin: Arc<Letters>,
    /// 日本語の書体の名前と、どの太さでも出せるか
    kana: (&'static str, bool),
}

impl Texts {
    pub fn new() -> Self {
        // PC の書体を全部読むと起動が遅くなるので、使うものだけを読む
        let tall = tall_of(LATIN);
        let mut db = fontdb::Database::new();
        db.load_font_source(fontdb::Source::Binary(Arc::new(LATIN)));
        let mut read = |f: &str| level(&format!("C:/Windows/Fonts/{f}"), tall).map(|d| db.load_font_source(fontdb::Source::Binary(Arc::new(d)))).is_some();
        // Noto は古い Windows には付いていない。そのときは Yu Gothic UI で描く
        let vary = read("NotoSansJP-VF.ttf");
        if !vary { for f in ["YuGothR.ttc", "YuGothM.ttc", "YuGothB.ttc"] { read(f); } }
        for f in ["seguiemj.ttf", "seguisym.ttf", "segoeui.ttf"] { read(f); }
        db.set_sans_serif_family("Inter");
        let mut fonts = FontSystem::new_with_locale_and_db("ja-JP".into(), db);
        let id = fonts.db().query(&fontdb::Query { families: &[fontdb::Family::Name("Inter")], ..Default::default() });
        let latin = id.and_then(|id| fonts.get_font(id, Weight(400))).expect("英数字の書体を読めません");
        Self { fonts, ids: HashMap::new(), labels: Vec::new(), rev: 1, tall, latin, kana: if vary { ("Noto Sans JP", true) } else { ("Yu Gothic UI", false) } }
    }

    /// line-height: normal のときの1行の高さ（CSS の px）。ブラウザは上と下を別々に丸めてから足す
    pub fn line(&self, size: f32) -> f32 { (self.tall.0 * size).round() + (self.tall.1 * size).round() }
    /// 行の真ん中から字の足もとまで（文字の大きさに対する割合）
    pub fn foot(&self) -> f32 { (self.tall.0 - self.tall.1) * 0.5 }

    pub fn get(&mut self, text: &str, st: Font, fit: Fit) -> usize {
        let (kind, wide) = match fit { Fit::Free => (0, 0.0), Fit::Wrap(w, a) => (1 + a as u32 * 4, w), Fit::Dots(w) => (2, w) };
        let ff: FontFit = ([st.size.to_bits(), st.track.to_bits(), st.line.to_bits(), kind, wide.to_bits()], st.weight);
        if let Some(list) = self.ids.get(text)
            && let Some(&(_, id)) = list.iter().find(|x| x.0 == ff) { return id; }
        let mut buf = Buffer::new(&mut self.fonts, Metrics::new(st.size, st.line.max(1.0)));
        match fit {
            Fit::Free => buf.set_wrap(Wrap::None),
            Fit::Wrap(w, _) => { buf.set_wrap(Wrap::WordOrGlyph); buf.set_size(Some(w), None); }
            Fit::Dots(w) => { buf.set_wrap(Wrap::None); buf.set_ellipsize(Ellipsize::End(EllipsizeHeightLimit::Lines(1))); buf.set_size(Some(w), None); }
        }
        let mut latin = Attrs::new().family(Family::Name("Inter")).weight(Weight(st.weight));
        if st.track != 0.0 { latin = latin.letter_spacing(st.track); }
        // Yu Gothic UI に無い太さを頼むと、字ごとに別の書体へ落ちる
        let heavy = if self.kana.1 { st.weight } else { match st.weight { 0..=450 => 400, 451..=649 => 600, _ => 700 } };
        let kana = latin.clone().family(Family::Name(self.kana.0)).weight(Weight(heavy));
        // どの字をどちらで描くかは、書体選びに任せず決めて渡す。Inter にある字は Inter、無い字（漢字・かな）は日本語の書体
        let map = self.latin.as_swash().charmap();
        let mine = |c: char| c.is_ascii() || map.map(c) != 0;
        let mut spans: Vec<(&str, Attrs)> = Vec::new();
        let mut from = 0;
        let mut now = text.chars().next().is_none_or(mine);
        let pick = |l: bool| if l { latin.clone() } else { kana.clone() };
        for (i, c) in text.char_indices().skip(1) {
            if !clings(c) && mine(c) != now {
                spans.push((&text[from..i], pick(now)));
                (from, now) = (i, !now);
            }
        }
        spans.push((&text[from..], pick(now)));
        buf.set_rich_text(spans, &latin, Shaping::Advanced, None);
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
/// 前の字にくっついて形を変える印（絵文字のつなぎ・濁点など）。書体を分けると、1つの字にまとまらなくなる
fn clings(c: char) -> bool { matches!(c, '\u{300}'..='\u{36f}' | '\u{200b}'..='\u{200f}' | '\u{20e3}' | '\u{fe00}'..='\u{fe0f}') }

/// 書体のファイルの中の、上と下の高さが書いてある場所（hhea）と、1文字の細かさ。1つのファイルに何本か入っていることもある
fn heads(d: &[u8]) -> Vec<(usize, f32)> {
    let n16 = |o: usize| u16::from_be_bytes([d[o], d[o + 1]]) as usize;
    let n32 = |o: usize| n16(o) << 16 | n16(o + 2);
    let tops = if d.starts_with(b"ttcf") { (0..n32(8)).map(|i| n32(12 + i * 4)).collect() } else { vec![0] };
    tops.into_iter().filter_map(|t| {
        let at = |tag: &[u8]| (0..n16(t + 4)).map(|i| t + 12 + i * 16).find(|&p| d[p..].starts_with(tag)).map(|p| n32(p + 8));
        Some((at(b"hhea")?, n16(at(b"head")? + 18) as f32))
    }).collect()
}
fn tall_of(d: &[u8]) -> (f32, f32) {
    let (h, unit) = heads(d)[0];
    let n = |o: usize| i16::from_be_bytes([d[o], d[o + 1]]) as f32 / unit;
    (n(h + 4), -n(h + 6))
}
/// 日本語の書体を、上と下の高さだけ英数字に合わせて読む。
/// 高さが違うままだと、字の足もとが行ごとにずれて、数字と日本語が並ぶ所ががたつく。
/// ファイルは書き換えない（変えた所だけが、このアプリの中の控えになる）
fn level(path: &str, tall: (f32, f32)) -> Option<memmap2::MmapMut> {
    let file = std::fs::File::open(path).ok()?;
    // SAFETY: Windows に付いている書体は、動いているあいだに中身が変わらない
    let mut d = unsafe { memmap2::MmapOptions::new().map_copy(&file) }.ok()?;
    for (h, unit) in heads(&d) {
        d[h + 4..h + 6].copy_from_slice(&((tall.0 * unit).round() as i16).to_be_bytes());
        d[h + 6..h + 8].copy_from_slice(&((-tall.1 * unit).round() as i16).to_be_bytes());
    }
    Some(d)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn font(size: f32, weight: u16) -> Font { Font { size, weight, track: 0.0, line: size * 1.6 } }

    #[test]
    fn 英数字は_inter_日本語は_noto_で描く() {
        let mut t = Texts::new();
        for w in [400, 500, 600, 700] {
            let i = t.get("ES 12/29(火) 10:00 • サンプル", font(14.0, w), Fit::Free);
            let line = t.labels[i].buf.lines[0].text().to_owned();
            for r in t.labels[i].buf.layout_runs() {
                for g in r.glyphs {
                    let face = t.fonts.db().face(g.font_id).unwrap().families[0].0.clone();
                    let c = &line[g.start..g.end];
                    assert_eq!(face, if c.is_ascii() || c == "•" { "Inter" } else { t.kana.0 }, "{c} {w}");
                    assert_ne!(g.glyph_id, 0, "{c} の形がありません");
                    assert_eq!(g.font_weight.0, w, "{c}");
                }
            }
        }
    }

    #[test]
    fn 英数字だけの行も日本語だけの行も足もとの高さは同じ() {
        let mut t = Texts::new();
        for w in [400, 600, 700] {
            for s in ["12:00", "予定", "予定 12", "ダミー電機 ABC"] {
                let i = t.get(s, font(40.0, w), Fit::Free);
                let y = t.labels[i].buf.layout_runs().next().unwrap().line_y;
                assert!((y - (32.0 + t.foot() * 40.0)).abs() < 0.1, "{s} {w} {y}");
            }
        }
        // Noto が無い PC で代わりに使う書体も、同じ高さで読める
        let d = level("C:/Windows/Fonts/YuGothB.ttc", t.tall).unwrap();
        assert!((tall_of(&d).0 - t.tall.0).abs() < 0.001 && heads(&d).len() > 1);
    }

    #[test]
    fn 残りの秒は_どの数字でも取ってある幅に収まる() {
        let mut t = Texts::new();
        let css = include_str!("win.css");
        let room: f32 = css.split(".cd b[data-u=s]{min-width:").nth(1).and_then(|c| c.split("em").next()).and_then(|n| n.parse().ok()).unwrap();
        let widest = (0..60).map(|n| { let i = t.get(&format!("{n:02}"), Font { track: -0.045, ..font(100.0, 600) }, Fit::Free); t.labels[i].w }).fold(0.0, f32::max);
        assert!(widest <= room * 100.0 && widest > room * 100.0 - 1.0, "いちばん広い2桁は {widest}");
    }
}
