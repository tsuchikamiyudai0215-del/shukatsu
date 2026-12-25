//! 端末への保存。画面のコードから見ると localStorage で、中身は1つのキーを1つのファイルに置く。
//! 書くのは裏の係（スレッド）。書き終わるのを画面が待つと、保存のたびにコマが落ちるため。
//! 途中で電源が切れても前の中身が残るように、別の名前で書き切ってから入れ替える。
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, mpsc};
use std::thread::JoinHandle;

/// 同期の鍵。これがあれば全部の中身が開くので、この Windows の、このアカウントでしか開けない形に包んで置く
const SECRET: &[&str] = &["sk2_sync_key"];

enum Job { Put(String, String), Del(String) }

pub struct Store {
    map: BTreeMap<String, String>,
    /// 無ければ、端末には何も残さない（試し用）
    tx: Option<mpsc::Sender<Job>>,
    thread: Option<JoinHandle<()>>,
    failed: Arc<AtomicBool>,
    /// 2つ同時に動かないための印。持っているあいだ、ほかの窓は開けない
    _lock: Option<File>,
}

#[derive(Debug)]
pub enum OpenError { Running, Io(std::io::Error) }

fn file(dir: &Path, key: &str) -> PathBuf {
    // キーは画面のコードが決めるので、ファイル名に使えない字はそのまま使わない
    let name: String = key.bytes().map(|b| if b.is_ascii_alphanumeric() || b == b'_' || b == b'-' { (b as char).to_string() } else { format!("%{b:02x}") }).collect();
    dir.join(name + if SECRET.contains(&key) { ".key" } else { ".txt" })
}
fn key(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    let name = name.strip_suffix(".txt").or_else(|| name.strip_suffix(".key"))?;
    let (mut out, b) = (Vec::new(), name.as_bytes());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' { out.push(u8::from_str_radix(name.get(i + 1..i + 3)?, 16).ok()?); i += 3; } else { out.push(b[i]); i += 1; }
    }
    String::from_utf8(out).ok()
}
fn write(dir: &Path, k: &str, v: &str) -> std::io::Result<()> {
    let to = file(dir, k);
    let tmp = to.with_extension("tmp");
    let body = if SECRET.contains(&k) { crate::crypt::wrap(v.as_bytes()).ok_or(std::io::ErrorKind::Other)? } else { v.as_bytes().to_vec() };
    let mut f = File::create(&tmp)?;
    f.write_all(&body)?;
    f.sync_all()?;
    drop(f);
    fs::rename(tmp, to)
}

impl Store {
    /// 端末に残さない
    pub fn memory() -> Self { Self { map: BTreeMap::new(), tx: None, thread: None, failed: Default::default(), _lock: None } }

    pub fn open(dir: &Path) -> Result<Self, OpenError> {
        use std::os::windows::fs::OpenOptionsExt;
        fs::create_dir_all(dir).map_err(OpenError::Io)?;
        // ほかと分け合わない開き方をする。もう動いている窓があれば、ここで断られる
        let lock = File::options().write(true).create(true).truncate(false).share_mode(0).open(dir.join("lock")).map_err(|e| match e.raw_os_error() {
            Some(32) => OpenError::Running,
            _ => OpenError::Io(e),
        })?;
        let mut map = BTreeMap::new();
        for e in fs::read_dir(dir).map_err(OpenError::Io)? {
            let path = e.map_err(OpenError::Io)?.path();
            let Some(k) = key(&path) else { continue };
            if SECRET.contains(&k.as_str()) {
                // 別のパソコンから写したときなどは開けない。鍵だけ無いものとして始め、ログインし直してもらう（ファイルは残す）
                if path != file(dir, &k) { continue; }
                if let Some(v) = crate::crypt::unwrap(&fs::read(&path).map_err(OpenError::Io)?).and_then(|b| String::from_utf8(b).ok()) { map.insert(k, v); }
                continue;
            }
            // 読めないときは始めない。空のまま進めると、次の保存で元の中身を消してしまう
            map.insert(k, fs::read_to_string(&path).map_err(OpenError::Io)?);
        }
        let (tx, rx) = mpsc::channel::<Job>();
        let failed = Arc::new(AtomicBool::new(false));
        let (flag, dir) = (failed.clone(), dir.to_owned());
        let thread = std::thread::spawn(move || while let Ok(first) = rx.recv() {
            // 続けて来た分はまとめ、同じキーは最後の1回だけ書く
            let mut last = BTreeMap::new();
            for j in std::iter::once(first).chain(rx.try_iter()) { match j { Job::Put(k, v) => last.insert(k, Some(v)), Job::Del(k) => last.insert(k, None) }; }
            for (k, v) in last {
                let done = match &v {
                    Some(v) => write(&dir, &k, v),
                    None => fs::remove_file(file(&dir, &k)).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) }),
                };
                if done.is_err() { flag.store(true, Ordering::Relaxed); }
            }
        });
        Ok(Self { map, tx: Some(tx), thread: Some(thread), failed, _lock: Some(lock) })
    }

    pub fn get(&self, k: &str) -> Option<&String> { self.map.get(k) }
    pub fn keys(&self) -> Vec<String> { self.map.keys().cloned().collect() }
    pub fn set(&mut self, k: String, v: String) {
        if self.map.get(&k) == Some(&v) { return; }
        if let Some(tx) = &self.tx { let _ = tx.send(Job::Put(k.clone(), v.clone())); }
        self.map.insert(k, v);
    }
    pub fn del(&mut self, k: &str) {
        if self.map.remove(k).is_some() && let Some(tx) = &self.tx { let _ = tx.send(Job::Del(k.to_owned())); }
    }
    /// 書けなかったことがあれば true（1回だけ知らせる）
    pub fn take_failure(&self) -> bool { self.failed.swap(false, Ordering::Relaxed) }
}
impl Drop for Store {
    /// 閉じるときは、書き終わるまで待つ
    fn drop(&mut self) {
        self.tx = None;
        if let Some(t) = self.thread.take() { let _ = t.join(); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn 同期の鍵は包んで置く() {
        let d = std::env::temp_dir().join(format!("shukatsu-win-test-key-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        Store::open(&d).unwrap().set("sk2_sync_key".into(), "himitsu-himitsu".into());
        assert_eq!(Store::open(&d).unwrap().get("sk2_sync_key").unwrap(), "himitsu-himitsu");
        for e in fs::read_dir(&d).unwrap() { let b = fs::read(e.unwrap().path()).unwrap(); assert!(!b.windows(7).any(|w| w == b"himitsu")); }
        // 開けない鍵は、無いものとして始める
        fs::write(d.join("sk2_sync_key.key"), b"broken").unwrap();
        assert!(Store::open(&d).unwrap().get("sk2_sync_key").is_none());
        Store::open(&d).unwrap().set("sk2_sync_key".into(), "b".into());
        Store::open(&d).unwrap().del("sk2_sync_key");
        assert!(!d.join("sk2_sync_key.key").exists());
        fs::remove_dir_all(d).unwrap();
    }
    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("shukatsu-win-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        d
    }
    #[test]
    fn 閉じて開き直しても残る() {
        let d = dir("keep");
        let mut s = Store::open(&d).unwrap();
        for i in 0..50 { s.set("sk2_db".into(), format!("会社{i}")); }
        s.set("変な/キー".into(), "あ".into());
        s.set("消す".into(), "x".into());
        s.del("消す");
        drop(s);
        let s = Store::open(&d).unwrap();
        assert_eq!(s.get("sk2_db").unwrap(), "会社49");
        assert_eq!(s.get("変な/キー").unwrap(), "あ");
        assert_eq!(s.keys().len(), 2);
        drop(s);
        fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn 二つ同時には開けない() {
        let d = dir("lock");
        let a = Store::open(&d).unwrap();
        assert!(matches!(Store::open(&d), Err(OpenError::Running)));
        drop(a);
        assert!(Store::open(&d).is_ok());
        fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn 読めないファイルがあれば始めない() {
        let d = dir("broken");
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("sk2_db.txt"), [0xff, 0xfe, 0x00]).unwrap();
        assert!(matches!(Store::open(&d), Err(OpenError::Io(_))));
        assert_eq!(fs::read(d.join("sk2_db.txt")).unwrap(), [0xff, 0xfe, 0x00]);
        fs::remove_dir_all(d).unwrap();
    }
}
