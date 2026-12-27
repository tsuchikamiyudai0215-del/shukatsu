//! 印（SVG）と画像を、番号で引ける絵にする係。
use super::Page;
use std::sync::Arc;

impl Page {
    /// 要素の SVG を、絵の番号にする。白で描くものと、文字の色で描くものがある
    pub fn icon(&mut self, id: u32, turn: f32) -> (u16, bool) {
        let turn = (turn / 6.0).round() * 6.0;
        // 線を動かしている間は、毎回その時の形の絵にする
        let live = !self.anims.is_empty() && self.tree.get(id).is_some_and(|n| n.kids.iter().any(|&k| self.anims.contains_key(&(k, 0))));
        if turn == 0.0 && !live && let Some(&i) = self.icon_of.get(&id) { return i; }
        let mut s = String::new();
        self.svg(id, true, turn, &mut s);
        let tinted = s.contains("currentColor");
        let s = s.replace("currentColor", "#fff");
        let n = self.art.icons.len() as u16;
        let i = *self.icon_ids.entry(s.clone()).or_insert(n);
        if i == n { self.art.icons.push(s); }
        if turn == 0.0 && !live { self.icon_of.insert(id, (i, tinted)); }
        (i, tinted)
    }
    /// 右下の角だけの線で作った「開く印」。回した形の絵にする
    pub fn chevron(&mut self, turn: f32) -> u16 {
        let turn = (turn / 5.0).round() * 5.0;
        let s = format!("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 18 18\"><g transform=\"rotate({turn} 9 9)\"><path d=\"M12.5 4.5v8h-8\" fill=\"none\" stroke=\"#fff\" stroke-width=\"2\"/></g></svg>");
        let n = self.art.icons.len() as u16;
        let i = *self.icon_ids.entry(s.clone()).or_insert(n);
        if i == n { self.art.icons.push(s); }
        i
    }
    /// 読めた画像を、番号で引けるようにする
    pub fn picture(&mut self, url: String, i: image::RgbaImage) {
        let n = self.art.pics.len() as u16;
        if let std::collections::hash_map::Entry::Vacant(e) = self.pic_ids.entry(url) { e.insert(n); self.art.pics.push(Arc::new(i)); self.scene_dirty = true; }
    }
    /// QR の絵を、描く大きさちょうどの画像にする
    pub fn code(&mut self, id: u32, w: u32, h: u32) -> Option<u16> {
        let mut s = String::new();
        self.svg(id, true, 0.0, &mut s);
        let key = format!("{w}x{h} {s}");
        if !self.pic_ids.contains_key(&key) {
            let t = resvg::usvg::Tree::from_str(&s, &Default::default(), &Default::default()).ok()?;
            let i = crate::picture::raster(&t, w, h)?;
            self.picture(key.clone(), i);
        }
        self.pic_ids.get(&key).copied()
    }
    fn svg(&mut self, id: u32, top: bool, turn: f32, out: &mut String) {
        let Some(n) = self.tree.get(id) else { return };
        if n.text.is_some() { return; }
        out.push('<');
        out.push_str(&n.name);
        if top { out.push_str(" xmlns=\"http://www.w3.org/2000/svg\""); }
        for (_, k) in n.attrs.iter().enumerate() {
            let name = crate::tree::name_of(k.0);
            if matches!(name.as_str(), "class" | "style") || name.starts_with("aria") { continue; }
            out.push_str(&format!(" {name}=\"{}\"", k.1.replace('"', "&quot;")));
        }
        out.push('>');
        let kids = n.kids.clone();
        let view: Vec<f32> = n.attr("viewBox").map(|v| v.split_whitespace().filter_map(|x| x.parse().ok()).collect()).unwrap_or_default();
        if turn != 0.0 && view.len() == 4 { out.push_str(&format!("<g transform=\"rotate({turn} {} {})\">", view[2] * 0.5, view[3] * 0.5)); }
        for k in kids {
            let bare = self.css.bare.clone();
            let (mut opacity, mut dash) = self.css.style(&self.tree, k, 0, &bare).map_or((1.0, [0.0; 2]), |s| (s.opacity, s.dash));
            if let Some(l) = self.look(k, 0) { (opacity, dash[1]) = (l.opacity, l.dash); }
            // 途中の形の絵が増えすぎないように、濃さは 10、線は 24 くらいの段にそろえる
            (opacity, dash[1]) = ((opacity * 10.0).round() / 10.0, dash[1].round());
            // CSS で消してある線（決まる前のチェックなど）は描かない
            if opacity <= 0.0 { continue; }
            let part = opacity < 1.0 || dash[1] != 0.0;
            if part { out.push_str(&format!("<g opacity=\"{opacity}\"")); }
            if part && dash[1] != 0.0 { out.push_str(&format!(" stroke-dasharray=\"{0}\" stroke-dashoffset=\"{1}\"", dash[0], dash[1])); }
            if part { out.push('>'); }
            self.svg(k, false, 0.0, out);
            if part { out.push_str("</g>"); }
        }
        if turn != 0.0 && view.len() == 4 { out.push_str("</g>"); }
        out.push_str(&format!("</{}>", self.tree.get(id).unwrap().name));
    }
}
