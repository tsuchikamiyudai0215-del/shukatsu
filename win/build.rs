//! アプリの印（app.ico）を exe に埋め込む。ファイルの一覧やタスクバーに留めたときの印は、exe の中から読まれる。
//! 外の道具（rc.exe）が無くても組み立てられるように、リンカーが読める形（.res）を自分で書く。
use std::path::Path;

fn part(out: &mut Vec<u8>, kind: u16, id: u16, body: &[u8]) {
    out.extend((body.len() as u32).to_le_bytes());
    out.extend(32u32.to_le_bytes());
    for v in [0xFFFF, kind, 0xFFFF, id] { out.extend(u16::to_le_bytes(v)); }
    out.extend([0; 4]);
    for v in [0x1030u16, 0] { out.extend(v.to_le_bytes()); }
    out.extend([0; 8]);
    out.extend(body);
    while !out.len().is_multiple_of(4) { out.push(0); }
}

fn main() {
    println!("cargo:rerun-if-changed=app.ico");
    println!("cargo:rerun-if-changed=build.rs");
    let ico = std::fs::read("app.ico").expect("app.ico を読めません");
    let n = u16::from_le_bytes([ico[4], ico[5]]) as usize;
    let mut out = Vec::new();
    part(&mut out, 0, 0, &[]);
    // .ico の目次は中身の置き場所を、.res の目次は中身の番号を持つ。違うのはそこだけ
    let mut list = ico[..6].to_vec();
    for i in 0..n {
        let e = &ico[6 + i * 16..22 + i * 16];
        let at = |k: usize| u32::from_le_bytes(e[k..k + 4].try_into().unwrap()) as usize;
        part(&mut out, 3, i as u16 + 1, &ico[at(12)..at(12) + at(8)]);
        list.extend(&e[..12]);
        list.extend((i as u16 + 1).to_le_bytes());
    }
    part(&mut out, 14, 1, &list);
    let to = Path::new(&std::env::var("OUT_DIR").unwrap()).join("app.res");
    std::fs::write(&to, out).unwrap();
    println!("cargo:rustc-link-arg-bins={}", to.display());
}
