//! データの置き場所と、外とのつながり方を決める係。試しのものが、本物のデータやサーバーに触れないようにする。
use crate::core::Out;
use crate::net::{Site, Wake};

/// 外とのつながり方。trial は、作り物のデータを動かす試し
pub fn out(wake: &Wake, trial: bool) -> Out {
    let dev = std::env::var("SHUKATSU_DEV").ok().filter(|u| !u.is_empty());
    let own = std::env::var("SHUKATSU_DATA").is_ok_and(|p| !p.is_empty());
    // 手元のサーバーの試しで、本物のデータを開いたり送ったりしない
    assert!(dev.is_none() || own || trial, "SHUKATSU_DEV を使うときは、SHUKATSU_DATA で試し用の置き場所も決めてください");
    let site = match dev { Some(u) => Site::dev(&u).expect("SHUKATSU_DEV は http://localhost:〜 の形です"), None if trial => Site::dev("http://localhost:8788/v2/").unwrap(), None => Site::real() };
    Out { site, wake: wake.clone(), cache: (own || !trial).then(|| folder().join("pictures")), files: Default::default() }
}
/// 右下のアイコンや通知の名前。試しのものが本物と混ざらないように、置き場所が違えば名前も分ける
pub fn place() -> crate::desk::Place {
    let dir = folder();
    let own = std::env::var("SHUKATSU_DATA").is_ok_and(|p| !p.is_empty());
    let mark: String = if own { crate::crypt::sha256(dir.to_string_lossy().as_bytes()).iter().take(4).map(|b| format!("{b:02x}")).collect() } else { String::new() };
    crate::desk::Place { name: if own { format!("shukatsu-win-trial-{mark}") } else { "shukatsu-win".into() }, dir }
}
/// 本物のデータの置き場所
pub fn folder() -> std::path::PathBuf {
    if let Ok(p) = std::env::var("SHUKATSU_DATA") && !p.is_empty() { return p.into(); }
    std::path::PathBuf::from(std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into())).join("shukatsu-win")
}
