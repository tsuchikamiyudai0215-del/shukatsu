//! 会社のロゴなどの画像を読む。読んだものは端末に取っておき、開くたびに相手のサイトへ聞きに行かない。
use image::RgbaImage;
use image::{DynamicImage, ImageDecoder};
use resvg::{tiny_skia, usvg};
use std::io::Cursor;
use std::path::Path;
use std::time::Duration;

/// 取っておいた画像を使い続ける長さ
const KEEP: Duration = Duration::from_secs(30 * 86400);
/// 画面に出すのは大きくても 56px の3倍ほど。それより大きい画像は縮めて、メモリを使いすぎないようにする
const SIDE: u32 = 256;

pub fn read(url: &str, cache: Option<&Path>, fetch: impl Fn(&str) -> Option<Vec<u8>>) -> Option<RgbaImage> {
    if url.starts_with("data:") { return decode(&inline(url)?); }
    // 会社のサイトの名前がファイル名に出ないように、ハッシュにする
    let name: String = crate::crypt::sha256(url.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect();
    let file = cache.map(|d| d.join(name + ".img"));
    let kept = |any: bool| {
        let f = file.as_ref()?;
        let age = std::fs::metadata(f).ok()?.modified().ok()?.elapsed().unwrap_or_default();
        if any || age < KEEP { decode(&std::fs::read(f).ok()?) } else { None }
    };
    if let Some(i) = kept(false) { return Some(i); }
    // 読み直せないときは、古くても取ってある方を出す
    let Some((raw, i)) = fetch(url).and_then(|raw| { let i = decode(&raw)?; Some((raw, i)) }) else { return kept(true) };
    if let Some(f) = &file && let Some(d) = f.parent() && std::fs::create_dir_all(d).is_ok() {
        // 途中までのファイルを読まないように、書き終えてから名前を付ける
        let tmp = f.with_extension(format!("{:?}.tmp", std::thread::current().id()).replace(['(', ')'], ""));
        if std::fs::write(&tmp, raw).is_ok() { let _ = std::fs::rename(tmp, f); }
    }
    Some(i)
}

/// data: の URL の中身
fn inline(url: &str) -> Option<Vec<u8>> {
    let (head, body) = url.split_once(',')?;
    let raw = unescape(body);
    if !head.ends_with(";base64") { return Some(raw); }
    let (mut out, mut n, mut bits) = (Vec::with_capacity(raw.len() * 3 / 4), 0u32, 0);
    for c in raw {
        let v = match c { b'A'..=b'Z' => c - b'A', b'a'..=b'z' => c - b'a' + 26, b'0'..=b'9' => c - b'0' + 52, b'+' => 62, b'/' => 63, b'=' | b' ' | b'\n' | b'\r' => continue, _ => return None };
        n = n << 6 | v as u32;
        bits += 6;
        if bits >= 8 { bits -= 8; out.push((n >> bits) as u8); n &= (1 << bits) - 1; }
    }
    Some(out)
}
fn unescape(s: &str) -> Vec<u8> {
    let (b, mut out, mut i) = (s.as_bytes(), Vec::with_capacity(s.len()), 0);
    while i < b.len() {
        if b[i] == b'%' && let Some(v) = b.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok()) { out.push(v); i += 3; } else { out.push(b[i]); i += 1; }
    }
    out
}

/// 読めない・大きすぎるものは None。中身はよそのサイトが決めるので、広げたあとの大きさにも上限を付ける
fn decode(raw: &[u8]) -> Option<RgbaImage> {
    let i = open(raw)?;
    Some(if i.width().max(i.height()) > SIDE { i.resize(SIDE, SIDE, image::imageops::FilterType::CatmullRom) } else { i }.into_rgba8())
}
fn open(raw: &[u8]) -> Option<DynamicImage> {
    let Ok(mut r) = image::ImageReader::new(Cursor::new(raw)).with_guessed_format() else { return None };
    if r.format().is_none() { return svg(raw).map(Into::into); }
    let mut most = image::Limits::default();
    (most.max_image_width, most.max_image_height, most.max_alloc) = (Some(6000), Some(6000), Some(160 << 20));
    r.limits(most);
    // スマホで撮った写真は、向きが別に書いてあることがある。ブラウザと同じく、その向きに直して読む
    let mut d = r.into_decoder().ok()?;
    let turn = d.orientation().ok();
    let mut i = DynamicImage::from_decoder(d).ok()?;
    if let Some(t) = turn { i.apply_orientation(t); }
    Some(i)
}
/// 選んだ画像を、w×h の透明な地の at（左・上・幅・高さ）に縮めて置き、PNG の data: にする
pub fn thumb(url: &str, (w, h): (u32, u32), at: &[f64]) -> Option<String> {
    let &[x, y, iw, ih] = at else { return None };
    if w.max(h) > 1024 || iw < 1.0 || ih < 1.0 || iw.max(ih) > 1024.0 { return None; }
    let i = open(&inline(url)?)?.resize_exact(iw as u32, ih as u32, image::imageops::FilterType::CatmullRom).into_rgba8();
    let mut out = RgbaImage::new(w, h);
    image::imageops::overlay(&mut out, &i, x as i64, y as i64);
    let mut png = Vec::new();
    out.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png).ok()?;
    Some(format!("data:image/png;base64,{}", base64(&png)))
}
pub fn base64(b: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(b.len().div_ceil(3) * 4);
    for c in b.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for k in 0..4 { out.push(if k <= c.len() { ABC[(n >> (18 - 6 * k) & 63) as usize] as char } else { '=' }); }
    }
    out
}
fn svg(raw: &[u8]) -> Option<RgbaImage> {
    let text = std::str::from_utf8(raw).ok()?;
    if !text.contains("<svg") { return None; }
    // SVG の中から、端末のファイルやほかの画像を読ませない
    let none = usvg::ImageHrefResolver { resolve_data: Box::new(|_, _, _, _| None), resolve_string: Box::new(|_, _, _| None) };
    let t = usvg::Tree::from_str(text, &Default::default(), &usvg::Resolvers { image_href: none }).ok()?;
    let (w, h) = (t.size().width(), t.size().height());
    let k = SIDE as f32 / w.max(h);
    raster(&t, ((w * k).round() as u32).max(1), ((h * k).round() as u32).max(1))
}
/// 絵を決まった大きさの画像にする
pub fn raster(t: &usvg::Tree, w: u32, h: u32) -> Option<RgbaImage> {
    let mut map = tiny_skia::Pixmap::new(w, h)?;
    resvg::render(t, tiny_skia::Transform::from_scale(w as f32 / t.size().width(), h as f32 / t.size().height()), &mut map.as_mut());
    RgbaImage::from_raw(w, h, map.pixels().iter().flat_map(|p| { let c = p.demultiply(); [c.red(), c.green(), c.blue(), c.alpha()] }).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn 画像を読んで取っておく() {
        let mut png = Vec::new();
        RgbaImage::from_pixel(600, 300, image::Rgba([10, 20, 30, 255])).write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        let d = std::env::temp_dir().join(format!("shukatsu-win-test-pic-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let a = read("https://example.com/a.png", Some(&d), |_| Some(png.clone())).unwrap();
        assert_eq!((a.dimensions(), a.get_pixel(5, 5).0), ((256, 128), [10, 20, 30, 255]));
        // 2回目は取りに行かない
        assert!(read("https://example.com/a.png", Some(&d), |_| panic!("取りに行った")).is_some());
        // 壊れたものは取っておかない
        assert!(read("https://example.com/b.png", Some(&d), |_| Some(b"<html>404".to_vec())).is_none());
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1);
        std::fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn data_の画像と_svg_を読む() {
        let none = |_: &str| None;
        let i = read("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10'%3E%3Crect width='10' height='10' fill='%23f00'/%3E%3Cimage href='C:/Windows/x.png' width='9' height='9'/%3E%3C/svg%3E", None, none).unwrap();
        assert_eq!((i.dimensions(), i.get_pixel(100, 100).0), ((256, 256), [255, 0, 0, 255]));
        // 1×1 の赤い点（PNG）
        let i = read("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", None, none);
        assert_eq!(i.unwrap().dimensions(), (1, 1));
        assert!(read("data:image/png;base64,!!", None, none).is_none());
        // 横長の画像を、96px の四角の真ん中に縮めて置く
        let mut png = Vec::new();
        RgbaImage::from_pixel(600, 300, image::Rgba([10, 20, 30, 255])).write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        let t = thumb(&format!("data:image/png;base64,{}", base64(&png)), (96, 96), &[0.0, 24.0, 96.0, 48.0]).unwrap();
        let i = read(&t, None, none).unwrap();
        assert_eq!((i.dimensions(), i.get_pixel(48, 48).0, i.get_pixel(48, 10).0[3]), ((96, 96), [10, 20, 30, 255], 0));
        assert_eq!(["", "a", "ab", "abc"].map(|s| base64(s.as_bytes())), ["", "YQ==", "YWI=", "YWJj"]);
    }
}
