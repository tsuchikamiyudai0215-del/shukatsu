//! 就活ボードの Windows 版（試作）。窓を開き、マウスとキーと日本語変換を受けて、core へ渡す。
//!
//!   cargo run --release                     窓を開く（データは %LOCALAPPDATA%\shukatsu-win。環境変数 SHUKATSU_DATA で変えられる）
//!   cargo run --release -- --tray           窓を出さずに、右下のアイコンだけで始める（「Windows と一緒に始める」で使う）
//!   cargo run --release -- --demo           作り物の会社で開く（何も保存しない）
//!   cargo run --release -- --run 手順…      窓を開かずに、作り物の画面を操作して書き出す（手順は bench/act.rs にある。- と書くと、1行ずつ受け取りながら動く）
//!   cargo run --release -- --bench          窓を開かずに、1コマを描く時間を測る
//!   cargo run --release -- --live           いちばん細かい画面いっぱいに開いて、出たコマの間隔を測って閉じる
//! 使う GPU は、環境変数 WIN_GPU=high / low で選べる。
//! 環境変数 SHUKATSU_DEV=http://localhost:8788/v2/ を付けると、手元（localhost）のサーバーとだけ通信する。
//! --demo と --run などの試しは、付けなくても手元としか通信しない。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod app;
mod bench;
mod core;
mod crypt;
mod css;
mod desk;
mod field;
mod files;
mod gfx;
mod glass;
mod gpu;
mod js;
mod layout;
mod net;
mod page;
mod paint;
mod picture;
mod place;
mod store;
mod text;
mod tree;

use std::time::Instant;

fn main() {
    let began = Instant::now();
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("--run") => bench::play(&args[2..]),
        Some("--bench") => bench::measure(),
        mode => app::start(mode, began),
    }
}
