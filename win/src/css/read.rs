//! CSS の文章を、規則の並びに分ける係。
use super::Css;
use super::select::{Sel, selector, split};
use std::rc::Rc;

#[derive(Debug)]
pub(super) struct Decl { pub name: String, pub value: String, pub strong: bool }
pub(super) struct Rule { pub sel: Sel, pub spec: u32, pub pseudo: u8, pub media: Option<usize>, pub decls: Rc<Vec<Decl>> }
pub(super) type Frames = Rc<Vec<(f32, Rc<Vec<Decl>>)>>;

/// ブラウザがはじめから持っている見た目のうち、使う分だけ
pub(super) const BASE: &str = "
html,body,div,section,nav,details,summary,h1,p,form{display:block}
button,input{display:inline-block;font-size:13.333px;letter-spacing:normal;line-height:normal;font-weight:400;color:#000}
button{text-align:center;padding:1px 6px;border:2px solid #000;background:#efefef;cursor:default}
input{padding:1px 2px;border:2px solid #000;white-space:pre;cursor:text}
button,input{text-shadow:none}
h1{font-size:2em;font-weight:700;margin:.67em 0}
p{margin:1em 0}
b,strong{font-weight:700}
select,option,script,style,head,template{display:none}
svg{display:inline-block;flex-shrink:0}
a{cursor:pointer}
summary{cursor:default}
input[type=checkbox]{border:0;padding:0}
[hidden],input[type=hidden]{display:none}
";

pub(super) fn strip(src: &str) -> String {
    let mut out = String::with_capacity(src.len());
    let mut r = src;
    while let Some(i) = r.find("/*") { out.push_str(&r[..i]); r = r[i..].find("*/").map_or("", |e| &r[i + e + 2..]); }
    out.push_str(r);
    out
}
/// { } の中身と、その続きに分ける
fn block(s: &str) -> (&str, &str) {
    let mut d = 0;
    for (i, c) in s.char_indices() {
        match c { '{' => d += 1, '}' => { d -= 1; if d == 0 { return (&s[1..i], &s[i + 1..]); } } _ => {} }
    }
    (&s[1..], "")
}
pub(super) fn decls(s: &str) -> Vec<Decl> {
    split(s, ';').into_iter().filter_map(|d| {
        let (k, v) = d.split_once(':')?;
        let v = v.split_whitespace().collect::<Vec<_>>().join(" ");
        let (v, strong) = v.strip_suffix("!important").map_or((v.as_str(), false), |x| (x.trim_end(), true));
        Some(Decl { name: k.trim().to_owned(), value: v.to_owned(), strong })
    }).collect()
}
/// このアプリの描き方で「できる」と答えるもの
fn supports(q: &str) -> bool {
    let q = q.trim();
    if q.starts_with("not") { return false; }
    !["content-visibility", "animation-timeline"].iter().any(|x| q.contains(x))
}
impl Css {
    pub(super) fn read(&mut self, mut s: &str, media: Option<usize>) {
        loop {
            s = s.trim_start();
            let Some(i) = s.find('{') else { return };
            let head = s[..i].trim();
            let (body, rest) = block(&s[i..]);
            s = rest;
            if let Some(q) = head.strip_prefix("@media") {
                self.media.push(q.trim().to_owned());
                self.read(body, Some(self.media.len() - 1));
            } else if let Some(q) = head.strip_prefix("@supports") {
                if supports(q) { self.read(body, media); }
            } else if let Some(name) = head.strip_prefix("@keyframes") {
                let mut list = Vec::new();
                let mut b = body;
                while let Some(i) = b.find('{') {
                    let (d, rest) = block(&b[i..]);
                    let d = Rc::new(decls(d));
                    for k in b[..i].split(',') {
                        let at = match k.trim() { "from" => 0.0, "to" => 1.0, k => k.trim_end_matches('%').parse::<f32>().unwrap_or(0.0) / 100.0 };
                        list.push((at, d.clone()));
                    }
                    b = rest;
                }
                list.sort_by(|a, b| a.0.total_cmp(&b.0));
                self.frames.insert(name.trim().to_owned(), Rc::new(list));
            } else if !head.starts_with('@') {
                let d = Rc::new(decls(body));
                for one in split(head, ',') {
                    let Some((sel, spec, pseudo)) = selector(one) else {
                        #[cfg(test)]
                        self.lost.push(one.trim().to_owned());
                        continue
                    };
                    if !sel.is_empty() { self.rules.push(Rule { sel, spec, pseudo, media, decls: d.clone() }); }
                }
            }
        }
    }
}
