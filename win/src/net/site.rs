//! どのページのふりをして、どこへ送ってよいかの決まり。
/// ページの置き場所。サーバーは「どのページから来たか（Origin）」で断るので、今のアプリと同じ所を名乗る。
/// 試すときだけ、手元（localhost）のページのふりをする
pub struct Site { pub url: String, pub dev: bool }
pub const PAGE: &str = "https://tsuchikamiyudai0215-del.github.io/shukatsu/v2/";
impl Site {
    pub fn real() -> Self { Self { url: PAGE.into(), dev: false } }
    /// 手元の URL でなければ None。本番のふりをした試しをさせないため
    pub fn dev(url: &str) -> Option<Self> { is_local(&Url::parse(url)?).then(|| Self { url: url.into(), dev: true }) }
    #[cfg(test)]
    pub fn origin(&self) -> String { Url::parse(&self.url).map(|u| u.origin()).unwrap_or_default() }
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Url { pub secure: bool, pub host: String, pub port: u16, pub path: String }
impl Url {
    /// http と https だけを読む。利用者の名前つき（user@host）や変な字の入ったものは読まない
    pub fn parse(s: &str) -> Option<Self> {
        let (secure, rest) = if let Some(r) = s.strip_prefix("https://") { (true, r) } else { (false, s.strip_prefix("http://")?) };
        if s.chars().any(|c| c.is_control() || c == ' ' || c == '\\') { return None; }
        let rest = rest.split('#').next()?;
        let cut = rest.find(['/', '?']).unwrap_or(rest.len());
        let (at, path) = rest.split_at(cut);
        if at.contains(['@', '[', '%']) { return None; }
        let (host, port) = match at.split_once(':') { Some((h, p)) => (h, p.parse().ok()?), None => (at, if secure { 443 } else { 80 }) };
        if host.is_empty() || !host.is_ascii() { return None; }
        let path = if path.starts_with('/') { path.into() } else { format!("/{path}") };
        Some(Self { secure, host: host.to_ascii_lowercase(), port, path: escape(&path) })
    }
    pub fn origin(&self) -> String {
        let usual = if self.secure { 443 } else { 80 };
        format!("http{}://{}{}", if self.secure { "s" } else { "" }, self.host, if self.port == usual { String::new() } else { format!(":{}", self.port) })
    }
    pub fn join(&self, to: &str) -> Option<Self> {
        if to.starts_with("http://") || to.starts_with("https://") { return Self::parse(to); }
        if let Some(r) = to.strip_prefix("//") { return Self::parse(&format!("http{}://{r}", if self.secure { "s" } else { "" })); }
        to.starts_with('/').then(|| Self { path: escape(to), ..self.clone() })
    }
}
/// 日本語などが混ざった行き先を、送れる形に直す
fn escape(s: &str) -> String { s.bytes().map(|b| if (0x21..0x7f).contains(&b) && b != b'"' && b != b'<' && b != b'>' { (b as char).to_string() } else { format!("%{b:02X}") }).collect() }
pub(super) fn is_local(u: &Url) -> bool { u.host == "localhost" || u.host == "127.0.0.1" }

/// 送ってよい相手か。今のアプリの CSP（index.html の connect-src）と同じ相手だけを通す。
/// 試しのときは逆に手元だけを通す。試しのつもりで本番の同期先や外のサービスへ送ることが、しくみの上で起きないように
pub(super) fn allowed(u: &Url, dev: bool, csp: &str) -> bool {
    if dev { return is_local(u); }
    u.secure && csp.split_whitespace().any(|o| o == u.origin())
}
/// index.html に書いてある connect-src
pub(super) fn connect_src() -> &'static str {
    let html = include_str!("../../../v2/index.html");
    html.split("content=\"default-src").nth(1).and_then(|s| s.split("connect-src").nth(1)).and_then(|s| s.split(';').next()).unwrap_or("")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn 送ってよい相手は今のアプリと同じ() {
        let ok = |u: &str| Url::parse(u).is_some_and(|u| allowed(&u, false, connect_src()));
        assert!(ok("https://shukatsu-sync.yuinaty.workers.dev/v1/sync"));
        assert!(ok("https://www.wikidata.org/w/api.php?x=1"));
        for u in ["http://shukatsu-sync.yuinaty.workers.dev/v1/sync", "https://example.com/", "https://shukatsu-sync.yuinaty.workers.dev.example.com/", "https://shukatsu-sync.yuinaty.workers.dev:444/",
            "https://a@shukatsu-sync.yuinaty.workers.dev/", "http://localhost:8790/", "file:///c:/", "https://", "https://www.wikidata.org\\@example.com/"] { assert!(!ok(u), "{u}"); }
    }
    #[test]
    fn 試しのときは手元にしか送れない() {
        let ok = |u: &str| Url::parse(u).is_some_and(|u| allowed(&u, true, connect_src()));
        assert!(ok("http://localhost:8790/v1/sync") && ok("http://127.0.0.1:8790/"));
        assert!(!ok("https://shukatsu-sync.yuinaty.workers.dev/v1/sync") && !ok("https://www.wikidata.org/"));
        assert!(Site::dev(PAGE).is_none() && Site::dev("http://localhost.example.com/").is_none());
        assert_eq!(Site::dev("http://localhost:8788/v2/").unwrap().origin(), "http://localhost:8788");
        assert_eq!(Site::real().origin(), "https://tsuchikamiyudai0215-del.github.io");
    }
    #[test]
    fn 行き先の変更を読む() {
        let u = Url::parse("https://a.example/x/y?q=1#z").unwrap();
        assert_eq!((u.path.as_str(), u.port), ("/x/y?q=1", 443));
        assert_eq!(u.join("/b").unwrap().origin(), "https://a.example");
        assert_eq!(u.join("//c.example/ロゴ.png").unwrap().path, "/%E3%83%AD%E3%82%B4.png");
        assert_eq!(u.join("http://d.example").unwrap().origin(), "http://d.example");
        assert_eq!(u.join("javascript:1"), None);
    }
}
