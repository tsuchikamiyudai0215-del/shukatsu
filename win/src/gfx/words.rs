//! 文字と印（SVG）を用意する係。間にガラスが入るので、重なりの段ごとに分けて用意する。
use super::{Art, FORMAT, Gfx, Scene, Step};
use crate::text::{Texts, color};
use glyphon::{Buffer as Words, ColorMode, ContentType, CustomGlyph, RasterizeCustomGlyphRequest, RasterizedCustomGlyph, Resolution, SwashCache, TextArea, TextAtlas, TextBounds, TextRenderer, Viewport};
use resvg::{tiny_skia, usvg};
use wgpu::*;

/// 1コマで用意したものの控え
#[derive(Default)]
pub(super) struct Done {
    /// 新しく用意した段・前のまま使った段があったか
    prepared: bool,
    skipped: bool,
    /// 使った段の数
    layers: usize,
}

fn blank() -> Words { Words::new_empty(glyphon::Metrics::new(10.0, 10.0)) }

impl Gfx {
    /// 画面のコードを読み直して番号が振り直されたら、前の絵を捨てる。覚えたままだと、違う絵が出る
    pub(super) fn follow(&mut self, art: &Art) {
        if self.era == art.era { return; }
        if self.era != 0 {
            self.icons.clear();
            self.pics.clear();
            self.layers.truncate(1);
            self.layer_cache.clear();
            self.since_trim = 0;
            self.bg_cache.drop_all();
            self.atlas = TextAtlas::with_color_mode(&self.device, &self.queue, &self.cache, FORMAT, ColorMode::Web);
            let empty = self.empty.get_or_insert_with(blank);
            warm_atlas(&self.device, &self.queue, &mut self.atlas, &mut self.viewport, &mut self.layers[0], &mut self.swash, empty);
        }
        self.era = art.era;
    }
    /// 段ごとに文字を用意する。前のコマと同じ並びの段は、そのまま使う
    pub(super) fn set_words(&mut self, scene: &Scene, texts: &mut Texts, art: &Art, size: (u32, u32)) -> Done {
        let icons = &art.icons;
        let mut done = Done::default();
        self.viewport.update(&self.queue, Resolution { width: size.0, height: size.1 });
        while self.icons.len() < icons.len() { self.icons.push(usvg::Tree::from_str(&icons[self.icons.len()], &Default::default(), &Default::default()).ok()); }
        let empty = self.empty.get_or_insert_with(blank);
        let meta = (size, art.era, texts.rev);
        if meta != self.layer_meta || self.since_trim >= 300 {
            for c in &mut self.layer_cache { c.clear(); }
            self.layer_meta = meta;
        }
        let mut n = 0;
        for st in &scene.steps {
            let (Step::Draw { texts: list, .. } | Step::Lens { texts: list, .. }) = st else { continue };
            if list.is_empty() { continue; }
            if n == self.layers.len() { self.layers.push(TextRenderer::new(&mut self.atlas, &self.device, MultisampleState::default(), None)); }
            if n == self.layer_cache.len() { self.layer_cache.push(Vec::new()); }
            let list = &scene.texts[list.clone()];
            if self.layer_cache[n].len() == list.len() && self.layer_cache[n].iter().zip(list).all(|(a, b)| a.same(b)) {
                done.skipped = true;
                n += 1;
                continue;
            }
            done.prepared = true;
            self.glyph_scratch.clear();
            self.glyph_scratch.extend(list.iter().map(|p| { let (id, w, h) = p.icon.unwrap_or_default(); CustomGlyph { id, left: 0.0, top: 0.0, width: w, height: h, color: None, snap_to_physical_pixel: true, metadata: 0 } }));
            let areas = list.iter().zip(&self.glyph_scratch).map(|(p, g)| TextArea {
                buffer: if p.icon.is_some() { &*empty } else { &texts.labels[p.id].buf },
                left: p.x, top: p.y, scale: p.scale, default_color: color(p.color), custom_glyphs: if p.icon.is_some() { std::slice::from_ref(g) } else { &[] },
                bounds: TextBounds { left: p.clip[0] as i32, top: p.clip[1] as i32, right: p.clip[2] as i32, bottom: p.clip[3] as i32 },
            });
            let trees = &self.icons;
            self.layers[n].prepare_with_custom(&self.device, &self.queue, &mut texts.fonts, &mut self.atlas, &self.viewport, areas, &mut self.swash, |q| raster(trees, &q))
                .expect("文字を用意できません");
            self.layer_cache[n].clear();
            self.layer_cache[n].extend_from_slice(list);
            n += 1;
        }
        done.layers = n;
        done
    }
    /// 描いたあとの片付け
    pub(super) fn tidy_words(&mut self, done: Done) {
        if !done.prepared { return; }
        if done.skipped { self.since_trim += 1; return; }
        // 使われなくなった層に残っている古いキャッシュを無効化してから未使用グリフを解放する
        for c in &mut self.layer_cache[done.layers..] { c.clear(); }
        self.atlas.trim();
        self.since_trim = 0;
    }
}
/// 印を、置く大きさちょうどの濃さの絵にする
fn raster(trees: &[Option<usvg::Tree>], q: &RasterizeCustomGlyphRequest) -> Option<RasterizedCustomGlyph> {
    if q.id == u16::MAX { return Some(RasterizedCustomGlyph { data: vec![0u8; q.width as usize * q.height as usize], content_type: ContentType::Mask }); }
    let mut map = tiny_skia::Pixmap::new(q.width as u32, q.height as u32)?;
    if let Some(Some(t)) = trees.get(q.id as usize) {
        let k = (q.width as f32 / t.size().width()).min(q.height as f32 / t.size().height());
        let (dx, dy) = ((q.width as f32 - t.size().width() * k) * 0.5, (q.height as f32 - t.size().height() * k) * 0.5);
        resvg::render(t, tiny_skia::Transform::from_scale(k, k).post_translate(dx, dy), &mut map.as_mut());
    }
    Some(RasterizedCustomGlyph { data: map.data().chunks_exact(4).map(|p| p[3]).collect(), content_type: ContentType::Mask })
}

/// 空の TextAtlas に幅 1025×高さ 1 のダミー印を 1 回だけ置き、再描画ゼロで 2048×2048 まで広げておく
pub(super) fn warm_atlas(device: &Device, queue: &Queue, atlas: &mut TextAtlas, viewport: &mut Viewport, layer: &mut TextRenderer, swash: &mut SwashCache, empty: &Words) {
    let mut fonts = glyphon::FontSystem::new_with_locale_and_db("ja-JP".into(), glyphon::cosmic_text::fontdb::Database::new());
    viewport.update(queue, Resolution { width: 2048, height: 16 });
    let dummy = CustomGlyph { id: u16::MAX, left: 0.0, top: 0.0, width: 1025.0, height: 1.0, color: None, snap_to_physical_pixel: true, metadata: 0 };
    let area = TextArea { buffer: empty, left: 0.0, top: 0.0, scale: 1.0, default_color: glyphon::Color::rgba(0, 0, 0, 0),
        custom_glyphs: std::slice::from_ref(&dummy), bounds: TextBounds { left: 0, top: 0, right: 2048, bottom: 16 } };
    let _ = layer.prepare_with_custom(device, queue, &mut fonts, atlas, viewport, [area], swash, |q| {
        Some(RasterizedCustomGlyph { data: vec![0u8; q.width as usize * q.height as usize], content_type: ContentType::Mask })
    });
    atlas.trim();
}
