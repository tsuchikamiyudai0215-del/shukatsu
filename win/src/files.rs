//! ファイルを選ぶ窓と、保存する窓（Windows に付いているもの）。
//! 窓を開いているあいだも画面を動かし続けられるように、裏の係（スレッド）で開く。
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::{Arc, Mutex};
use windows_sys::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};
use windows_sys::Win32::UI::Controls::Dialogs::*;

/// 読むファイルの大きさの上限。画面のコードは 5MB か 8MB で断るので、それより少し大きければ足りる
const MOST: u64 = 16 << 20;

/// 選んだファイル。大きすぎるときは、大きさだけを伝えて中身は読まない（画面のコードが理由を出して断る）
pub struct Picked { pub name: String, pub size: u64, pub body: Vec<u8> }
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Saved { Done, Quit, Failed }

#[derive(Clone, Default)]
pub struct Files {
    /// 親になる窓。選んでいるあいだ、後ろの画面を押せなくする
    pub owner: Arc<AtomicIsize>,
    /// 試しのときに、窓を出す代わりに使う答え。None のときだけ本物の窓を出す
    pub script: Option<Arc<Mutex<VecDeque<PathBuf>>>>,
}
impl Files {
    pub fn trial() -> Self { Self { owner: Default::default(), script: Some(Default::default()) } }
    fn choose(&self, save: Option<&str>, json: bool) -> Option<PathBuf> {
        match &self.script { Some(s) => s.lock().unwrap().pop_front(), None => dialog(self.owner.load(Ordering::Relaxed), save, json) }
    }
    pub fn pick(&self, json: bool) -> Option<Picked> { read(&self.choose(None, json)?) }
    pub fn save(&self, name: &str, body: &[u8]) -> Saved {
        match self.choose(Some(name), true) {
            None => Saved::Quit,
            Some(p) => if std::fs::write(p, body).is_ok() { Saved::Done } else { Saved::Failed },
        }
    }
}
fn read(p: &Path) -> Option<Picked> {
    let name = p.file_name()?.to_string_lossy().into_owned();
    // 読めないファイルも「選んだ」ことにして渡す。画面のコードが、読めなかったと知らせる
    let size = std::fs::metadata(p).map_or(0, |m| m.len());
    let body = if size <= MOST { std::fs::read(p).unwrap_or_default() } else { Vec::new() };
    Some(Picked { name, size, body })
}

fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }
fn dialog(owner: isize, save: Option<&str>, json: bool) -> Option<PathBuf> {
    let kinds = wide(if json { "JSON ファイル\0*.json\0すべてのファイル\0*.*\0" } else { "画像\0*.png;*.jpg;*.jpeg;*.gif;*.webp;*.bmp;*.ico;*.svg\0すべてのファイル\0*.*\0" });
    let ext = wide("json");
    // 長い名前の場所でも入るだけ取る（Windows の道の長さの上限）
    let mut path = vec![0u16; 32768];
    if let Some(n) = save { let n = wide(n); path[..n.len()].copy_from_slice(&n); }
    let mut o = OPENFILENAMEW {
        lStructSize: size_of::<OPENFILENAMEW>() as u32, hwndOwner: owner as _, lpstrFilter: kinds.as_ptr(), nFilterIndex: 1, lpstrFile: path.as_mut_ptr(), nMaxFile: path.len() as u32,
        lpstrDefExt: if save.is_some() { ext.as_ptr() } else { null_mut() },
        // NOCHANGEDIR が無いと、選んだフォルダがアプリの作業フォルダになってしまう
        Flags: OFN_EXPLORER | OFN_NOCHANGEDIR | OFN_HIDEREADONLY | if save.is_some() { OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST } else { OFN_FILEMUSTEXIST },
        ..Default::default()
    };
    // SAFETY: 渡す文字は最後に 0 が付き、窓が閉じるまで生きている。この窓は、使うスレッドごとに COM の支度が要る
    let ok = unsafe {
        let com = CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32) >= 0;
        let ok = if save.is_some() { GetSaveFileNameW(&mut o) } else { GetOpenFileNameW(&mut o) } != 0;
        if com { CoUninitialize(); }
        ok
    };
    if !ok { return None; }
    use std::os::windows::ffi::OsStringExt;
    let n = path.iter().position(|c| *c == 0)?;
    Some(std::ffi::OsString::from_wide(&path[..n]).into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn 選んだファイルを読み書きする() {
        let f = std::env::temp_dir().join(format!("shukatsu-win-test-書き出し-{}.json", std::process::id()));
        let d = Files::trial();
        assert!(d.pick(true).is_none() && d.save("a.json", b"x") == Saved::Quit);
        for _ in 0..2 { d.script.as_ref().unwrap().lock().unwrap().push_back(f.clone()); }
        assert_eq!(d.save("a.json", "中身".as_bytes()), Saved::Done);
        let p = d.pick(true).unwrap();
        assert_eq!((p.name, p.size, p.body), (f.file_name().unwrap().to_string_lossy().into_owned(), 6, "中身".as_bytes().to_vec()));
        d.script.as_ref().unwrap().lock().unwrap().push_back(std::env::temp_dir().join("無い場所/a.json"));
        assert_eq!(d.save("a.json", b"x"), Saved::Failed);
        std::fs::remove_file(f).unwrap();
    }
}
