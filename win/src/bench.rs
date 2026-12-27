//! 窓を開かずに画面を動かす係。手順どおりに操作して書き出す（--run）か、1コマを描く時間を測る（--bench）。
//! 手順の1つずつは bench/act.rs にある。
mod act;

use crate::core::{Core, Out};
use crate::gfx::{Gfx, Scene};
use crate::gpu::{adapter, instance};
use crate::net::Wake;
use crate::place::{folder, out};
use crate::store::Store;
use std::time::{Duration, Instant};

/// 書き出す画面の大きさ（点の数）と倍率。環境変数 WIN_SIZE=幅x高さx倍率 で変えられる
fn size() -> ((u32, u32), f32) {
    let v: Vec<f32> = std::env::var("WIN_SIZE").unwrap_or_default().split('x').filter_map(|x| x.parse().ok()).collect();
    if v.len() == 3 { (((v[0] * v[2]) as u32, (v[1] * v[2]) as u32), v[2]) } else { ((2880, 1800), 2.0) }
}
/// --run。書いてある手順を順に行う。- なら、1行ずつ受け取りながら動く
pub fn play(args: &[String]) {
    let (z, s) = size();
    // @ファイル と書くと、1行に1つずつ書いた手順を読む（長い手順は、コマンドの行に入りきらない）
    let steps: Vec<String> = args.iter().flat_map(|a| match a.strip_prefix('@') {
        Some(f) => std::fs::read_to_string(f).expect("手順を読めません").lines().map(str::to_owned).collect(),
        None => vec![a.clone()],
    }).collect();
    let mut b = Bench::new(z, s, 0);
    if args.first().map(String::as_str) == Some("-") { b.run(700); b.listen(); } else { b.script(&steps); }
    b.core.close();
}
/// --bench。いちばん重い動きを続けて、1コマにかかる時間を測る
pub fn measure() {
    let (z, s) = size();
    let mut b = Bench::new(z, s, 43);
    b.run(1200);
    let (mut cpu, mut all, mut moved) = (Vec::new(), Vec::new(), Vec::new());
    for i in 0..1200 {
        let t = Instant::now();
        sweep(&mut b.core, i as f32 / 120.0);
        b.core.step(1.0 / 120.0, 0.0);
        let m = t.elapsed();
        b.draw();
        let c = t.elapsed();
        b.gfx.wait();
        if i >= 120 { moved.push(m.as_secs_f32() * 1000.0); cpu.push(c.as_secs_f32() * 1000.0); all.push(t.elapsed().as_secs_f32() * 1000.0); }
    }
    eprintln!("{} / {}×{}", b.gfx.adapter, z.0, z.1);
    report("うち、動きと並べ直し", &mut moved);
    report("CPU の仕事", &mut cpu);
    report("描き終わるまで（CPU＋GPU）", &mut all);
}

/// 計測用の動き。一覧を上下に送りながら、タブのつまみも左右に動かす（いちばん重い組み合わせ）
pub fn sweep(core: &mut Core, t: f32) {
    use crate::js::Host;
    let mut p = core.page.borrow_mut();
    p.scroll(0, -1.0, ((1.0 - (t * 0.9).cos()) * 2200.0) as f64, false);
    let bar = p.by_id("tabbar");
    p.pose(bar, 0.5 + 0.5 * (t * 2.1).sin());
    p.inside = true;
    p.mouse = (p.size.0 * (0.5 + 0.4 * (t * 1.3).sin()), p.size.1 * 0.5);
}
pub fn report(name: &str, v: &mut [f32]) {
    if v.is_empty() { return; }
    v.sort_by(f32::total_cmp);
    let at = |p: f32| v[((v.len() - 1) as f32 * p) as usize];
    eprintln!("{name}（ms）: 平均 {:.2} / 真ん中 {:.2} / 99% {:.2} / 最大 {:.2} / {} コマ", v.iter().sum::<f32>() / v.len() as f32, at(0.5), at(0.99), at(1.0), v.len());
}

/// 窓の無い画面。手順を1つずつ行う
struct Bench { core: Core, scene: Scene, gfx: Gfx, tex: wgpu::Texture, size: (u32, u32), s: f32 }
impl Bench {
    fn new(size: (u32, u32), s: f32, more: u32) -> Self {
        let gfx = Gfx::new(&adapter(&instance(), None, None)).expect("GPU を使えません");
        let tex = gfx.offscreen(size);
        // SHUKATSU_DATA を決めてあるときは、そこに保存しながら動かす（閉じて開き直しても残るかを確かめるため）
        let store = if std::env::var("SHUKATSU_DATA").is_ok_and(|p| !p.is_empty()) { Store::open(&folder()).expect("データを開けません") } else { Store::memory() };
        // 手元のサーバーとの同期を試すときは、作り物の会社を入れず、はじめて開いた所から始める
        let demo = (store.get("sk2_db").is_none() && std::env::var_os("SHUKATSU_DEV").is_none()).then_some(more);
        // 試しでは、ファイルを選ぶ窓を出さずに、手順の file= で決めた場所を使う
        let out = Out { files: crate::files::Files::trial(), ..out(&Wake::default(), true) };
        Self { core: Core::new((size.0 as f32 / s, size.1 as f32 / s), s, store, demo, out), scene: Scene::default(), gfx, tex, size, s }
    }
    fn run(&mut self, ms: u64) {
        let t = Instant::now();
        let mut last = t;
        loop {
            let now = Instant::now();
            self.core.step((now - last).as_secs_f32().min(0.05), 0.0);
            last = now;
            if t.elapsed().as_millis() as u64 >= ms { break; }
            std::thread::sleep(Duration::from_millis(6));
        }
    }
    /// 決まった刻みで進める。何度やっても同じコマになる
    fn tick(&mut self, ms: u64) {
        for _ in 0..(ms * 120 / 1000).max(1) { self.core.step(1.0 / 120.0, 0.0); std::thread::sleep(Duration::from_millis(7)); }
    }
    fn draw(&mut self) {
        let p = &mut *self.core.page.borrow_mut();
        p.paint(&mut self.scene);
        self.gfx.render(&self.tex.create_view(&Default::default()), self.size, self.s, &self.scene, &mut p.texts, &p.art);
    }
    fn find(&self, sel: &str) -> (f32, f32) {
        use crate::js::Host;
        let id: u32 = self.core.js.ask(&format!("(()=>{{const e=document.querySelector({sel:?});return e?e._id:0}})()")).parse().unwrap_or(0);
        if id == 0 { eprintln!("見つかりません：{sel}"); }
        let mut p = self.core.page.borrow_mut();
        p.reveal(id, false);
        // タブバーや固定のボタンの下に隠れているときは、本人がするのと同じように、押せる所まで送る
        for d in [0.0, 160.0, -320.0, 480.0] {
            if d != 0.0 { p.wheel(id, [0.0, d], true); p.resolve(); }
            let r = p.rect(id);
            let at = ((r[0] + r[2] * 0.5) as f32, (r[1] + r[3] * 0.5) as f32);
            let hit = p.hit(at.0 as f64, at.1 as f64);
            if id == 0 || p.tree.within(hit, id) { return at; }
        }
        eprintln!("ほかの物に隠れています：{sel}");
        let r = p.rect(id);
        ((r[0] + r[2] * 0.5) as f32, (r[1] + r[3] * 0.5) as f32)
    }
}
