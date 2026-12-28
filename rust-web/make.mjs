/*
 * win/ と v2/ の写しに、ブラウザ用の差し替えを重ねて組み立てる。元のファイルには書き込まない。
 *   node make.mjs <wasm-bindgen.exe の場所> [組み立ての置き場]
 * 写しの直しは「この文がちょうど1か所ある」と確かめてから当てる。元が変わって当たらなくなったら、黙って進まずに止まる。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const at = (...p) => path.join(HERE, ...p);
const [tool = 'wasm-bindgen', target = at('target')] = process.argv.slice(2);
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); if (!fs.existsSync(p) || read(p) !== s) fs.writeFileSync(p, s); };
const fix = (name, s, list) => list.reduce((t, [a, b]) => {
  const n = t.split(a).length - 1;
  if (n !== 1) throw new Error(`${name}：「${a.slice(0, 60)}」が ${n} か所ある`);
  return t.replace(a, () => b);
}, s);
const cut = (name, s, from, to) => { const a = s.indexOf(from), b = to ? s.indexOf(to, a) : s.length; if (a < 0 || b < 0) throw new Error(`${name}：「${from.slice(0, 50)}」が無い`); return s.slice(0, a) + s.slice(b); };

// ---------- Rust ----------
const PARTS = ['css', 'css.rs', 'field.rs', 'gfx', 'gfx.rs', 'glass', 'layout', 'layout.rs', 'page', 'page.rs', 'paint', 'paint.rs', 'picture.wgsl', 'shape.wgsl', 'tree.rs'];
const FIX = {
  'gfx.rs': (s, n) => fix(n, s, [['mod shot;\n', ''], ['TextureFormat::Bgra8Unorm', 'TextureFormat::Rgba8Unorm']]),
  'gfx/setup.rs': (s, n) => fix(n, s, [
    ['pub fn new(adapter: &Adapter)', 'pub async fn new(adapter: &Adapter)'],
    ['Limits::default().using_resolution', 'Limits::downlevel_webgl2_defaults().using_resolution'],
    ['        limits.max_non_sampler_bindings = 8192;\n', ''],
    ['pollster::block_on(adapter.request_device(&DeviceDescriptor {', 'adapter.request_device(&DeviceDescriptor {'],
    ['            ..Default::default()\n        }))?;', '            ..Default::default()\n        }).await?;'],
    ['let mut limits', 'let limits']
  ]),
  'gfx/shader.rs': (s, n) => {
    s = cut(n, s, '/// WGSL を naga→FXC');
    const a = s.indexOf('let pair = self.passthrough'), b = s.indexOf('}).flatten();', a);
    return s.slice(0, a) + 'let pair: Option<(ShaderModule, ShaderModule)> = None;' + s.slice(b + '}).flatten();'.length);
  },
  'gfx/words.rs': (s, n) => fix(n, s, [
    ['let (id, w, h) = p.icon.unwrap_or_default(); CustomGlyph { id, left: 0.0, top: 0.0, width: w, height: h,',
      'let (id, x, y, w, h) = match p.icon { Some((id, w, h)) => (id, 0.0, 0.0, w, h), None => { let l = &texts.labels[p.id]; let (x, y) = l.pad(); (l.glyph, -x, -y, l.w + x * 2.0, l.h + y * 2.0) } }; CustomGlyph { id, left: x, top: y, width: w, height: h,'],
    ['buffer: if p.icon.is_some() { &*empty } else { &texts.labels[p.id].buf },', 'buffer: &*empty,'],
    ['custom_glyphs: if p.icon.is_some() { std::slice::from_ref(g) } else { &[] },', 'custom_glyphs: std::slice::from_ref(g),'],
    ['let trees = &self.icons;', 'let trees = &self.icons;\n            let mut fonts = std::mem::replace(&mut texts.fonts, glyphon::FontSystem::new_with_locale_and_db(String::new(), glyphon::cosmic_text::fontdb::Database::new()));\n            let (labels, by) = texts.sheet();'],
    ['&mut texts.fonts, &mut self.atlas', '&mut fonts, &mut self.atlas'],
    ['|q| raster(trees, &q))', '|q| match by.get(&q.id) { Some(&i) => Some(RasterizedCustomGlyph { data: labels[i].image(q.scale, q.width, q.height), content_type: ContentType::Mask }), None => raster(trees, &q) })'],
    ['.expect("文字を用意できません");', '.expect("文字を用意できません");\n            texts.fonts = fonts;']
  ]),
  'page.rs': (s, n) => fix(cut(n, s, '#[cfg(test)]\nmod tests {') && n, cut(n, s, '#[cfg(test)]\nmod tests {'), [
    ['mod step;\n', 'mod step;\nmod touch;\n'],
    ['pub fn new(size: (f32, f32), s: f32) -> Self {', 'pub fn new(size: (f32, f32), s: f32, safe: &[f32]) -> Self {'],
    ['Css::new(concat!(include_str!("../../v2/css/app.css"), include_str!("win.css")));',
      'Css::new(&["top", "right", "bottom", "left"].iter().zip(safe).fold(include_str!("app.css").to_owned(), |c, (k, v)| c.replace(&format!("env(safe-area-inset-{k},0px)"), &format!("{v}px")).replace(&format!("env(safe-area-inset-{k})"), &format!("{v}px"))));']
  ])
};
const files = (d) => fs.statSync(d).isDirectory() ? fs.readdirSync(d).flatMap((f) => files(path.join(d, f))) : [d];
const want = new Set();
const gen = (rel, s) => { want.add(path.normalize(at('gen', rel))); put(at('gen', rel), s); };
const WIN = at('../win/src'), V2 = at('../v2');
for (const p of PARTS) for (const f of files(path.join(WIN, p))) {
  const rel = path.relative(WIN, f).replaceAll('\\', '/');
  if (rel === 'gfx/shot.rs' || !/\.(rs|wgsl)$/.test(rel)) continue;
  gen('src/' + rel, FIX[rel] ? FIX[rel](read(f), rel) : read(f));
}
for (const f of files(at('src'))) gen('src/' + path.relative(at('src'), f).replaceAll('\\', '/'), read(f));
gen('src/app.css', read(path.join(V2, 'css/app.css')) + read(path.join(WIN, 'win.css')).replace(/\.cd b\[data-u=s\]\{[^}]*\}/, ''));

// ---------- 画面のコード ----------
/* 使うファイルの一覧は、Windows 版の一覧（bundle.rs）から取る。2か所に書くとずれるため */
const list = [...read(path.join(WIN, 'js/bundle.rs')).match(/const FILES[\s\S]*?\);/)[0].matchAll(/"(js\/[^"]+)"/g)].map((m) => m[1]);
const ours = [...read(path.join(WIN, 'js/bundle.rs')).matchAll(/\("(js\/[^"]+)", include_str/g)].map((m) => m[1]);
const SITE = at('site');
fs.rmSync(path.join(SITE, 'app'), { recursive: true, force: true });
for (const f of list) put(path.join(SITE, 'app', f), read(path.join(V2, f)));
for (const f of ours) put(path.join(SITE, 'app', f), read(at('../win', f)));
put(path.join(SITE, 'app/domain.js'), read(path.join(V2, 'shared/domain.js')) + '\nglobalThis.Domain = Domain;\n');
/* Windows 版には指が無いので、指の知らせ（touch）を足す。板を下へ引いて閉じる動きは、今の iPhone 版のコードがこれを受けて動かす */
const dom = read(at('../win/js/dom.js')).split(/(?<=\n    flush,\r?\n)(?=    pointer\(type)/);
if (dom.length !== 2) throw new Error('dom.js の形が変わったので、指の知らせを足せません');
put(path.join(SITE, 'app/dom.js'), dom.join([
  '    touch(type, id, a) {',
  "      const at = node(id) || doc.documentElement, t = { identifier: 1, clientX: a.x, clientY: a.y, target: at }, on = type === 'touchstart' || type === 'touchmove' ? [t] : [];",
  '      const e = ev(type, { bubbles: true, cancelable: true }, { touches: on, targetTouches: on, changedTouches: [t] });',
  '      at.dispatchEvent(e);',
  '      return e.defaultPrevented;',
  '    },', ''].join('\n')));
const html = read(path.join(V2, 'index.html'));
const body = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
put(path.join(SITE, 'app/body.js'), 'export default ' + JSON.stringify(body.slice(Math.max(0, body.indexOf('<div id="app">'))).split('<script')[0]) + ';\n');

/* ガラスは MIT の作りの移植なので、組み立てた物と一緒に使用許諾も置く */
put(path.join(SITE, 'app/LICENSE-glass.txt'), read(path.join(WIN, 'glass/LICENSE')));

// ---------- 組み立てる ----------
for (const f of files(at('gen'))) if (!want.has(path.normalize(f))) fs.rmSync(f);
/* 組み立てた物には、もとのファイルの場所が書き込まれる。公開する物なので、この PC のフォルダー名（ユーザー名入り）は残さない */
const hide = [[path.resolve(HERE, '..'), '.'], [target, 'target'], [os.homedir(), '~']].map(([a, b]) => `--remap-path-prefix=${path.resolve(a)}=${b}`).join(' ');
execFileSync('cargo', ['build', '--release', '--target', 'wasm32-unknown-unknown', '--target-dir', target, '-j', '8'], { cwd: HERE, stdio: 'inherit', env: { ...process.env, RUSTFLAGS: hide } });
execFileSync(tool, ['--target', 'web', '--no-typescript', '--remove-name-section', '--remove-producers-section', '--out-dir', path.join(SITE, 'app'), '--out-name', 'board', path.join(target, 'wasm32-unknown-unknown/release/shukatsu_try.wasm')], { stdio: 'inherit' });
console.log('できた', (fs.statSync(path.join(SITE, 'app/board_bg.wasm')).size / 1048576).toFixed(2) + ' MB');
