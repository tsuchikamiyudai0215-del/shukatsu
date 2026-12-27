//! 選び方（.row:hover や :not(…) など）を読んで、要素に当たるかを調べる係。
use crate::tree::{Atom, Node, Tree, atom};

#[derive(Clone, Debug)]
pub(super) enum Test {
    Tag(Atom), Id(Atom), Class(Atom), Attr(Atom, Option<(char, String)>),
    Hover, Active, Focus, FocusVisible, Checked, Empty, First, Last, Only, Nth(usize), Root,
    Is(Vec<Sel>), Not(Vec<Sel>), Has(Vec<Sel>),
}
/// 右から順に持つ。[0] が当てたい要素で、うしろへ行くほど親や兄
pub(super) type Sel = Vec<(char, Vec<Test>)>;

/// マウスを乗せる・押すで変わる選び方か
pub(super) fn test_has_state(x: &Test) -> bool {
    match x {
        Test::Hover | Test::Active => true,
        Test::Is(l) | Test::Not(l) | Test::Has(l) => l.iter().any(|s| s.iter().any(|(_, ts)| ts.iter().any(test_has_state))),
        _ => false,
    }
}

pub(super) fn split(s: &str, by: char) -> Vec<&str> {
    let (mut out, mut from, mut d, mut q) = (Vec::new(), 0, 0i32, None);
    for (i, c) in s.char_indices() {
        match (q, c) {
            (Some(x), _) if c == x => q = None,
            (Some(_), _) => {}
            (None, '"' | '\'') => q = Some(c),
            (None, '(' | '[') => d += 1,
            (None, ')' | ']') => d -= 1,
            _ if c == by && d == 0 => { out.push(&s[from..i]); from = i + c.len_utf8(); }
            _ => {}
        }
    }
    out.push(&s[from..]);
    out
}
pub(super) fn words(s: &str) -> Vec<&str> { split(s, ' ').into_iter().map(str::trim).filter(|x| !x.is_empty()).collect() }

/// 選び方1つを読む。返すのは、選び方・詳しさ・擬似要素（0 なし, 1 ::before, 2 ::after）。知らない書き方なら None
pub(super) fn selector(s: &str) -> Option<(Sel, u32, u8)> {
    let b = s.trim();
    let mut parts: Vec<(char, Vec<Test>)> = Vec::new();
    let (mut spec, mut pseudo, mut by, mut i) = (0u32, 0u8, ' ', 0usize);
    let ident = |t: &str| t.find(|c: char| !(c.is_alphanumeric() || c == '-' || c == '_')).unwrap_or(t.len());
    if let Some(c @ ('>' | '+' | '~')) = b.chars().next() { by = c; i = 1; }
    while i < b.len() {
        let r = &b[i..];
        let t = r.trim_start();
        if t.len() != r.len() || t.starts_with(['>', '+', '~']) {
            let c = t.chars().next()?;
            if matches!(c, '>' | '+' | '~') { by = c; i = b.len() - t.len() + 1; i += b[i..].len() - b[i..].trim_start().len(); } else { by = ' '; i = b.len() - t.len(); }
            continue;
        }
        let mut tests = Vec::new();
        loop {
            let r = &b[i..];
            let Some(c) = r.chars().next() else { break };
            if c.is_whitespace() || matches!(c, '>' | '+' | '~') { break; }
            match c {
                '*' => i += 1,
                '#' | '.' => {
                    let n = ident(&r[1..]);
                    let a = atom(&r[1..1 + n]);
                    tests.push(if c == '#' { spec += 10_000; Test::Id(a) } else { spec += 100; Test::Class(a) });
                    i += 1 + n;
                }
                '[' => {
                    let e = r.find(']')?;
                    let x = &r[1..e];
                    spec += 100;
                    tests.push(match x.find('=') {
                        None => Test::Attr(atom(x.trim()), None),
                        Some(p) => {
                            let op = x[..p].chars().last()?;
                            let (k, op) = if "^$*~".contains(op) { (&x[..p - 1], op) } else { (&x[..p], '=') };
                            Test::Attr(atom(k.trim()), Some((op, x[p + 1..].trim().trim_matches(['"', '\'']).to_owned())))
                        }
                    });
                    i += e + 1;
                }
                ':' => {
                    let two = r.starts_with("::");
                    let at = if two { 2 } else { 1 };
                    let n = ident(&r[at..]);
                    let name = &r[at..at + n];
                    let mut len = at + n;
                    let arg = r[len..].starts_with('(').then(|| {
                        let mut d = 0;
                        let e = r[len..].char_indices().find(|&(_, c)| { if c == '(' { d += 1 } else if c == ')' { d -= 1 } d == 0 }).map(|x| x.0)?;
                        let a = &r[len + 1..len + e];
                        len += e + 1;
                        Some(a)
                    }).flatten();
                    if two || name == "before" || name == "after" {
                        pseudo = match name { "before" => 1, "after" => 2, _ => return None };
                        spec += 1;
                    } else {
                        let list = |a: &str| -> Option<(Vec<Sel>, u32)> {
                            let l: Vec<_> = split(a, ',').into_iter().map(selector).collect::<Option<_>>()?;
                            let most = l.iter().map(|x| x.1).max().unwrap_or(0);
                            Some((l.into_iter().map(|x| x.0).collect(), most))
                        };
                        if !matches!(name, "is" | "where" | "not" | "has") { spec += 100; }
                        tests.push(match name {
                            "is" => { let (l, m) = list(arg?)?; spec += m; Test::Is(l) }
                            "where" => Test::Is(list(arg?)?.0),
                            "not" => { let (l, m) = list(arg?)?; spec += m; Test::Not(l) }
                            "has" => { let (l, m) = list(arg?)?; spec += m; Test::Has(l) }
                            "hover" => Test::Hover, "active" => Test::Active, "focus" => Test::Focus, "focus-visible" => Test::FocusVisible, "checked" => Test::Checked,
                            "empty" => Test::Empty, "first-child" => Test::First, "last-child" => Test::Last, "only-child" => Test::Only, "root" => Test::Root,
                            "nth-child" => Test::Nth(arg?.trim().parse().ok()?),
                            _ => return None,
                        });
                    }
                    i += len;
                }
                _ => {
                    let n = ident(r);
                    if n == 0 { return None; }
                    spec += 1;
                    tests.push(Test::Tag(atom(&r[..n].to_ascii_lowercase())));
                    i += n;
                }
            }
        }
        parts.push((by, tests));
        by = ' ';
    }
    parts.reverse();
    Some((parts, spec, pseudo))
}

fn elems(t: &Tree, p: &Node) -> impl DoubleEndedIterator<Item = u32> { p.kids.iter().copied().filter(|k| t.get(*k).is_some_and(|n| n.text.is_none())) }
fn test(t: &Tree, id: u32, n: &Node, x: &Test) -> bool {
    let kin = || t.get(n.parent);
    match x {
        Test::Tag(a) => n.tag == *a,
        Test::Id(a) => n.id == *a,
        Test::Class(a) => n.classes.contains(a),
        Test::Attr(a, v) => n.attrs.iter().rev().find(|k| k.0 == *a).is_some_and(|k| v.as_ref().is_none_or(|(op, v)| match op {
            '=' => k.1 == *v, '^' => k.1.starts_with(v), '$' => k.1.ends_with(v), '*' => k.1.contains(v), _ => k.1.split_whitespace().any(|w| w == v),
        })),
        Test::Hover => t.hover.contains(&id),
        Test::Active => t.active.contains(&id),
        Test::Focus => t.focus == id,
        // 文字の欄はマウスで入っても印を出す（ブラウザと同じ）。スイッチは文字の欄ではないので、キーで選んだときだけ
        Test::FocusVisible => t.focus == id && (t.keyboard || (n.name == "input" && n.attr("type") != Some("checkbox")) || n.name == "textarea"),
        Test::Checked => n.checked,
        Test::Empty => n.kids.is_empty(),
        Test::First => kin().is_some_and(|p| elems(t, p).next() == Some(id)),
        Test::Last => kin().is_some_and(|p| elems(t, p).next_back() == Some(id)),
        Test::Only => kin().is_some_and(|p| elems(t, p).count() == 1),
        Test::Nth(k) => kin().is_some_and(|p| elems(t, p).nth(k - 1) == Some(id)),
        Test::Root => t.root == id,
        Test::Is(l) => l.iter().any(|s| hit(t, id, s, 0)),
        Test::Not(l) => !l.iter().any(|s| hit(t, id, s, 0)),
        Test::Has(l) => l.iter().any(|s| has(t, id, id, s)),
    }
}
fn has(t: &Tree, scope: u32, at: u32, s: &Sel) -> bool {
    let Some(n) = t.get(at) else { return false };
    n.kids.iter().any(|&k| {
        let Some(c) = t.get(k) else { return false };
        if c.text.is_some() { return false; }
        // いちばん左のつなぎが > なら、すぐ下の子だけ
        let fits = s.last().is_some_and(|l| l.0 != '>') || (s.len() == 1 && c.parent == scope) || (s.len() > 1);
        (fits && hit(t, k, s, 0)) || has(t, scope, k, s)
    })
}
pub(super) fn hit(t: &Tree, id: u32, s: &Sel, i: usize) -> bool {
    let Some(n) = t.get(id) else { return false };
    if n.text.is_some() || !s[i].1.iter().all(|x| test(t, id, n, x)) { return false; }
    if i + 1 == s.len() { return true; }
    match s[i].0 {
        '>' => hit(t, n.parent, s, i + 1),
        c @ ('+' | '~') => {
            let Some(p) = t.get(n.parent) else { return false };
            let before: Vec<u32> = elems(t, p).take_while(|k| *k != id).collect();
            if c == '+' { before.last().is_some_and(|k| hit(t, *k, s, i + 1)) } else { before.iter().any(|k| hit(t, *k, s, i + 1)) }
        }
        _ => {
            let mut p = n.parent;
            while let Some(x) = t.get(p) { if hit(t, p, s, i + 1) { return true; } p = x.parent; }
            false
        }
    }
}
